/* oxlint-disable eslint/max-lines, eslint/max-lines-per-function, eslint/max-statements, vitest/max-expects -- Keep each scenario's wire, cache, and outcome checks together. */
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Effect, Exit, FileSystem, Match, Option, Path, Predicate, Result, Scope } from 'effect'
import { Headers, HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'
import type { HttpClientRequest } from 'effect/http'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createDecisionClient, loadDecisionSnapshot, predicateKey } from './decision-kit.ts'
import type {
  Connection,
  DecisionClient,
  DecisionError,
  DecisionErrorCode,
  PredicateRequest,
  RemoteCache,
} from './decision-kit.ts'

const connection = {
  endpoint: 'https://gateway.ai.cloudflare.com/v1/mock/gateway/openai/decisions',
  model: 'gpt-6-luna',
  scope: 'tenant:東京',
} satisfies Connection
const predicate = { instructions: 'Is this urgent?', name: 'urgent' } satisfies PredicateRequest['predicate']
const request = { connection, input: '東京: broken 🚨', predicate } satisfies PredicateRequest
const jevRequest = {
  ...request,
  connection: {
    ...connection,
    endpoint: 'https://api.cloudflare.com/client/v4/accounts/mock/ai/run',
    gatewayId: 'test-gateway',
    model: 'typesafe/jev',
    provider: 'jev',
  },
} satisfies PredicateRequest
const systemOneRequest = {
  ...request,
  connection: {
    ...connection,
    endpoint: 'https://api.typesafe.ai/v1/systemone',
    model: 'jev-latest',
    provider: 'jev',
  },
} satisfies PredicateRequest
const proxyEndpoint = 'https://decisions.example.test:8443/custom%20predicates/V2/predicate'
const key = '608522ea367b87110bafd75a590d712569324332f7f71351011f05de709f3c9e'
const answer = { name: request.predicate.name, probability: 0.75, type: 'predicate' }
const answerBody = { answers: [answer], model: request.connection.model }
const filename = `${key}.json`
const jevAnswer = { noul: 0.25, type: 'noul' }
const jevCompleted = { result: { answers: { urgent: jevAnswer }, model: 'jev-1.13.0' }, state: 'Completed' }
const jevResponse = { result: jevCompleted, success: true }
const ttlSeconds = 60

const resolution = (
  client: DecisionClient,
  input: PredicateRequest,
): Effect.Effect<Result.Result<number, DecisionError>> => Effect.result(client.resolve(input))

const assertFailure = (result: Result.Result<number, DecisionError>, code: DecisionErrorCode): void => {
  expect(result).toMatchObject({ failure: { code } })
}

const run = async <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Execute effects at the Vitest boundary.
  Effect.runPromise(effect)

const services = Effect.all({ fileSystem: FileSystem.FileSystem, paths: Path.Path })
const { fileSystem, paths } = await run(services.pipe(Effect.provide([NodeFileSystem.layer, NodePath.layer])))

const useCache = async (onTestFinished: (cleanup: () => Promise<void>) => void): Promise<string> =>
  run(
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      onTestFinished(async () => run(Scope.close(scope, Exit.void)))
      return yield* fileSystem.makeTempDirectoryScoped({ prefix: 'decision-kit-test-' }).pipe(Scope.provide(scope))
    }),
  )

const lookup = (
  client: Pick<DecisionClient, 'lookup'>,
  input: PredicateRequest,
): Effect.Effect<Result.Result<number, DecisionError>> => Effect.result(client.lookup(input))

type MockTransport = (request: HttpClientRequest.HttpClientRequest, url: URL) => Promise<Response>

