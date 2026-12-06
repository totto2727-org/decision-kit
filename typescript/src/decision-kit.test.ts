import { Effect, Result } from 'effect'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import {
  answerBody,
  assertFailure,
  cacheRecord,
  connection,
  filename,
  fileSystem,
  key,
  lookup,
  paths,
  predicate,
  remoteClient,
  request,
  resolution,
  run,
  ttlSeconds,
  useCache,
  withConnectionField,
  withPredicateField,
  writeFixture,
} from './decision-kit-test-helpers.ts'
import type { MockTransport } from './decision-kit-test-helpers.ts'
import { createDecisionClient, loadDecisionSnapshot, predicateKey } from './decision-kit.ts'
import type { DecisionError, PredicateRequest } from './decision-kit.ts'

const changedFields = (value: string): PredicateRequest[] => [
  ...Object.keys(connection).map((field) => withConnectionField(field, value)),
  ...Object.keys(predicate).map((field) => withPredicateField(field, value)),
]

describe('predicate decisions: keys and lazy lookup', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('hashes v1 byte lengths, preserves Unicode, and rejects lone surrogates', async () => {
    expect.hasAssertions()
    const explicit = {
      ...request,
      connection: { ...connection, provider: 'openai-decisions' },
    } satisfies PredicateRequest
    await expect(run(Effect.forEach([request, explicit], predicateKey))).resolves.toStrictEqual([key, key])
    const distinct = [
      { ...request, input: 'e\u0301' },
      { ...request, input: 'é' },
      { ...request, input: 'c', predicate: { ...predicate, instructions: 'ab' } },
      { ...request, input: 'bc', predicate: { ...predicate, instructions: 'a' } },
    ]
    const digests = await run(Effect.forEach(distinct, predicateKey))
    expect(new Set(digests).size).toBe(distinct.length)
    const changed = await run(Effect.forEach(changedFields('changed'), predicateKey))
    expect(changed).not.toContain(key)
    const malformed = [
      ...changedFields('\uD800'),
      { ...request, input: '\uD800' },
      withConnectionField('scope', ''),
      withConnectionField('scope', ' \t\n'),
    ]
    const failures = await run(Effect.forEach(malformed, (candidate) => Effect.result(predicateKey(candidate))))
    failures.forEach((failure) => {
      expect(failure).toMatchObject({ failure: { code: 'invalid-request' } })
    })
  })

  test('reuses equivalent request parts and isolates a replacement of any one part', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const client = createDecisionClient({ cacheDir, ttlSeconds })
    const now = 1_700_000_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now * 1000)
    const path = paths.join(cacheDir, filename)
    const record = JSON.stringify(cacheRecord(now, 0.75))
    await run(fileSystem.writeFileString(path, record))
    const reused = { connection: { ...connection }, input: request.input, predicate: { ...predicate } }
    await expect(run(predicateKey(reused))).resolves.toBe(key)
    await expect(run(lookup(client, reused))).resolves.toStrictEqual(Result.succeed(0.75))
    const replacements = [
      { ...reused, connection: { ...connection, scope: 'tenant:elsewhere' } },
      { ...reused, predicate: { ...predicate, instructions: 'Is this reproducible?' } },
      { ...reused, input: 'A different incident' },
    ]
    const keys = await run(Effect.forEach(replacements, predicateKey))
    expect(new Set([key, ...keys]).size).toBe(4)
    const lookups = Effect.forEach(replacements, (replacement) => lookup(client, replacement))
    await expect(run(lookups)).resolves.toMatchObject(replacements.map(() => ({ failure: { code: 'cache-miss' } })))
  })

  test('lookup and resolve are lazy before execution', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const transport = vi.fn<MockTransport>().mockResolvedValue(Response.json(answerBody))
    const client = remoteClient(cacheDir, transport)
    const offlineRead = client.lookup(request)
    const online = client.resolve(request)
    expect(transport).not.toHaveBeenCalled()
    await expect(run(fileSystem.readDirectory(cacheDir))).resolves.toStrictEqual([])
    const offline = createDecisionClient({ cacheDir, ttlSeconds })
    assertFailure(await run(resolution(offline, request)), 'cache-miss')
    await expect(run(online)).resolves.toBe(0.75)
    expect(transport).toHaveBeenCalledOnce()
    await expect(run(offlineRead)).resolves.toBe(0.75)
  })
})

