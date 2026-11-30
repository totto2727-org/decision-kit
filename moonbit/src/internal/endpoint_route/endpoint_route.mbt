///|
pub struct RouteId {
  value : StringView
}

///|
fn RouteId::new(value : StringView) -> RouteId? {
  guard !value.is_empty() else { return None }
  Some({ value, })
}

///|
pub enum EndpointRoute {
  OpenAIGateway(RouteId, RouteId)
  Workers(RouteId)
  OpenAIDirect
  SystemOne
}

///|
pub fn EndpointRoute::parse(url : @moonurl.Url) -> EndpointRoute? {
  guard url.port is None else { return None }
  let path = url.path[:]
  match url.host {
    Some("gateway.ai.cloudflare.com") =>
      lexmatch path {
        re"^/v1/" +
        (re"[^/]*" as account) +
        re"/" +
        (re"[^/]*" as gateway) +
        re"/openai/decisions$" => {
          guard RouteId::new(account) is Some(account) else { return None }
          guard RouteId::new(gateway) is Some(gateway) else { return None }
          Some(OpenAIGateway(account, gateway))
        }
        _ => None
      }
    Some("api.cloudflare.com") =>
      lexmatch path {
        re"^/client/v4/accounts/" + (re"[^/]*" as account) + re"/ai/run$" => {
          guard RouteId::new(account) is Some(account) else { return None }
          Some(Workers(account))
        }
        _ => None
      }
    Some("api.openai.com") =>
      lexmatch path {
        re"^/v1/decisions$" => Some(OpenAIDirect)
        _ => None
      }
    Some("api.typesafe.ai") =>
      lexmatch path {
        re"^/v1/systemone$" => Some(SystemOne)
        _ => None
      }
    _ => None
  }
}
