import { Effect } from 'effect'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import {
  answerBody,
  assertFailure,
  decodeRequestBody,
  filename,
  fileSystem,
  hrefOf,
  jevAnswer,
  jevCompleted,
  jevRequest,
  jevResponse,
  key,
  lookup,
  paths,
  providerHeaders,
  proxyEndpoint,
  remoteClient,
  request,
  requestBody,
  run,
  systemOneRequest,
  ttlSeconds,
  useCache,
  withEndpoint,
} from './decision-kit-test-helpers.ts'
import type { MockTransport } from './decision-kit-test-helpers.ts'
import { createDecisionClient, predicateKey } from './decision-kit.ts'
import type { PredicateRequest } from './decision-kit.ts'

describe('predicate decisions: OpenAI and POSIX cache', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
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
    expect({
      body: decodeRequestBody(init?.body),
      headers: Object.fromEntries(new globalThis.Headers(init?.headers)),
      href: hrefOf(url),
      method: init?.method,
      redirect: init?.redirect,
    }).toStrictEqual({
      body: {
        input: request.input,
        model: request.connection.model,
        questions: [{ instructions: request.predicate.instructions, name: request.predicate.name, type: 'predicate' }],
      },
      headers: {
        'cf-aig-authorization': 'Bearer mock-token',
        'cf-aig-cache-key': `decision-v1-${key}`,
        'cf-aig-cache-ttl': `${ttlSeconds}`,
        'cf-aig-skip-cache': 'false',
        'content-type': 'application/json',
      },
      href: request.connection.endpoint,
      method: 'POST',
      redirect: 'error',
    })
    const entries = await run(fileSystem.readDirectory(cacheDir))
    const cacheText = await run(fileSystem.readFileString(paths.join(cacheDir, filename)))
    expect({ entries, record: JSON.parse(cacheText) as unknown }).toStrictEqual({
      entries: [filename],
      record: { createdAt: 1_700_000_000, expiresAt: 1_700_000_060, key, probability: 0.75, version: 1 },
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
})

describe('predicate decisions: Jev Workers AI', () => {
  test('jev sends the universal Workers AI request', async ({ onTestFinished }) => {
    const cacheDir = await useCache(onTestFinished)
    const candidate = {
      ...jevRequest,
      connection: { ...jevRequest.connection, gatewayId: 'custom/team.name', model: 'typesafe/custom-jev' },
    }
    const transport = vi
      .fn<MockTransport>()
      .mockResolvedValueOnce(
        Response.json({ ...jevResponse, result: { ...jevCompleted, result: { answers: { urgent: jevAnswer } } } }),
      )
    const client = remoteClient(cacheDir, transport)
    const jevKey = await run(predicateKey(candidate))
    await expect(run(client.resolve(candidate))).resolves.toBe(0.25)
    await expect(run(client.resolve(candidate))).resolves.toBe(0.25)
    expect(transport).toHaveBeenCalledOnce()
    const [[wire, url] = []] = transport.mock.calls
    expect({
      body: requestBody(wire),
      headers: providerHeaders(wire),
      href: url?.href,
      method: wire?.method,
    }).toStrictEqual({
      body: {
        input: {
          questions: { urgent: { instructions: request.predicate.instructions, type: 'noul' } },
          state: request.input,
        },
        model: candidate.connection.model,
      },
      headers: {
        authorization: 'Bearer mock-token',
        'cf-aig-cache-key': `decision-v1-${jevKey}`,
        'cf-aig-cache-ttl': `${ttlSeconds}`,
        'cf-aig-gateway-id': candidate.connection.gatewayId,
        'cf-aig-skip-cache': 'false',
        'content-type': 'application/json',
      },
      href: jevRequest.connection.endpoint,
      method: 'POST',
    })
  })

  test('jev never reuses another provider or Gateway cache entry', async ({ onTestFinished }) => {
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
    expect([key, ...otherKeys]).not.toContain(jevKey)
    await run(client.resolve(candidate))
    assertFailure(await run(lookup(client, request)), 'cache-miss')
    assertFailure(await run(lookup(client, alternateGateway)), 'cache-miss')
    await expect(run(client.resolve(request))).resolves.toBe(0.75)
    const entries = await run(fileSystem.readDirectory(cacheDir))
    expect(entries.toSorted()).toStrictEqual([`${jevKey}.json`, filename].toSorted())
  })
})

describe('predicate decisions: remote cache and System One', () => {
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
    expect({ headers: providerHeaders(wire), href: url?.href }).toStrictEqual({
      headers: {
        authorization: 'Bearer mock-token',
        'cf-aig-cache-key': `decision-v1-${requestKey}`,
        'cf-aig-cache-ttl': `${ttlSeconds}`,
        'cf-aig-skip-cache': 'false',
        'content-type': 'application/json',
      },
      href: candidate.connection.endpoint,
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
})

describe('predicate decisions: System One and gateway auth', () => {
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
})
