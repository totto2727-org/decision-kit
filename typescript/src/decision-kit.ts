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
import { cacheSlot, hashRequest, readCache, readSnapshot, writeCache } from './predicate-cache.ts'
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
type CacheSettings = Pick<DecisionClientOptions, 'cacheDir' | 'ttlSeconds'>

const validateCache = (options: CacheSettings): Effect.Effect<void, DecisionError> => {
  if (!Number.isInteger(options.ttlSeconds)) {
    return Effect.fail(decisionError('invalid-configuration', 'ttlSeconds must be an integer.'))
  }
  if (!isCacheDirectory(options.cacheDir)) {
    return Effect.fail(decisionError('invalid-configuration', 'A caller-private cache directory is required.'))
  }
  return Effect.void
}

const openDecision = (
  options: DecisionClientOptions,
  request: PredicateRequest,
): Effect.Effect<OpenDecision, DecisionError> =>
  Effect.gen(function* () {
    yield* validateCache(options)
    const { cacheDir, ttlSeconds } = options
    const remote = options.mode === 'remote' ? options : undefined
    if (Predicate.isNotNullish(remote) && !isHeaderValue(remote.token)) {
      return yield* Effect.fail(
        decisionError('invalid-configuration', 'The token contains an invalid HTTP header character.'),
      )
    }
    const snapshot = yield* Effect.fromResult(parseRequest(request))
    const slot = yield* cacheSlot(cacheDir, ttlSeconds, snapshot)
    return { remote, slot, snapshot }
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
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The platform digest is synchronous; keep the public key helper pure.
  return Effect.runSync(hashRequest(parsed.success))
}

export interface DecisionSnapshot {
  /** Look up a probability without filesystem or network access. */
  lookup: (request: PredicateRequest) => Result.Result<number, DecisionError>
}

/**
 * Load the local cache before entering a synchronous host. Does not contact any provider.
 * @param {CacheSettings} options The cache directory and freshness window.
 * @returns {Effect.Effect<DecisionSnapshot, DecisionError>} The in-memory view of the cache.
 */
export const loadDecisionSnapshot = (options: CacheSettings): Effect.Effect<DecisionSnapshot, DecisionError> =>
  Effect.gen(function* () {
    yield* validateCache(options)
    const read = yield* readSnapshot(options.cacheDir, options.ttlSeconds)
    return {
      lookup(request: PredicateRequest): Result.Result<number, DecisionError> {
        const decision = Effect.fromResult(parseRequest(request)).pipe(
          Effect.flatMap(hashRequest),
          Effect.flatMap(read),
        )
        // oxlint-disable-next-line rules/no-effect-runtime-run -- A prepared snapshot has no asynchronous operations.
        return Effect.runSync(Effect.result(decision))
      },
    }
  })
