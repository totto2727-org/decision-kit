import { describe, expect, test, vi } from '@effect/vitest'
import { Effect, Result } from 'effect'
import { HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'

import {
  answer,
  answerBody,
  assertFailure,
  connection,
  filename,
  fileSystem,
  jevAnswer,
  jevCompleted,
  jevRequest,
  jevResponse,
  lookup,
  paths,
  predicate,
  providerHeaders,
  remoteClient,
  request,
  requestBody,
  resolution,
  run,
  systemOneRequest,
  ttlSeconds,
  useCache,
  withEndpoint,
} from './decision-kit-test-helpers.ts'
import type { MockTransport } from './decision-kit-test-helpers.ts'
import { createDecisionClient } from './decision-kit.ts'
import type { DecisionErrorCode, PredicateRequest } from './decision-kit.ts'

describe('predicate decisions: endpoint routing', () => {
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
    expect({
      body: requestBody(wire),
      headers: providerHeaders(wire),
      href: url?.href,
      method: wire?.method,
    }).toStrictEqual({
      body: {
        input: request.input,
        model: request.connection.model,
        questions: [{ instructions: request.predicate.instructions, name: request.predicate.name, type: 'predicate' }],
      },
      headers: {
        authorization: 'Bearer mock-token',
        'content-type': 'application/json',
      },
      href: 'https://decisions.example.test:8443/custom%20predicates/v2/?region=test',
      method: 'POST',
    })
  })
})

describe('predicate decisions: pins and gateway tokens', () => {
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
})

describe('predicate decisions: response and cache errors', () => {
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
})

describe('predicate decisions: malformed and HTTP responses', () => {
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
      // oxlint-disable-next-line rules/no-empty-object -- Wire fixture tests Jev's malformed empty answers map payload.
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
