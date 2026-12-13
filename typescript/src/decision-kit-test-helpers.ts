import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { expect } from '@effect/vitest'
import { Effect, Exit, FileSystem, Match, Option, Path, Predicate, Scope } from 'effect'
import type { Result } from 'effect'
import { Headers, HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'
import type { HttpClientRequest } from 'effect/http'

import { createDecisionClient } from './decision-kit.ts'
import type {
  Connection,
  DecisionClient,
  DecisionError,
  DecisionErrorCode,
  PredicateRequest,
  RemoteCache,
} from './decision-kit.ts'

export const connection = {
  endpoint: 'https://gateway.ai.cloudflare.com/v1/mock/gateway/openai/decisions',
  model: 'gpt-6-luna',
  scope: 'tenant:東京',
} satisfies Connection
export const predicate = { instructions: 'Is this urgent?', name: 'urgent' } satisfies PredicateRequest['predicate']
export const request = { connection, input: '東京: broken 🚨', predicate } satisfies PredicateRequest
export const jevRequest = {
  ...request,
  connection: {
    ...connection,
    endpoint: 'https://api.cloudflare.com/client/v4/accounts/mock/ai/run',
    gatewayId: 'test-gateway',
    model: 'typesafe/jev',
    provider: 'jev',
  },
} satisfies PredicateRequest
export const systemOneRequest = {
  ...request,
  connection: {
    ...connection,
    endpoint: 'https://api.typesafe.ai/v1/systemone',
    model: 'jev-latest',
    provider: 'jev',
  },
} satisfies PredicateRequest
export const proxyEndpoint = 'https://decisions.example.test:8443/custom%20predicates/V2/predicate'
export const key = '608522ea367b87110bafd75a590d712569324332f7f71351011f05de709f3c9e'
export const filename = `${key}.json`
export const ttlSeconds = 60
const defaultCacheWindowSeconds = 500
const cacheVersion = 1
const openAIProbability = 0.75
const jevNoul = 0.25

export const answer = { name: request.predicate.name, probability: openAIProbability, type: 'predicate' }
export const answerBody = { answers: [answer], model: request.connection.model }
export const jevAnswer = { noul: jevNoul, type: 'noul' }
export const jevCompleted = { result: { answers: { urgent: jevAnswer }, model: 'jev-1.13.0' }, state: 'Completed' }
export const jevResponse = { result: jevCompleted, success: true }

export const resolution = (
  client: DecisionClient,
  input: PredicateRequest,
): Effect.Effect<Result.Result<number, DecisionError>> => Effect.result(client.resolve(input))

export const assertFailure = (result: Result.Result<number, DecisionError>, code: DecisionErrorCode): void => {
  expect(result).toMatchObject({ failure: { code } })
}

export const run = async <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Execute effects at the Vitest boundary.
  Effect.runPromise(effect)

const services = Effect.all({ fileSystem: FileSystem.FileSystem, paths: Path.Path })
// oxlint-disable-next-line rules/no-effect-provide -- Test helper wires Node filesystem and path services once for temporary cache fixtures.
export const { fileSystem, paths } = await run(services.pipe(Effect.provide([NodeFileSystem.layer, NodePath.layer])))

export const useCache = async (onTestFinished: (cleanup: () => Promise<void>) => void): Promise<string> =>
  run(
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      onTestFinished(async () => run(Scope.close(scope, Exit.void)))
      // oxlint-disable-next-line rules/no-effect-provide -- Test helper attaches the temporary directory lifetime to the Vitest cleanup scope.
      return yield* fileSystem.makeTempDirectoryScoped({ prefix: 'decision-kit-test-' }).pipe(Scope.provide(scope))
    }),
  )

export const lookup = (
  client: Pick<DecisionClient, 'lookup'>,
  input: PredicateRequest,
): Effect.Effect<Result.Result<number, DecisionError>> => Effect.result(client.lookup(input))

export type MockTransport = (request: HttpClientRequest.HttpClientRequest, url: URL) => Promise<Response>

export const remoteClient = (
  cacheDir: string,
  transport: MockTransport,
  options?: Readonly<{ endpoint?: string; gatewayToken?: string; remoteCache?: RemoteCache }>,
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

export const decodeRequestBody = (body: unknown): unknown =>
  Predicate.isUint8Array(body) ? JSON.parse(new TextDecoder().decode(body)) : undefined

export const requestBody = (wire?: HttpClientRequest.HttpClientRequest): unknown =>
  Match.value(wire?.body).pipe(
    Match.tag('Uint8Array', ({ body }) => decodeRequestBody(body)),
    Match.option,
    Option.getOrUndefined,
  )

export const providerHeaders = (wire?: HttpClientRequest.HttpClientRequest): Readonly<Record<string, string>> => ({
  ...Headers.remove(wire?.headers ?? Headers.empty, 'content-length'),
})

export const withEndpoint = (candidate: PredicateRequest, endpoint: string): PredicateRequest => ({
  ...candidate,
  connection: { ...candidate.connection, endpoint },
})

export const withConnectionField = (field: string, value: string): PredicateRequest => ({
  ...request,
  connection: { ...connection, [field]: value },
})

export const withPredicateField = (field: string, value: string): PredicateRequest => ({
  ...request,
  predicate: { ...predicate, [field]: value },
})

export const cacheRecord = (now: number, probability = 0): object => ({
  createdAt: now,
  expiresAt: now + defaultCacheWindowSeconds,
  key,
  probability,
  version: cacheVersion,
})

export const hrefOf = (url: unknown): string => (url instanceof URL ? url.href : '')

export const writeFixture = (
  path: string,
  body: string | Uint8Array,
): ReturnType<FileSystem.FileSystem['writeFileString']> =>
  Predicate.isString(body) ? fileSystem.writeFileString(path, body) : fileSystem.writeFile(path, body)
