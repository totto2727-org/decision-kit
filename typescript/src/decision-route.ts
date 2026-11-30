import { Predicate, Result, Schema, String } from 'effect'

import { decisionError, HeaderValue, isHeaderValue, RemoteCachePolicy } from './decision-contract.ts'
import type { Connection, DecisionError, RemoteOptions } from './decision-contract.ts'
import type { CacheSlot } from './predicate-cache.ts'

const parseEndpoint = (endpoint: string): URL | undefined => {
  const url = URL.parse(endpoint)
  if (url?.protocol !== 'https:' || String.isNonEmpty(url.username) || String.isNonEmpty(url.password)) {
    return undefined
  }
  url.hash = ''
  return url
}

const isRemoteSettings = Schema.is(
  Schema.Struct({
    endpoint: Schema.optional(Schema.String),
    gatewayToken: Schema.optional(HeaderValue),
    remoteCache: Schema.optional(RemoteCachePolicy),
  }),
)

const isGatewayAuthority = (url: URL): boolean =>
  url.hostname === 'gateway.ai.cloudflare.com' && String.isEmpty(url.port)

const isOpenAIGateway = (url: URL): boolean => {
  const [, version, account, gateway, provider, action, extra] = url.pathname.split('/')
  return (
    isGatewayAuthority(url) &&
    version === 'v1' &&
    String.isNonEmpty(account ?? '') &&
    String.isNonEmpty(gateway ?? '') &&
    provider === 'openai' &&
    action === 'decisions' &&
    Predicate.isNullish(extra)
  )
}

const isWorkersRoute = (url: URL): boolean => {
  const [, api, version, accounts, account, area, action, extra] = url.pathname.split('/')
  return (
    url.hostname === 'api.cloudflare.com' &&
    String.isEmpty(url.port) &&
    api === 'client' &&
    version === 'v4' &&
    accounts === 'accounts' &&
    String.isNonEmpty(account ?? '') &&
    area === 'ai' &&
    action === 'run' &&
    Predicate.isNullish(extra)
  )
}

const isCanonicalGateway = (connection: Connection, url: URL): boolean =>
  connection.provider === 'jev'
    ? Predicate.isNotNullish(connection.gatewayId) && isWorkersRoute(url)
    : isOpenAIGateway(url)

const isOfficialDirectEndpoint = (connection: Connection, url: URL): boolean => {
  if (connection.provider !== 'jev') {
    return url.origin === 'https://api.openai.com' && url.pathname === '/v1/decisions'
  }
  return (
    Predicate.isNullish(connection.gatewayId) &&
    url.origin === 'https://api.typesafe.ai' &&
    url.pathname === '/v1/systemone'
  )
}

const authHeaders = (
  connection: Connection,
  { gatewayToken, token }: RemoteOptions,
  gateway: boolean,
): Record<string, string> => {
  const bearer = `Bearer ${token}`
  const additional = Predicate.isNullish(gatewayToken) ? {} : { 'cf-aig-authorization': `Bearer ${gatewayToken}` }
  if (connection.provider === 'jev' && Predicate.isNotNullish(connection.gatewayId)) {
    return { authorization: bearer, 'cf-aig-gateway-id': connection.gatewayId, ...additional }
  }
  if (Predicate.isNullish(gatewayToken) && gateway) {
    return { 'cf-aig-authorization': bearer }
  }
  return { authorization: bearer, ...additional }
}

const trustedDestination = (connection: Connection, options: RemoteOptions): Result.Result<URL, DecisionError> => {
  const { endpoint } = options
  if (!isRemoteSettings(options)) {
    return Result.fail(
      decisionError('invalid-configuration', 'The trusted endpoint, gatewayToken, or remoteCache is invalid.'),
    )
  }
  const url = parseEndpoint(endpoint ?? connection.endpoint)
  if (Predicate.isNullish(url)) {
    return Predicate.isNullish(endpoint)
      ? Result.fail(decisionError('invalid-request', 'The request endpoint must be an HTTPS URL without credentials.'))
      : Result.fail(
          decisionError('invalid-configuration', 'The trusted endpoint must be an HTTPS URL without credentials.'),
        )
  }
  if (
    Predicate.isNullish(endpoint)
      ? !isCanonicalGateway(connection, url) && !isOfficialDirectEndpoint(connection, url)
      : connection.endpoint !== endpoint
  ) {
    return Result.fail(decisionError('invalid-request', 'The request endpoint does not match a trusted remote route.'))
  }
  return Result.succeed(url)
}

const headersForDestination = ({
  connection,
  options,
  slot,
  url,
}: Readonly<{
  connection: Connection
  options: RemoteOptions
  slot: CacheSlot
  url: URL
}>): Result.Result<Record<string, string>, DecisionError> => {
  const gateway = isGatewayAuthority(url)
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
  const defaultCache = isCanonicalGateway(connection, url) ? 'cloudflare' : 'none'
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
  Result.flatMap(trustedDestination(connection, options), (url) =>
    Result.map(headersForDestination({ connection, options, slot, url }), (headers) => ({ headers, url })),
  )