const remoteClient = (
  cacheDir: string,
  transport: MockTransport,
  options: Readonly<{ endpoint?: string; gatewayToken?: string; remoteCache?: RemoteCache }> = {},
): DecisionClient =>
  createDecisionClient({
    ...options,
    cacheDir,
    httpClient: HttpClient.make((wire, url) =>
      Effect.tryPromise({
        catch: (cause) =>
          new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ cause, request: wire }) }),
        try: async () => transport(wire, url),
      }).pipe(Effect.map((response) => HttpClientResponse.fromWeb(wire, response))),
    ),
    mode: 'remote',
    token: 'mock-token',
    ttlSeconds,
  })

const decodeRequestBody = (body: unknown): unknown =>
  Predicate.isUint8Array(body) ? JSON.parse(new TextDecoder().decode(body)) : undefined

const requestBody = (wire?: HttpClientRequest.HttpClientRequest): unknown =>
  Match.value(wire?.body).pipe(
    Match.tag('Uint8Array', ({ body }) => decodeRequestBody(body)),
    Match.option,
    Option.getOrUndefined,
  )

const providerHeaders = (wire?: HttpClientRequest.HttpClientRequest): Readonly<Record<string, string>> => ({
  ...Headers.remove(wire?.headers ?? Headers.empty, 'content-length'),
})

const withEndpoint = (candidate: PredicateRequest, endpoint: string): PredicateRequest => ({
  ...candidate,
  connection: { ...candidate.connection, endpoint },
})

const withConnectionField = (field: string, value: string): PredicateRequest => ({
  ...request,
  connection: { ...connection, [field]: value },
})

const withPredicateField = (field: string, value: string): PredicateRequest => ({
  ...request,
  predicate: { ...predicate, [field]: value },
})

const cacheRecord = (now: number, probability = 0): object => ({
  createdAt: now,
  expiresAt: now + 500,
  key,
  probability,
  version: 1,
})

const writeFixture = (path: string, body: string | Uint8Array): ReturnType<FileSystem.FileSystem['writeFileString']> =>
  Predicate.isString(body) ? fileSystem.writeFileString(path, body) : fileSystem.writeFile(path, body)

