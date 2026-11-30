// oxlint-disable-next-line rules/no-node-imports, rules/no-raw-crypto -- The public predicate key and cache lookup are synchronous. Persisted cache keys use SHA-256.
import { createHash } from 'node:crypto'
// oxlint-disable-next-line rules/no-node-imports -- Oxlint rule visitors cannot suspend while reading the cache.
import { readFileSync } from 'node:fs'
// oxlint-disable-next-line rules/no-node-imports -- Resolve cache files using Node host path semantics.
import Path from 'node:path'

import { NodeFileSystem } from '@effect/platform-node'
import { Clock, Effect, FileSystem, Predicate, Schema } from 'effect'

import { decisionError, Probability } from './decision-contract.ts'
import type { Connection, Decision, DecisionError, PredicateRequest } from './decision-contract.ts'

const MillisPerSecond = 1000
const PrivateDirectory = 0o700
const PrivateFile = 0o600
const CacheVersion = 1
const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / MillisPerSecond)))
const EpochSeconds = Schema.Number.check(Schema.makeFilter(Number.isInteger, { expected: 'an integer' }))
const CacheRecord = Schema.Struct({
  createdAt: EpochSeconds,
  expiresAt: EpochSeconds,
  key: Schema.String,
  probability: Probability,
  version: Schema.Literal(CacheVersion),
})
const decodeCache = Schema.decodeEffect(Schema.fromJsonString(CacheRecord))
const isMissingFile = Schema.is(Schema.Struct({ code: Schema.Literal('ENOENT') }))
const utf8 = new TextDecoder('utf-8', { fatal: true })

const keyPrefix = (connection: Connection): string[] => {
  const { scope, endpoint } = connection
  if (connection.provider !== 'jev') {
    return ['decision-kit/predicate/v1', scope, endpoint]
  }
  if (Predicate.isNullish(connection.gatewayId)) {
    return ['decision-kit/predicate/jev-systemone/v1', scope, endpoint]
  }
  return ['decision-kit/predicate/jev/v1', scope, endpoint, connection.gatewayId]
}

export const hashRequest = ({ connection, input, predicate }: PredicateRequest): string => {
  const fields = [...keyPrefix(connection), connection.model, predicate.name, predicate.instructions, input]
  const hash = createHash('sha256')
  fields.forEach((field) => {
    hash.update(`${Buffer.byteLength(field, 'utf8')}:`, 'ascii')
    hash.update(field, 'utf8')
  })
  return hash.digest('hex')
}

export type CacheSlot = Readonly<{ dir: string; key: string; path: string; ttl: number }>

export const cacheSlot = (cacheDir: string, ttl: number, request: PredicateRequest): CacheSlot => {
  const key = hashRequest(request)
  const dir = Path.resolve(cacheDir)
  return { dir, key, path: Path.join(dir, `${key}.json`), ttl }
}

const readCacheText = (path: string): Effect.Effect<string, DecisionError> =>
  Effect.gen(function* () {
    const bytes = yield* Effect.try({
      catch: (cause) =>
        isMissingFile(cause)
          ? decisionError('cache-miss', 'No local predicate decision for this request.')
          : decisionError('cache-read', 'Could not read the local predicate decision.'),
      // oxlint-disable-next-line node/no-sync -- This is the cache-only lookup used in synchronous lint visitors.
      try: () => readFileSync(path),
    })
    return yield* Effect.try({
      catch: () => decisionError('cache-invalid', 'Local predicate decision is not valid UTF-8.'),
      try: () => utf8.decode(bytes),
    })
  })

export const readCache = ({ path, key, ttl }: CacheSlot): Decision =>
  Effect.gen(function* () {
    const text = yield* readCacheText(path)
    const record = yield* decodeCache(text).pipe(
      Effect.mapError(() =>
        decisionError('cache-invalid', 'Local predicate decision does not match the v1 cache contract.'),
      ),
    )
    if (record.key !== key) {
      return yield* Effect.fail(
        decisionError('cache-invalid', 'Local predicate decision does not match the requested key.'),
      )
    }
    const now = yield* nowSeconds
    if (record.createdAt > now || now >= record.expiresAt || now - record.createdAt >= ttl) {
      return yield* Effect.fail(
        decisionError('cache-miss', 'Local predicate decision is outside its freshness window.'),
      )
    }
    return record.probability
  })

export const writeCache = (slot: CacheSlot, probability: number): Effect.Effect<void, DecisionError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const createdAt = yield* nowSeconds
    const record: typeof CacheRecord.Type = {
      createdAt,
      expiresAt: createdAt + slot.ttl,
      key: slot.key,
      probability,
      version: CacheVersion,
    }
    yield* fs.makeDirectory(slot.dir, { mode: PrivateDirectory, recursive: true })
    const temporaryDir = yield* fs.makeTempDirectoryScoped({ directory: slot.dir, prefix: 'decision-kit-' })
    const temporaryPath = Path.join(temporaryDir, 'record.json')
    yield* fs.writeFileString(temporaryPath, JSON.stringify(record), { flag: 'wx', mode: PrivateFile })
    yield* fs.rename(temporaryPath, slot.path)
  }).pipe(
    Effect.scoped,
    Effect.uninterruptible,
    Effect.provide(NodeFileSystem.layer),
    Effect.mapError(() => decisionError('cache-write', 'Could not write the local predicate decision.')),
  )
