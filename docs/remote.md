# Remote requests

Use this guide to choose an endpoint and credentials for remote resolution.
A cache-only request does not contact a provider.
Remote resolution sends the full input on a cache miss.
It does not send the input after an invalid record or another cache error.

## Choose an endpoint

Set the endpoint in the connection to the full HTTPS POST URL.
Decision Kit does not add a path to the URL.

| Request format                                                                                     | Standard URL                                                            | Credential headers                               |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------ |
| [OpenAI Decisions](https://developers.openai.com/api/reference/resources/decisions/methods/create) | `https://api.openai.com/v1/decisions`                                   | `Authorization`                                  |
| OpenAI Decisions through Cloudflare AI Gateway                                                     | `https://gateway.ai.cloudflare.com/v1/ACCOUNT/GATEWAY/openai/decisions` | `cf-aig-authorization` for a stored provider key |
| [Jev System One](https://docs.typesafe.ai/go/api.md)                                               | `https://api.typesafe.ai/v1/systemone`                                  | `Authorization`                                  |
| Jev through Cloudflare Workers AI                                                                  | `https://api.cloudflare.com/client/v4/accounts/ACCOUNT/ai/run`          | `Authorization` and `cf-aig-gateway-id`          |

For Workers AI, provide a Gateway ID.
For System One, omit the Gateway ID.
Decision Kit sends the model name as supplied.
Use a name that your endpoint accepts.
The provider validates Gateway IDs and tokens.
Decision Kit rejects values that contain characters that would break HTTP headers.
System One uses `state` and `questions` at the top level of the request and returns `answers`.
Workers AI puts the request and result in its own format.

If a URL is not in the table, configure that exact URL in your remote client as well as in the connection.
Set `endpoint` in the options for `createDecisionClient` in TypeScript or `Remote::new` in MoonBit.
A custom proxy must accept the same request and return the same response as the selected provider.
If request fields come from an untrusted caller, configure the exact URL in your remote client even for a standard route.
A request that uses a different URL fails before the client sends credentials.
The default transport sends one HTTPS POST with a 90-second timeout.
It does not follow redirects or switch providers after a failure.

Use an absolute HTTPS URL without a username or password, such as `https://proxy.example.com:8443/v1/predicates`.
Decision Kit uses the parsed URL for transport and keeps the supplied text in the local cache key.

## Choose Cloudflare credentials

For a provider-native route at `https://gateway.ai.cloudflare.com/`, the default token goes in `cf-aig-authorization`.
Cloudflare can use a provider key stored in the Gateway.
If you supply both credentials, set `token` to the provider key.
Set `gatewayToken` in TypeScript or `gateway_token` in MoonBit to the Cloudflare Gateway token.
The client sends `Authorization` and `cf-aig-authorization` together only to `https://gateway.ai.cloudflare.com/`.
See [Cloudflare AI Gateway authentication](https://developers.cloudflare.com/ai-gateway/configuration/authentication/) for the two headers.
Keep tokens in secret storage.
Do not log request bodies or credential headers.
If you supply a custom HTTP client or transport, use trusted code because it receives the input and credentials.

## Select remote caching

The standard Cloudflare routes send the Gateway cache headers by default.
Direct and custom routes omit the headers by default.

| Behavior         | TypeScript                  | MoonBit                                              |
| ---------------- | --------------------------- | ---------------------------------------------------- |
| Send the headers | `remoteCache: 'cloudflare'` | `remote_cache=@decision_kit.RemoteCache::Cloudflare` |
| Omit the headers | `remoteCache: 'none'`       | `remote_cache=@decision_kit.RemoteCache::None`       |

The setting controls `cf-aig-cache-key`, `cf-aig-cache-ttl`, and `cf-aig-skip-cache`.
When present, `cf-aig-skip-cache` is `false`.
The Gateway cache key is `decision-v1-` followed by the [local cache key](cache.md#cache-key).
When the headers are absent, the service determines its own cache behavior.
This setting does not change authentication, routing, or the local cache.

## Use the API

- [Configure remote resolution in TypeScript](../typescript/README.md#remote-resolution).
- [Configure remote resolution in MoonBit](../moonbit/README.mbt.md#remote-resolution).
