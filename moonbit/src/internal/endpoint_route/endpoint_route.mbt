///|
/// A nonempty account or Gateway identifier from the URL path.
pub struct RouteId {
  value : StringView
}

///|
fn RouteId::new(value : StringView) -> RouteId? {
  guard !value.is_empty() else { return None }
  Some({ value, })
}

///|
/// An endpoint recognized from its host and exact path segments.
pub enum EndpointRoute {
  OpenAIGateway(RouteId, RouteId)
  Workers(RouteId)
  OpenAIDirect
  SystemOne
}

///|
/// Match the parsed URL against a built-in endpoint route.
pub fn EndpointRoute::parse(url : @moonurl.Url) -> EndpointRoute? {
  guard url.port is None else { return None }
  let segments = url.path.split("/").collect()
  match (url.host, segments) {
    (
      Some("gateway.ai.cloudflare.com"),
      ["", "v1", account, gateway, "openai", "decisions"],
    ) => {
      guard RouteId::new(account) is Some(account) else { return None }
      guard RouteId::new(gateway) is Some(gateway) else { return None }
      Some(OpenAIGateway(account, gateway))
    }
    (
      Some("api.cloudflare.com"),
      ["", "client", "v4", "accounts", account, "ai", "run"],
    ) => RouteId::new(account).map(account => Workers(account))
    (Some("api.openai.com"), ["", "v1", "decisions"]) => Some(OpenAIDirect)
    (Some("api.typesafe.ai"), ["", "v1", "systemone"]) => Some(SystemOne)
    _ => None
  }
}
