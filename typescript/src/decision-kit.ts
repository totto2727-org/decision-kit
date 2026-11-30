import { Effect, Predicate, Result, Schema } from 'effect'

import { decisionError, isHeaderValue, parseRequest } from './decision-contract.ts'
import type {
  Decision,
  DecisionClient,
  DecisionClientOptions,
  DecisionError,
  PredicateRequest,
  RemoteOptions,
} from './decision-contract.ts'
import { fetchDecision } from './gateway-predicate.ts'
import { cacheSlot, hashRequest, readCache, writeCache } from './predicate-cache.ts'
import type { CacheSlot } from './predicate-cache.ts'

export { DecisionError } from './decision-contract.ts'
export type {
  Connection,
  DecisionClient,
  DecisionClientOptions,
  DecisionErrorCode,
  Predicate,
  PredicateRequest,
  RemoteCache,
} from './decision-contract.ts'

const CacheDirectory = Schema.NonEmptyString.check(Schema.makeFilter((value: string) => !value.includes('\0')))
const isCacheDirectory = Schema.is(CacheDirectory)

type OpenDecision = Readonly<{ remote: RemoteOptions | undefined; slot: CacheSlot; snapshot: PredicateRequest }>

const validateOptions = (options: DecisionClientOptions): Effect.Effect<DecisionClientOptions, DecisionError> => {
  if (!Number.isInteger(options.ttlSeconds)) {
    return Effect.fail(decisionError('invalid-configuration', 'ttlSeconds must be an integer.'))
  }
  if (!isCacheDirectory(options.cacheDir)) {
    return Effect.fail(decisionError('invalid-configuration', 'A caller-private cache directory is required.'))
  }
  if (options.mode === 'remote' && !isHeaderValue(options.token)) {
    return Effect.fail(decisionError('invalid-configuration', 'The token contains an invalid HTTP header character.'))
  }
  return Effect.succeed(options)
}

const openDecision = (
  options: DecisionClientOptions,
  request: PredicateRequest,
): Effect.Effect<OpenDecision, DecisionError> =>
  Effect.gen(function* () {
    const { cacheDir, ttlSeconds } = yield* validateOptions(options)
    const parsed = parseRequest(request)
    if (Result.isFailure(parsed)) {
      return yield* Effect.fail(parsed.failure)
    }
    const snapshot = parsed.success
    const remote = options.mode === 'remote' ? options : undefined
    return { remote, slot: cacheSlot(cacheDir, ttlSeconds, snapshot), snapshot }
  })

const resolveOnMiss = ({ remote, slot, snapshot }: OpenDecision): Decision =>
  Effect.matchEffect(readCache(slot), {
    onFailure: (error) => {
      if (Predicate.isNullish(remote) || error.code !== 'cache-miss') {
        return Effect.fail(error)
      }
      return fetchDecision(snapshot, remote, slot).pipe(Effect.tap((probability) => writeCache(slot, probability)))
    },
    onSuccess: Effect.succeed,
  })

export const createDecisionClient = (options: DecisionClientOptions): DecisionClient => {
  const settings = { ...options }
  return {
    lookup: (request) => openDecision(settings, request).pipe(Effect.flatMap(({ slot }) => readCache(slot))),
    resolve: (request) => openDecision(settings, request).pipe(Effect.flatMap(resolveOnMiss)),
  }
}

/**
 * Compute the provider-specific v1 SHA-256 digest.
 * @param {PredicateRequest} request The predicate request.
 * @returns {string} The lowercase hexadecimal digest.
 */
export const predicateKey = (request: PredicateRequest): string => {
  const parsed = parseRequest(request)
  if (Result.isFailure(parsed)) {
    throw parsed.failure
  }
  return hashRequest(parsed.success)
}

/**
 * Execute only the synchronous, cache-only lookup for hosts such as Oxlint.
 * @param {DecisionClient} client A Decision Kit client.
 * @param {PredicateRequest} request The predicate to look up.
 * @returns {Result.Result<number, DecisionError>} A cached probability or a typed failure.
 */
export const lookupSync = (client: DecisionClient, request: PredicateRequest): Result.Result<number, DecisionError> =>
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Oxlint rule visitors cannot suspend.
  Effect.runSync(Effect.result(client.lookup(request)))
