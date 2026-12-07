import { NodeCrypto, NodeFileSystem, NodePath } from '@effect/platform-node'
import { Clock, Effect, FileSystem, Path, Predicate, Result, Schema } from 'effect'
import type { PlatformError } from 'effect'
import { Digest } from 'effect/crypto'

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
const utf8 = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()
const missingRecord = (): DecisionError => decisionError('cache-miss', 'No local predicate decision for this request.')
const isMissing = (error: PlatformError.PlatformError): boolean => Predicate.isTagged('NotFound')(error.reason)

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

export const hashRequest = ({ connection, input, predicate }: PredicateRequest): Effect.Effect<string> => {
  const fields = [...keyPrefix(connection), connection.model, predicate.name, predicate.instructions, input]
  const inputBytes = encoder.encode(fields.map((field) => `${encoder.encode(field).byteLength}:${field}`).join(''))
  return Digest.Digest.use((digest) => digest.digestHex(Digest.sha256, inputBytes)).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- Public cache key hashing is self-contained and wires NodeCrypto at this boundary.
    Effect.provide(NodeCrypto.layerDigest),
  )
}

export type CacheSlot = Readonly<{ dir: string; key: string; path: string; ttl: number }>

export const cacheSlot = (cacheDir: string, ttl: number, request: PredicateRequest): Effect.Effect<CacheSlot> =>
  Effect.gen(function* () {
    const paths = yield* Path.Path
    const key = yield* hashRequest(request)
    const dir = paths.resolve(cacheDir)
    return { dir, key, path: paths.join(dir, `${key}.json`), ttl }
  }).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- Public cache slot resolution is self-contained and wires NodePath at this boundary.
    Effect.provide(NodePath.layer),
  )

const readRecord = (path: string): Effect.Effect<typeof CacheRecord.Type, DecisionError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const bytes = yield* fs
      .readFile(path)
      .pipe(
        Effect.mapError((error) =>
          isMissing(error)
            ? missingRecord()
            : decisionError('cache-read', 'Could not read the local predicate decision.'),
        ),
      )
    const text = yield* Effect.try({
      catch: () => decisionError('cache-invalid', 'Local predicate decision is not valid UTF-8.'),
      try: () => utf8.decode(bytes),
    })
    return yield* decodeCache(text).pipe(
      Effect.mapError(() =>
        decisionError('cache-invalid', 'Local predicate decision does not match the v1 cache contract.'),
      ),
    )
  })

const checkRecord = (record: typeof CacheRecord.Type, key: string, ttl: number): Decision =>
  Effect.gen(function* () {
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

export const readCache = ({ path, key, ttl }: CacheSlot): Decision =>
  readRecord(path).pipe(
    Effect.flatMap((record) => checkRecord(record, key, ttl)),
    // oxlint-disable-next-line rules/no-effect-provide -- Public cache read is self-contained and wires NodeFileSystem at this boundary.
    Effect.provide(NodeFileSystem.layer),
  )

export const readSnapshot = (cacheDir: string, ttl: number): Effect.Effect<(key: string) => Decision, DecisionError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const dir = paths.resolve(cacheDir)
    const files = yield* fs.readDirectoryEntries(dir).pipe(
      Effect.catchIf(isMissing, () => Effect.succeed([])),
      Effect.mapError(() => decisionError('cache-read', 'Could not list the local predicate cache.')),
    )
    const entries = yield* Effect.forEach(
      files.filter(({ name, type }) => type === 'File' && /^[0-9a-f]{64}\.json$/u.test(name)),
      ({ name }) =>
        Effect.result(readRecord(paths.join(dir, name))).pipe(Effect.map((record) => [name, record] as const)),
      { concurrency: 8 },
    )
    const records = new Map(entries)
    return (key: string) => {
      const record = records.get(`${key}.json`)
      if (Predicate.isNullish(record)) {
        return Effect.fail(missingRecord())
      }
      return Result.match(record, {
        onFailure: Effect.fail,
        onSuccess: (value) => checkRecord(value, key, ttl),
      })
    }
  }).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- Public snapshot loader is self-contained and wires NodeFileSystem at this boundary.
    Effect.provide(NodeFileSystem.layer),
    // oxlint-disable-next-line rules/no-effect-provide -- Public snapshot loader is self-contained and wires NodePath at this boundary.
    Effect.provide(NodePath.layer),
  )

export const writeCache = (slot: CacheSlot, probability: number): Effect.Effect<void, DecisionError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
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
    const temporaryPath = paths.join(temporaryDir, 'record.json')
    yield* fs.writeFileString(temporaryPath, JSON.stringify(record), { flag: 'wx', mode: PrivateFile })
    yield* fs.rename(temporaryPath, slot.path)
  }).pipe(
    Effect.scoped,
    Effect.uninterruptible,
    // oxlint-disable-next-line rules/no-effect-provide -- Public cache write is self-contained and wires NodeFileSystem at this boundary.
    Effect.provide(NodeFileSystem.layer),
    // oxlint-disable-next-line rules/no-effect-provide -- Public cache write is self-contained and wires NodePath at this boundary.
    Effect.provide(NodePath.layer),
    Effect.mapError(() => decisionError('cache-write', 'Could not write the local predicate decision.')),
  )
