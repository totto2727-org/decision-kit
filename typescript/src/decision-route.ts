import { Predicate, Result, Schema, String } from 'effect'

import { decisionError, HeaderValue, isHeaderValue, RemoteCachePolicy } from './decision-contract.ts'
import type { Connection, DecisionError, RemoteOptions } from './decision-contract.ts'
import type { CacheSlot } from './predicate-cache.ts'

const decodeDestinationUrl = Schema.decodeResult(
  Schema.URLFromString.check(
    Schema.makeFilter(
      (url) => url.protocol === 'https:' && String.isEmpty(url.username) && String.isEmpty(url.password),
    ),
  ),
)

const parseRemoteSettings = Schema.decodeResult(
  Schema.Struct({
    endpoint: Schema.optional(Schema.String),
    gatewayToken: Schema.optional(HeaderValue),
    remoteCache: Schema.optional(RemoteCachePolicy),
  }),
)

const gatewayOrigin = 'https://gateway.ai.cloudflare.com'
const openAIGatewayPath = new URLPattern('https://gateway.ai.cloudflare.com/v1/:account/:gateway/openai/decisions')
const workersPath = new URLPattern('https://api.cloudflare.com/client/v4/accounts/:account/ai/run')
const openAIDirectPath = new URLPattern('https://api.openai.com/v1/decisions')
const systemOnePath = new URLPattern('https://api.typesafe.ai/v1/systemone')

const RouteId = Schema.NonEmptyString.pipe(Schema.brand('CloudflareRouteId'))
const decodeOpenAIGateway = Schema.decodeUnknownResult(Schema.Struct({ account: RouteId, gateway: RouteId }))
const decodeWorkersRoute = Schema.decodeUnknownResult(Schema.Struct({ account: RouteId }))

type Route =
  | Readonly<{ account: typeof RouteId.Type; gateway: typeof RouteId.Type; kind: 'openai-gateway' }>
  | Readonly<{ account: typeof RouteId.Type; kind: 'workers' }>
  | Readonly<{ kind: 'openai-direct' | 'system-one' | 'custom' }>

const parseRoute = (url: URL): Route => {
  const gateway = decodeOpenAIGateway(openAIGatewayPath.exec(url.href)?.pathname.groups)
  if (Result.isSuccess(gateway)) {
    return { ...gateway.success, kind: 'openai-gateway' }
  }
  const workers = decodeWorkersRoute(workersPath.exec(url.href)?.pathname.groups)
  if (Result.isSuccess(workers)) {
    return { ...workers.success, kind: 'workers' }
  }
  if (openAIDirectPath.test(url.href)) {
    return { kind: 'openai-direct' }
  }
  return { kind: systemOnePath.test(url.href) ? 'system-one' : 'custom' }
}

const expectedProvider = (connection: Connection, route: Route): boolean => {
  if (connection.provider !== 'jev') {
    return route.kind === 'openai-direct' || route.kind === 'openai-gateway'
  }
  return Predicate.isNullish(connection.gatewayId) ? route.kind === 'system-one' : route.kind === 'workers'
}

const authHeaders = (
  connection: Connection,
  { gatewayToken, token }: RemoteOptions,
  gateway: boolean,
): Record<string, string> => {
  const bearer = `Bearer ${token}`
  const additional = Predicate.isNullish(gatewayToken)
    ? undefined
    : { 'cf-aig-authorization': `Bearer ${gatewayToken}` }
  if (connection.provider === 'jev' && Predicate.isNotNullish(connection.gatewayId)) {
    return { authorization: bearer, 'cf-aig-gateway-id': connection.gatewayId, ...additional }
  }
  if (Predicate.isNullish(gatewayToken) && gateway) {
    return { 'cf-aig-authorization': bearer }
  }
  return { authorization: bearer, ...additional }
}

const trustedDestination = (
  connection: Connection,
  options: RemoteOptions,
): Result.Result<{ route: Route; url: URL }, DecisionError> =>
  Result.gen(function* () {
    const { endpoint } = yield* Result.mapError(parseRemoteSettings(options), () =>
      decisionError('invalid-configuration', 'The trusted endpoint, gatewayToken, or remoteCache is invalid.'),
    )
    const url = yield* Result.mapError(decodeDestinationUrl(endpoint ?? connection.endpoint), () =>
      Predicate.isNullish(endpoint)
        ? decisionError('invalid-request', 'The request endpoint must be an HTTPS URL without credentials.')
        : decisionError('invalid-configuration', 'The trusted endpoint must be an HTTPS URL without credentials.'),
    )
    const route = parseRoute(url)
    if (Predicate.isNullish(endpoint) ? !expectedProvider(connection, route) : connection.endpoint !== endpoint) {
      return yield* Result.fail(
        decisionError('invalid-request', 'The request endpoint does not match a trusted remote route.'),
      )
    }
    url.hash = ''
    return { route, url }
  })

const headersForDestination = ({
  connection,
  options,
  route,
  slot,
  url,
}: Readonly<{
  connection: Connection
  options: RemoteOptions
  route: Route
  slot: CacheSlot
  url: URL
}>): Result.Result<Record<string, string>, DecisionError> => {
  const gateway = url.origin === gatewayOrigin
  if (Predicate.isNotNullish(options.gatewayToken) && !gateway) {
    return Result.fail(
      decisionError('invalid-configuration', 'gatewayToken requires a provider-native Cloudflare AI Gateway endpoint.'),
    )
  }
  if (
    connection.provider === 'jev' &&
    Predicate.isNotNullish(connection.gatewayId) &&
    !isHeaderValue(connection.gatewayId)
  ) {
    return Result.fail(decisionError('invalid-request', 'The Gateway ID contains an invalid HTTP header character.'))
  }
  const canonical = expectedProvider(connection, route) && (route.kind === 'openai-gateway' || route.kind === 'workers')
  const defaultCache = canonical ? 'cloudflare' : 'none'
  const useCloudflareCache = (options.remoteCache ?? defaultCache) === 'cloudflare'
  return Result.succeed({
    ...authHeaders(connection, options, gateway),
    ...(useCloudflareCache && {
      'cf-aig-cache-key': `decision-v1-${slot.key}`,
      'cf-aig-cache-ttl': `${slot.ttl}`,
      'cf-aig-skip-cache': 'false',
    }),
  })
}

export const remoteDestination = (
  connection: Connection,
  options: RemoteOptions,
  slot: CacheSlot,
): Result.Result<{ headers: Record<string, string>; url: URL }, DecisionError> =>
  Result.flatMap(trustedDestination(connection, options), ({ route, url }) =>
    Result.map(headersForDestination({ connection, options, route, slot, url }), (headers) => ({ headers, url })),
  )
