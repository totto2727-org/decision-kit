///|
/// Report invalid requests, cache failures, and remote failures.
#derive(Debug)
pub(all) suberror PredicateError {
  InvalidUnicode(String)
  EmptyScope
  InvalidEndpoint
  InvalidHeaderValue
  InvalidToken
  CacheMiss
  InvalidCache
  CacheReadFailed
  CacheWriteFailed
  TransportFailed
  HttpStatus(Int32)
  InvalidResponse
}

///|
priv enum Protocol {
  OpenAI
  JevWorkers(String)
  JevSystemOne
}

///|
struct Connection {
  protocol : Protocol
  endpoint : String
  scope : String
  model : String
  cache_dir : @path.Path
  ttl : Int32
}

///|
/// Name and instructions for one reusable judgment.
pub(all) struct Predicate {
  name : String
  instructions : String
}

///|
struct PredicateRequest {
  connection : Connection
  predicate : Predicate
  input : String
  cache_key : String
}

///|
fn encode_scalar_string(
  field : String,
  value : String,
) -> Bytes raise PredicateError {
  let pending_high = for i in 0..<value.length(); pending_high = false {
    let unit = value.at(i).to_int()
    if pending_high {
      guard unit >= 0xDC00 && unit <= 0xDFFF else {
        raise InvalidUnicode(field)
      }
      continue false
    }
    guard unit < 0xDC00 || unit > 0xDFFF else { raise InvalidUnicode(field) }
    continue unit >= 0xD800 && unit <= 0xDBFF
  } nobreak {
    pending_high
  }
  guard !pending_high else { raise InvalidUnicode(field) }
  @utf8.encode(value)
}

///|
/// Configure a reusable OpenAI Decisions connection and cache scope.
pub fn Connection::openai(
  endpoint~ : String,
  scope~ : String,
  model~ : String,
  cache_dir~ : @path.Path,
  ttl~ : Int32 = 3600,
) -> Connection {
  { protocol: OpenAI, endpoint, scope, model, cache_dir, ttl, }
}

///|
/// Configure a reusable Jev connection. Supply a Gateway ID for Workers AI.
pub fn Connection::jev(
  endpoint~ : String,
  scope~ : String,
  gateway_id? : String,
  model? : String,
  cache_dir~ : @path.Path,
  ttl~ : Int32 = 3600,
) -> Connection {
  let (protocol, model) = match gateway_id {
    Some(id) => (JevWorkers(id), model.unwrap_or("typesafe/jev"))
    None => (JevSystemOne, model.unwrap_or("jev-latest"))
  }
  { protocol, endpoint, scope, model, cache_dir, ttl, }
}

///|
/// Combine a connection, a predicate, and the text to evaluate.
pub fn PredicateRequest::new(
  connection~ : Connection,
  predicate~ : Predicate,
  input~ : String,
) -> PredicateRequest raise PredicateError {
  guard !connection.scope.trim().is_empty() else { raise EmptyScope }
  let version = match connection.protocol {
    OpenAI => "decision-kit/predicate/v1"
    JevWorkers(_) => "decision-kit/predicate/jev/v1"
    JevSystemOne => "decision-kit/predicate/jev-systemone/v1"
  }
  let identity = [
    ("version", version),
    ("scope", connection.scope),
    ("endpoint", connection.endpoint),
  ]
  if connection.protocol is JevWorkers(gateway_id) {
    identity.push(("gatewayId", gateway_id))
  }
  identity.push(("model", connection.model))
  identity.push(("name", predicate.name))
  identity.push(("instructions", predicate.instructions))
  identity.push(("input", input))
  let framed = @buffer.Buffer()
  for pair in identity {
    let (field, text) = pair
    let encoded = encode_scalar_string(field, text)
    framed.write_bytesview(@utf8.encode("\{encoded.length()}:")[:])
    framed.write_bytesview(encoded[:])
  }
  let cache_key = @crypto.bytes_to_hex_string(@crypto.sha256(framed.contents()))
  { connection, predicate, input, cache_key, }
}

///|
/// Return the lowercase SHA-256 cache key for this request.
pub fn PredicateRequest::key(self : PredicateRequest) -> String {
  self.cache_key
}

///|
/// Return the JSON request body in the selected provider's format.
pub fn PredicateRequest::body(self : PredicateRequest) -> Json {
  match self.connection.protocol {
    OpenAI => openai_body(self)
    JevWorkers(_) => jev_workers_body(self)
    JevSystemOne => jev_systemone_body(self)
  }
}

///|
fn openai_body(request : PredicateRequest) -> Json {
  {
    "model": Json::string(request.connection.model),
    "input": Json::string(request.input),
    "questions": [
      {
        "type": "predicate",
        "name": Json::string(request.predicate.name),
        "instructions": Json::string(request.predicate.instructions),
      },
    ],
  }
}

///|
fn valid_probability(value : Double) -> Bool {
  value.is_finite() && value >= 0.0 && value <= 1.0
}