describe('predicate decisions: cache snapshots and freshness', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('loaded cache snapshot serves hits after file removal and expires by TTL', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const now = 1_700_000_000_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    const transport = vi.fn<MockTransport>().mockResolvedValue(Response.json(answerBody))
    const empty = await run(loadDecisionSnapshot({ cacheDir, ttlSeconds }))
    assertFailure(await run(lookup(empty, request)), 'cache-miss')
    await run(remoteClient(cacheDir, transport).resolve(request))
    const snapshot = await run(loadDecisionSnapshot({ cacheDir, ttlSeconds }))
    await run(fileSystem.remove(paths.join(cacheDir, filename)))
    await expect(run(snapshot.lookup(request))).resolves.toBe(0.75)
    assertFailure(await run(lookup(empty, request)), 'cache-miss')
    const offline = createDecisionClient({ cacheDir, ttlSeconds })
    assertFailure(await run(lookup(offline, request)), 'cache-miss')
    vi.setSystemTime(now + ttlSeconds * 1000)
    assertFailure(await run(lookup(snapshot, request)), 'cache-miss')
  })

  test('accepts valid cache records within both freshness windows and rejects stale records', async ({
    onTestFinished,
  }) => {
    expect.hasAssertions()
    const cacheDir = await useCache(onTestFinished)
    const client = createDecisionClient({ cacheDir, ttlSeconds })
    const now = 1_700_000_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now * 1000)
    const valid = cacheRecord(now)
    const path = paths.join(cacheDir, filename)
    const check = (body: string | Uint8Array): Effect.Effect<Result.Result<number, DecisionError>> =>
      writeFixture(path, body).pipe(Effect.orDie, Effect.andThen(lookup(client, request)))
    const probabilities = [0, 0.5, 1]
    const hits = await run(
      Effect.forEach(probabilities, (probability) => check(JSON.stringify({ ...valid, probability }))),
    )
    expect(hits).toStrictEqual(probabilities.map((probability) => Result.succeed(probability)))
    const nearExpiry = JSON.stringify({ ...valid, createdAt: now - 59, expiresAt: now + 1 })
    await expect(run(check(nearExpiry))).resolves.toStrictEqual(Result.succeed(0))
    const stale = [{ createdAt: now + 1 }, { createdAt: now - 60 }, { expiresAt: now }]
    const misses = await run(Effect.forEach(stale, (fields) => check(JSON.stringify({ ...valid, ...fields }))))
    misses.forEach((result) => {
      assertFailure(result, 'cache-miss')
    })
  })

  test('rejects malformed or out-of-range cache records as cache-invalid', async ({ onTestFinished }) => {
    expect.hasAssertions()
    const cacheDir = await useCache(onTestFinished)
    const client = createDecisionClient({ cacheDir, ttlSeconds })
    const now = 1_700_000_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now * 1000)
    const valid = cacheRecord(now)
    const path = paths.join(cacheDir, filename)
    const check = (body: string | Uint8Array): Effect.Effect<Result.Result<number, DecisionError>> =>
      writeFixture(path, body).pipe(Effect.orDie, Effect.andThen(lookup(client, request)))
    const invalidFields = [
      { version: 2 },
      { key: 'wrong' },
      { createdAt: now + 0.1 },
      { expiresAt: `${now}` },
      { probability: 2 },
      { probability: '0' },
    ]
    const invalidBodies = [
      '{',
      '[]',
      JSON.stringify(valid).replace('"probability":0', '"probability":1e309'),
      new Uint8Array([192, 128]),
      ...invalidFields.map((fields) => JSON.stringify({ ...valid, ...fields })),
    ]
    const invalid = await run(Effect.forEach(invalidBodies, check))
    invalid.forEach((result) => {
      assertFailure(result, 'cache-invalid')
    })
  })

  test('validates cache settings in the typed failure channel', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const invalidTtls = [60.5, Number.NaN]
    const checkTtl = (ttl: number): Effect.Effect<Result.Result<number, DecisionError>> =>
      lookup(createDecisionClient({ cacheDir, ttlSeconds: ttl }), request)
    const invalid = await run(Effect.forEach(invalidTtls, checkTtl))
    invalid.forEach((result) => {
      assertFailure(result, 'invalid-configuration')
    })
    const shortAndLongTtls = [0, 59, 2_592_001]
    const lookups = await run(Effect.forEach(shortAndLongTtls, checkTtl))
    expect(lookups).toMatchObject(shortAndLongTtls.map(() => ({ failure: { code: 'cache-miss' } })))
  })
})
