///|
/// Send a request with its headers and JSON body and return the status and response bytes.
pub type Transport = async (String, Map[String, String], Json) -> (Int32, Bytes)

///|
/// Select whether remote requests send Cloudflare AI Gateway cache headers.
pub(all) enum RemoteCache {
  None
  Cloudflare
}

///|
struct Remote {
  token : String
  gateway_token : String?
  endpoint : String?
  remote_cache : RemoteCache?
  transport : Transport
}

///|
async fn gateway_post(
  endpoint : String,
  headers : Map[String, String],
  body : Json,
) -> (Int32, Bytes) {
  let wire_headers : @http.Headers = Map([])
  for name, value in headers {
    wire_headers[@http.CaseInsensitiveString(name)] = value
  }
  @async.with_timeout(90000, async fn() {
    let (response, data) = @http.post(endpoint, body, headers=wire_headers)
    (response.code, data.binary())
  })
}

///|
/// Configure credentials, endpoint trust, and transport for remote requests.
pub fn Remote::new(
  token~ : String,
  endpoint? : String,
  gateway_token? : String,
  remote_cache? : RemoteCache,
  transport~ : Transport = gateway_post,
) -> Remote raise PredicateError {
  guard valid_header_value(token) else { raise InvalidToken }
  if gateway_token is Some(token) {
    guard valid_header_value(token) else { raise InvalidToken }
  }
  if endpoint is Some(url) {
    let url = parse_endpoint(url)
    if gateway_token is Some(_) {
      guard gateway_authority(url) else { raise InvalidEndpoint }
    }
  }
  { token, gateway_token, endpoint, remote_cache, transport, }
}

///|
fn valid_header_value(value : String) -> Bool {
  !value.contains("\r") && !value.contains("\n") && !value.contains_code_unit(0)
}

///|
fn parse_endpoint(endpoint : String) -> @moonurl.Url raise PredicateError {
  let url = @moonurl.Url::decode(endpoint[:], syntax=Whatwg) catch {
    _ => raise InvalidEndpoint
  }
  guard url.scheme == Some("https") && url.userinfo is None else {
    raise InvalidEndpoint
  }
  url
}

///|
fn gateway_authority(url : @moonurl.Url) -> Bool {
  url.host == Some("gateway.ai.cloudflare.com") && url.port is None
}

///|
fn remote_headers(
  request : PredicateRequest,
  remote : Remote,
  ttl : Int32,
) -> (String, Map[String, String]) raise PredicateError {
  let { endpoint, protocol, .. } = request.connection
  let url = parse_endpoint(endpoint)
  let (canonical, direct) = match
    (protocol, @endpoint_route.EndpointRoute::parse(url)) {
    (OpenAI, Some(@endpoint_route.OpenAIGateway(_, _)))
    | (JevWorkers(_), Some(@endpoint_route.Workers(_))) => (true, false)
    (OpenAI, Some(@endpoint_route.OpenAIDirect))
    | (JevSystemOne, Some(@endpoint_route.SystemOne)) => (false, true)
    _ => (false, false)
  }
  let trusted = match remote.endpoint {
    Some(pin) => pin == endpoint
    None => canonical || direct
  }
  guard trusted else { raise InvalidEndpoint }
  let gateway = gateway_authority(url)
  guard remote.gateway_token is None || gateway else { raise InvalidEndpoint }
  let bearer = "Bearer \{remote.token}"
  let headers = { "content-type": "application/json" }
  match protocol {
    JevWorkers(gateway_id) => {
      guard valid_header_value(gateway_id) else { raise InvalidHeaderValue }
      headers["authorization"] = bearer
      headers["cf-aig-gateway-id"] = gateway_id
    }
    OpenAI | JevSystemOne if gateway && remote.gateway_token is None =>
      headers["cf-aig-authorization"] = bearer
    OpenAI | JevSystemOne => headers["authorization"] = bearer
  }
  if remote.gateway_token is Some(token) {
    headers["cf-aig-authorization"] = "Bearer \{token}"
  }
  let send_cache = match remote.remote_cache {
    Some(RemoteCache::Cloudflare) => true
    Some(RemoteCache::None) => false
    None => canonical
  }
  if send_cache {
    headers["cf-aig-cache-key"] = "decision-v1-\{request.key()}"
    headers["cf-aig-cache-ttl"] = ttl.to_string()
    headers["cf-aig-skip-cache"] = "false"
  }
  let wire_url = { ..url, fragment: None, }
  (wire_url.encode(), headers)
}
