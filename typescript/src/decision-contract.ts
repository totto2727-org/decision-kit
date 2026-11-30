import { Data, Result, Schema } from 'effect'
import type { Effect } from 'effect'
import type { HttpClient } from 'effect/http'

const Utf8String = Schema.String.check(Schema.makeFilter((value: string) => value.isWellFormed()))
const NonblankString = Utf8String.check(Schema.isPattern(/\S/u))
export const HeaderValue = Schema.String.check(
  Schema.makeFilter((value) => !value.includes('\r') && !value.includes('\n') && !value.includes('\0')),
)
export const isHeaderValue = Schema.is(HeaderValue)
const ConnectionFields = {
  endpoint: Utf8String,
  model: Utf8String,
  scope: NonblankString,
}
const OpenAIConnection = Schema.Struct({
  ...ConnectionFields,
  provider: Schema.optionalKey(Schema.Literal('openai-decisions')),
})
const WorkersJevConnection = Schema.Struct({
  ...ConnectionFields,
  gatewayId: Utf8String,
  provider: Schema.Literal('jev'),
})
const SystemOneJevConnection = Schema.Struct({
  ...ConnectionFields,
  gatewayId: Schema.optionalKey(Schema.Never),
  provider: Schema.Literal('jev'),
})
const ConnectionSchema = Schema.Union([OpenAIConnection, WorkersJevConnection, SystemOneJevConnection])
const PredicateSchema = Schema.Struct({ instructions: Utf8String, name: Utf8String })
const PredicateRequestSchema = Schema.Struct({
  connection: ConnectionSchema,
  input: Utf8String,
  predicate: PredicateSchema,
})
export type Connection = typeof ConnectionSchema.Type
export type Predicate = typeof PredicateSchema.Type
export type PredicateRequest = typeof PredicateRequestSchema.Type
const decodeRequest = Schema.decodeResult(PredicateRequestSchema)

export const Probability = Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 }))

export type DecisionErrorCode =
  | 'invalid-request'
  | 'invalid-configuration'
  | 'cache-miss'
  | 'cache-invalid'
  | 'cache-read'
  | 'cache-write'
  | 'network'
  | 'http'
  | 'invalid-response'

export class DecisionError extends Data.TaggedError('DecisionError')<{
  cause: undefined
  code: DecisionErrorCode
  message: string
  status?: number
}> {}

export const decisionError = (code: DecisionErrorCode, message: string): DecisionError =>
  new DecisionError({ cause: undefined, code, message })

export const parseRequest = (request: PredicateRequest): Result.Result<PredicateRequest, DecisionError> => {
  const parsed = decodeRequest(request)
  return Result.mapError(parsed, () =>
    decisionError(
      'invalid-request',
      'Predicate fields must be well-formed UTF-8 strings with a nonblank scope and valid provider settings.',
    ),
  )
}

export type Decision = Effect.Effect<number, DecisionError>
export const RemoteCachePolicy = Schema.Literals(['none', 'cloudflare'])
export type RemoteCache = typeof RemoteCachePolicy.Type
export type RemoteOptions = Readonly<{
  /** Pin a trusted, complete HTTPS endpoint for remote calls. */
  endpoint?: string
  /** Send separate Cloudflare and provider tokens to a provider-native Gateway route. */
  gatewayToken?: string
  /** Supply a trusted Effect HTTP client that does not follow redirects. */
  httpClient?: HttpClient.HttpClient
  mode: 'remote'
  /** Control only Cloudflare's remote cache headers, not the local cache. */
  remoteCache?: RemoteCache
  token: string
}>
type CacheOptions = Readonly<{ cacheDir: string; ttlSeconds: number }>
export type DecisionClientOptions = CacheOptions & (Readonly<{ mode?: 'cache-only' }> | RemoteOptions)

export interface DecisionClient {
  /** Read only local state, regardless of the configured mode. */
  lookup: (request: PredicateRequest) => Decision
  /** Read local state first and request a decision on a miss only in remote mode. */
  resolve: (request: PredicateRequest) => Decision
}