describe('predicate decisions', () => {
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
    const changedFields = (value: string): PredicateRequest[] => [
      ...Object.keys(connection).map((field) => withConnectionField(field, value)),
      ...Object.keys(predicate).map((field) => withPredicateField(field, value)),
    ]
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

  test('lookup is lazy and a loaded cache snapshot is synchronous', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const now = 1_700_000_000_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    const transport = vi.fn<MockTransport>().mockResolvedValue(Response.json(answerBody))
    const client = remoteClient(cacheDir, transport)
    const offlineRead = client.lookup(request)
    const online = client.resolve(request)
    expect(transport).not.toHaveBeenCalled()
    await expect(run(fileSystem.readDirectory(cacheDir))).resolves.toStrictEqual([])
    const empty = await run(loadDecisionSnapshot({ cacheDir, ttlSeconds }))
    assertFailure(await run(lookup(empty, request)), 'cache-miss')
    const offline = createDecisionClient({ cacheDir, ttlSeconds })
    assertFailure(await run(resolution(offline, request)), 'cache-miss')
    expect(transport).not.toHaveBeenCalled()
    await expect(run(online)).resolves.toBe(0.75)
    expect(transport).toHaveBeenCalledOnce()
    await expect(run(offlineRead)).resolves.toBe(0.75)
    const snapshot = await run(loadDecisionSnapshot({ cacheDir, ttlSeconds }))
    await run(fileSystem.remove(paths.join(cacheDir, filename)))
    await expect(run(snapshot.lookup(request))).resolves.toBe(0.75)
    assertFailure(await run(lookup(empty, request)), 'cache-miss')
    assertFailure(await run(lookup(offline, request)), 'cache-miss')
    vi.setSystemTime(now + ttlSeconds * 1000)
    assertFailure(await run(lookup(snapshot, request)), 'cache-miss')
  })

  test('accepts only valid cache records within both freshness windows', async ({ onTestFinished }) => {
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
    const hitCases = probabilities.map((probability) => JSON.stringify({ ...valid, probability }))
    const hits = await run(Effect.forEach(hitCases, check))
    expect(hits).toStrictEqual(probabilities.map((probability) => Result.succeed(probability)))
    const nearExpiry = JSON.stringify({ ...valid, createdAt: now - 59, expiresAt: now + 1 })
    await expect(run(check(nearExpiry))).resolves.toStrictEqual(Result.succeed(0))
    const stale = [{ createdAt: now + 1 }, { createdAt: now - 60 }, { expiresAt: now }]
    const missCases = stale.map((fields) => JSON.stringify({ ...valid, ...fields }))
    const misses = await run(Effect.forEach(missCases, check))
    misses.forEach((result) => {
      assertFailure(result, 'cache-miss')
    })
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

  test('openAI sends one opt-in request and writes a private v1 cache record', async ({ onTestFinished }) => {
    const cacheDir = paths.join(await useCache(onTestFinished), 'nested')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_700_000_000_000)
    const transport = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(answerBody))
    const client = createDecisionClient({ cacheDir, mode: 'remote', token: 'mock-token', ttlSeconds })
    await expect(run(client.resolve(request))).resolves.toBe(0.75)
    await expect(run(client.resolve(request))).resolves.toBe(0.75)
    expect(transport).toHaveBeenCalledOnce()
    const [[url, init] = []] = transport.mock.calls
    expect(url).toHaveProperty('href', request.connection.endpoint)
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    const headers = Object.fromEntries(new globalThis.Headers(init?.headers))
    expect(headers).toStrictEqual({
      'cf-aig-authorization': 'Bearer mock-token',
      'cf-aig-cache-key': `decision-v1-${key}`,
      'cf-aig-cache-ttl': `${ttlSeconds}`,
      'cf-aig-skip-cache': 'false',
      'content-type': 'application/json',
    })
    expect(decodeRequestBody(init?.body)).toStrictEqual({
      input: request.input,
      model: request.connection.model,
      questions: [{ instructions: request.predicate.instructions, name: request.predicate.name, type: 'predicate' }],
    })
    await expect(run(fileSystem.readDirectory(cacheDir))).resolves.toStrictEqual([filename])
    const path = paths.join(cacheDir, filename)
    const cacheText = await run(fileSystem.readFileString(path))
    const record: unknown = JSON.parse(cacheText)
    expect(record).toStrictEqual({
      createdAt: 1_700_000_000,
      expiresAt: 1_700_000_060,
      key,
      probability: 0.75,
      version: 1,
    })
  })

  test.skipIf(paths.sep === '\\')('creates private POSIX cache entries', async ({ onTestFinished }) => {
    const cacheDir = paths.join(await useCache(onTestFinished), 'private')
    const transport = vi.fn<MockTransport>().mockResolvedValue(Response.json(answerBody))
    await run(remoteClient(cacheDir, transport).resolve(request))
    const modes = await run(
      Effect.forEach([cacheDir, paths.join(cacheDir, filename)], (path) =>
        fileSystem.stat(path).pipe(Effect.map((info) => info.mode)),
      ),
    )
    // oxlint-disable-next-line eslint/no-bitwise -- POSIX groups and other permission bits are represented as a mask.
    expect(modes.map((mode) => mode & 0o077)).toStrictEqual([0, 0])
  })

  test('jev sends the universal Workers AI request and never reuses another provider or Gateway cache entry', async ({
    onTestFinished,
  }) => {
    const cacheDir = await useCache(onTestFinished)
    const candidate = {
      ...jevRequest,
      connection: { ...jevRequest.connection, gatewayId: 'custom/team.name', model: 'typesafe/custom-jev' },
    }
    const alternateGateway = { ...candidate, connection: { ...candidate.connection, gatewayId: 'another' } }
    const transport = vi
      .fn<MockTransport>()
      .mockResolvedValueOnce(
        Response.json({ ...jevResponse, result: { ...jevCompleted, result: { answers: { urgent: jevAnswer } } } }),
      )
      .mockResolvedValueOnce(Response.json(answerBody))
    const client = remoteClient(cacheDir, transport)
    const jevKey = await run(predicateKey(candidate))
    const otherKeys = await run(Effect.forEach([jevRequest, alternateGateway], predicateKey))
    expect(jevKey).not.toBe(key)
    expect(otherKeys).not.toContain(jevKey)
    await expect(run(client.resolve(candidate))).resolves.toBe(0.25)
    await expect(run(client.resolve(candidate))).resolves.toBe(0.25)
    expect(transport).toHaveBeenCalledOnce()
    const [[wire, url] = []] = transport.mock.calls
    expect(url).toHaveProperty('href', jevRequest.connection.endpoint)
    expect(wire).toMatchObject({ method: 'POST' })
    const headers = providerHeaders(wire)
    expect(headers).toStrictEqual({
      authorization: 'Bearer mock-token',
      'cf-aig-cache-key': `decision-v1-${jevKey}`,
      'cf-aig-cache-ttl': `${ttlSeconds}`,
      'cf-aig-gateway-id': candidate.connection.gatewayId,
      'cf-aig-skip-cache': 'false',
      'content-type': 'application/json',
    })
    expect(requestBody(wire)).toStrictEqual({
      input: {
        questions: { urgent: { instructions: request.predicate.instructions, type: 'noul' } },
        state: request.input,
      },
      model: candidate.connection.model,
    })
    assertFailure(await run(lookup(client, request)), 'cache-miss')
    assertFailure(await run(lookup(client, alternateGateway)), 'cache-miss')
    await expect(run(client.resolve(request))).resolves.toBe(0.75)
    const entries = await run(fileSystem.readDirectory(cacheDir))
    expect(entries.toSorted()).toStrictEqual([`${jevKey}.json`, filename].toSorted())
  })

  test('does not send credentials to any endpoint outside the selected provider route', async ({ onTestFinished }) => {
    const transport = vi.fn<MockTransport>()
    const client = remoteClient(await useCache(onTestFinished), transport)
    const { endpoint } = connection
    const candidates = [
      withEndpoint(request, 'https://direct.example.test/openai/decisions'),
      withEndpoint(request, endpoint.replace('gateway.ai.cloudflare.com', 'gateway.ai.cloudflare.com@example.test')),
      withEndpoint(request, endpoint.replace('https:', 'http:')),
      withEndpoint(request, jevRequest.connection.endpoint),
      withEndpoint(jevRequest, endpoint),
      withEndpoint(jevRequest, 'https://api.typesafe.ai/v1/run'),
      withEndpoint(jevRequest, systemOneRequest.connection.endpoint),
      withEndpoint(request, systemOneRequest.connection.endpoint),
      withEndpoint(systemOneRequest, jevRequest.connection.endpoint),
      { ...jevRequest, connection: { ...jevRequest.connection, gatewayId: 'invalid\n' } },
    ]
    const checks = Effect.forEach(candidates, (candidate) => resolution(client, candidate))
    const results = await run(checks)
    results.forEach((result) => {
      assertFailure(result, 'invalid-request')
    })
    expect(transport).not.toHaveBeenCalled()
  })

  test('pins the full proxy URL and does not fall back to a standard endpoint', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const transport = vi.fn<MockTransport>().mockResolvedValue(Response.json(answerBody))
    const endpoint = 'https://Decisions.example.test:8443/old/../custom%20predicates/v2/?region=test#local'
    const client = remoteClient(cacheDir, transport, { endpoint })
    const candidate = withEndpoint(request, endpoint)
    assertFailure(await run(resolution(client, request)), 'invalid-request')
    const withTrailingSlash = withEndpoint(candidate, `${endpoint}/`)
    assertFailure(await run(resolution(client, withTrailingSlash)), 'invalid-request')
    expect(transport).not.toHaveBeenCalled()
    await expect(run(client.resolve(candidate))).resolves.toBe(0.75)
    const [[wire, url] = []] = transport.mock.calls
    expect(url).toHaveProperty('href', 'https://decisions.example.test:8443/custom%20predicates/v2/?region=test')
    expect(wire).toMatchObject({ method: 'POST' })
    expect(providerHeaders(wire)).toStrictEqual({
      authorization: 'Bearer mock-token',
      'content-type': 'application/json',
    })
    expect(requestBody(wire)).toStrictEqual({
      input: request.input,
      model: request.connection.model,
      questions: [{ instructions: request.predicate.instructions, name: request.predicate.name, type: 'predicate' }],
    })
  })

  test('rejects malformed pins before invoking the transport', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const transport = vi.fn<MockTransport>()
    const endpoints = [
      '/custom/V2/predicate',
      'http://decisions.example.test/path',
      'https://user@decisions.example.test/path',
      'https://decisions.example.test:65536/path',
    ]
    const checks = Effect.forEach(endpoints, (endpoint) => {
      const client = remoteClient(cacheDir, transport, { endpoint })
      return resolution(client, withEndpoint(request, endpoint))
    })
    const results = await run(checks)
    results.forEach((result) => {
      assertFailure(result, 'invalid-configuration')
    })
    expect(transport).not.toHaveBeenCalled()
  })

  test('requires a pin for lookalike Cloudflare hosts, ports, and routes', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const transport = vi.fn<MockTransport>()
    const client = remoteClient(cacheDir, transport)
    const candidates = [
      withEndpoint(request, 'https://gateway.ai.cloudflare.com.example.test/v1/account/team/openai/decisions'),
      withEndpoint(request, 'https://gateway.ai.cloudflare.com:8443/v1/account/team/openai/decisions'),
      withEndpoint(request, 'https://gateway.ai.cloudflare.com/v1/account/team/openai/decisions/extra'),
      withEndpoint(request, 'https://gateway.ai.cloudflare.com/v1//team/openai/decisions'),
      withEndpoint(request, 'https://gateway.ai.cloudflare.com/v1/account//openai/decisions'),
      withEndpoint(request, 'https://gateway.ai.cloudflare.com/v1/account/extra/team/openai/decisions'),
      withEndpoint(jevRequest, 'https://api.cloudflare.com/client/v4/accounts//ai/run'),
      withEndpoint(jevRequest, 'https://api.cloudflare.com/client/v4/accounts/extra/account/ai/run'),
      withEndpoint(jevRequest, 'https://api.cloudflare.com/client/v4/accounts/account/ai/run/extra'),
    ]
    const checks = Effect.forEach(candidates, (candidate) => resolution(client, candidate))
    const outcomes = await run(checks)
    outcomes.forEach((outcome) => {
      assertFailure(outcome, 'invalid-request')
    })
    expect(transport).not.toHaveBeenCalled()
  })

  test('opts official direct OpenAI in to Cloudflare headers without changing authorization or the local key', async ({
    onTestFinished,
  }) => {
    const candidate = withEndpoint(request, 'https://api.openai.com/v1/decisions')
    const cacheDir = await useCache(onTestFinished)
    const requestKey = await run(predicateKey(candidate))
    const transport = vi.fn<MockTransport>().mockResolvedValue(Response.json(answerBody))
    const cloudflare = remoteClient(cacheDir, transport, { remoteCache: 'cloudflare' })
    await expect(run(cloudflare.resolve(candidate))).resolves.toBe(0.75)
    const [[wire, url] = []] = transport.mock.calls
    expect(url).toHaveProperty('href', candidate.connection.endpoint)
    expect(providerHeaders(wire)).toStrictEqual({
      authorization: 'Bearer mock-token',
      'cf-aig-cache-key': `decision-v1-${requestKey}`,
      'cf-aig-cache-ttl': `${ttlSeconds}`,
      'cf-aig-skip-cache': 'false',
      'content-type': 'application/json',
    })
    const none = remoteClient(cacheDir, transport, { remoteCache: 'none' })
    await expect(run(none.resolve(candidate))).resolves.toBe(0.75)
    expect(transport).toHaveBeenCalledOnce()
    await expect(run(fileSystem.readDirectory(cacheDir))).resolves.toStrictEqual([`${requestKey}.json`])
  })

  test('omits only the cache headers when disabled on both canonical Cloudflare protocols', async ({
    onTestFinished,
  }) => {
    const transport = vi
      .fn<MockTransport>()
      .mockResolvedValueOnce(Response.json(answerBody))
      .mockResolvedValueOnce(Response.json(jevResponse))
    const client = remoteClient(await useCache(onTestFinished), transport, { remoteCache: 'none' })
    await expect(run(client.resolve(request))).resolves.toBe(0.75)
    await expect(run(client.resolve(jevRequest))).resolves.toBe(0.25)
    const headers = transport.mock.calls.map(([wire]) => providerHeaders(wire))
    expect(headers).toStrictEqual([
      { 'cf-aig-authorization': 'Bearer mock-token', 'content-type': 'application/json' },
      {
        authorization: 'Bearer mock-token',
        'cf-aig-gateway-id': jevRequest.connection.gatewayId,
        'content-type': 'application/json',
      },
    ])
  })

  test('sends direct Jev to System One and a pinned proxy using the unwrapped protocol', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const pinned = {
      ...systemOneRequest,
      connection: { ...systemOneRequest.connection, endpoint: proxyEndpoint, model: 'deployed-jev' },
    } as const satisfies PredicateRequest
    const transport = vi
      .fn<MockTransport>()
      .mockResolvedValueOnce(Response.json({ ...jevCompleted.result, usage: { input_tokens: 50 } }))
      .mockResolvedValueOnce(Response.json(jevCompleted.result))
    await expect(run(remoteClient(cacheDir, transport).resolve(systemOneRequest))).resolves.toBe(0.25)
    await expect(run(remoteClient(cacheDir, transport, { endpoint: proxyEndpoint }).resolve(pinned))).resolves.toBe(
      0.25,
    )
    const calls = transport.mock.calls.map(([wire, url]) => ({
      body: requestBody(wire),
      headers: providerHeaders(wire),
      url,
    }))
    expect(calls).toMatchObject(
      [systemOneRequest, pinned].map((candidate) => ({
        body: {
          model: candidate.connection.model,
          questions: { urgent: { instructions: candidate.predicate.instructions, type: 'noul' } },
          state: candidate.input,
        },
        url: { href: candidate.connection.endpoint },
      })),
    )
    expect(calls.map(({ headers }) => headers)).toStrictEqual([
      { authorization: 'Bearer mock-token', 'content-type': 'application/json' },
      { authorization: 'Bearer mock-token', 'content-type': 'application/json' },
    ])
  })

  test('separates provider-native Jev gateway credentials from the remote cache policy', async ({ onTestFinished }) => {
    const endpoint = 'https://gateway.ai.cloudflare.com/v1/mock/gateway/typesafe/v1/systemone'
    const candidate = withEndpoint(systemOneRequest, endpoint)
    const transport = vi
      .fn<MockTransport>()
      .mockResolvedValueOnce(Response.json(jevCompleted.result))
      .mockResolvedValueOnce(Response.json(jevCompleted.result))
      .mockResolvedValueOnce(Response.json(jevCompleted.result))
    const storedKey = remoteClient(await useCache(onTestFinished), transport, { endpoint })
    await expect(run(storedKey.resolve(candidate))).resolves.toBe(0.25)
    const gatewayToken = 'mock-gateway-token'
    const providerKey = remoteClient(await useCache(onTestFinished), transport, {
      endpoint,
      gatewayToken,
      remoteCache: 'none',
    })
    await expect(run(providerKey.resolve(candidate))).resolves.toBe(0.25)
    const providerKeyWithCache = remoteClient(await useCache(onTestFinished), transport, {
      endpoint,
      gatewayToken,
      remoteCache: 'cloudflare',
    })
    await expect(run(providerKeyWithCache.resolve(candidate))).resolves.toBe(0.25)
    const headers = transport.mock.calls.map(([wire]) => providerHeaders(wire))
    const separateAuth = {
      authorization: 'Bearer mock-token',
      'cf-aig-authorization': `Bearer ${gatewayToken}`,
      'content-type': 'application/json',
    }
    const requestKey = await run(predicateKey(candidate))
    expect(headers).toStrictEqual([
      { 'cf-aig-authorization': 'Bearer mock-token', 'content-type': 'application/json' },
      separateAuth,
      {
        ...separateAuth,
        'cf-aig-cache-key': `decision-v1-${requestKey}`,
        'cf-aig-cache-ttl': `${ttlSeconds}`,
        'cf-aig-skip-cache': 'false',
      },
    ])
  })

  test('rejects an invalid or ineligible gatewayToken before invoking the transport', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const transport = vi.fn<MockTransport>()
    const samples = [
      { candidate: request, options: { gatewayToken: 'token\r\nInjected: header' } },
      { candidate: jevRequest, options: { gatewayToken: 'mock-gateway-token' } },
      { candidate: systemOneRequest, options: { gatewayToken: 'mock-gateway-token' } },
      ...['https://gateway.ai.cloudflare.com.fake.test/path', 'https://gateway.ai.cloudflare.com:8443/path'].map(
        (endpoint) => ({
          candidate: withEndpoint(systemOneRequest, endpoint),
          options: { endpoint, gatewayToken: 'mock-gateway-token' },
        }),
      ),
    ]
    const checks = Effect.forEach(samples, ({ candidate, options }) => {
      const client = remoteClient(cacheDir, transport, options)
      return resolution(client, candidate)
    })
    const results = await run(checks)
    results.forEach((result) => {
      assertFailure(result, 'invalid-configuration')
    })
    expect(transport).not.toHaveBeenCalled()
  })

  test('rejects cross-protocol and failed System One responses', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const samples = [
      { candidate: systemOneRequest, payload: jevResponse },
      { candidate: systemOneRequest, payload: answerBody },
      { candidate: systemOneRequest, payload: { ...jevCompleted.result, error: { message: 'not a decision' } } },
      { candidate: request, payload: jevCompleted.result },
      { candidate: jevRequest, payload: jevCompleted.result },
    ]
    const checks = Effect.forEach(samples, ({ candidate, payload }) => {
      const transport = vi.fn<MockTransport>().mockResolvedValue(Response.json(payload))
      const client = remoteClient(cacheDir, transport)
      return resolution(client, candidate)
    })
    const results = await run(checks)
    results.forEach((result) => {
      assertFailure(result, 'invalid-response')
    })
    await expect(run(fileSystem.readDirectory(cacheDir))).resolves.toStrictEqual([])
  })

  test('failed atomic replacement cleans up its temporary file', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const path = paths.join(cacheDir, filename)
    const httpClient = HttpClient.make((wire) =>
      fileSystem.makeDirectory(path).pipe(
        Effect.map(() => HttpClientResponse.fromWeb(wire, Response.json(answerBody))),
        Effect.mapError(
          (cause) =>
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ cause, request: wire }),
            }),
        ),
      ),
    )
    const client = createDecisionClient({
      cacheDir,
      httpClient,
      mode: 'remote',
      token: 'mock-token',
      ttlSeconds,
    })
    assertFailure(await run(resolution(client, request)), 'cache-write')
    await expect(run(fileSystem.readDirectory(cacheDir))).resolves.toStrictEqual([filename])
    await expect(run(fileSystem.stat(path))).resolves.toMatchObject({ type: 'Directory' })
    assertFailure(await run(lookup(client, request)), 'cache-read')
  })

  test('validates in-flight judgments against a request snapshot', async ({ onTestFinished }) => {
    const candidate = { ...request, connection: { ...connection }, predicate: { ...predicate } }
    // oxlint-disable-next-line typescript/require-await -- The injected HTTP client mutates the source object after the request begins.
    const client = remoteClient(await useCache(onTestFinished), async () => {
      candidate.predicate.name = 'changed-while-in-flight'
      candidate.connection.model = 'changed-while-in-flight'
      return Response.json(answerBody)
    })
    await expect(run(client.resolve(candidate))).resolves.toBe(0.75)
    await expect(run(lookup(client, request))).resolves.toStrictEqual(Result.succeed(0.75))
    assertFailure(await run(lookup(client, candidate)), 'cache-miss')
  })

  test('rejects HTTP, malformed, incomplete, mismatched, and out-of-range results without caching them', async ({
    onTestFinished,
  }) => {
    const cacheDir = await useCache(onTestFinished)
    const openAIInvalid = [
      { ...answerBody, error: { message: 'not a decision' } },
      { ...answerBody, model: 'unexpected-model' },
      { ...answerBody, answers: [] },
      { ...answerBody, answers: [answer, answer] },
      { ...answerBody, answers: [{ ...answer, name: 'wrong' }] },
      { ...answerBody, answers: [{ ...answer, type: 'score' }] },
      { ...answerBody, answers: [{ ...answer, probability: 1.1 }] },
      { ...answerBody, answers: [{ ...answer, probability: '0.75' }] },
    ]
    const jevResults = [
      { ...jevCompleted.result, answers: {} },
      { ...jevCompleted.result, answers: { wrong: jevAnswer } },
      { ...jevCompleted.result, answers: { urgent: jevAnswer, wrong: jevAnswer } },
      { ...jevCompleted.result, answers: { urgent: { ...jevAnswer, noul: 1.1 } } },
      { ...jevCompleted.result, answers: { urgent: { ...jevAnswer, noul: '0.25' } } },
      { ...jevCompleted.result, answers: { urgent: { ...jevAnswer, type: 'score' } } },
    ]
    const jevInvalid = [
      { ...jevResponse, success: false },
      { ...jevResponse, result: { ...jevCompleted, state: 'Running' } },
      { ...jevResponse, result: jevCompleted.result },
      answerBody,
      ...jevResults.map((result) => ({ result: { result, state: 'Completed' }, success: true })),
    ]
    const invalidCode: DecisionErrorCode = 'invalid-response'
    const samples = [
      ...openAIInvalid.map((value) => ({ candidate: request, code: invalidCode, response: Response.json(value) })),
      ...jevInvalid.map((value) => ({ candidate: jevRequest, code: invalidCode, response: Response.json(value) })),
      { candidate: request, code: 'http', response: Response.redirect('https://example.test') },
      { candidate: jevRequest, code: 'http', response: new Response('mock-token', { status: 401 }) },
      { candidate: request, code: 'invalid-response', response: new Response('malformed JSON') },
    ] satisfies { candidate: PredicateRequest; response: Response; code: DecisionErrorCode }[]
    const checks = Effect.forEach(samples, ({ candidate, code, response }) => {
      const transport = vi.fn<MockTransport>().mockResolvedValue(response)
      const client = remoteClient(cacheDir, transport)
      return resolution(client, candidate).pipe(Effect.map((outcome) => ({ code, outcome })))
    })
    const results = await run(checks)
    results.forEach(({ code, outcome }) => {
      assertFailure(outcome, code)
    })
    const failingTransport = vi.fn<MockTransport>().mockRejectedValue('mock-token')
    const result = await run(resolution(remoteClient(cacheDir, failingTransport), request))
    assertFailure(result, 'network')
    expect(JSON.stringify(result)).not.toContain('mock-token')
    await expect(run(fileSystem.readDirectory(cacheDir))).resolves.toStrictEqual([])
  })
})
