import { Effect, Predicate, Result, Schema, String } from 'effect'
import { FetchHttpClient, Headers, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'

import { DecisionError, decisionError, Probability } from './decision-contract.ts'
import type { Connection, Decision, PredicateRequest, RemoteOptions } from './decision-contract.ts'
import { remoteDestination } from './decision-route.ts'
import type { CacheSlot } from './predicate-cache.ts'

const OpenAIAnswer = Schema.Struct({ name: Schema.String, probability: Probability, type: Schema.Literal('predicate') })
const OpenAIResponse = Schema.Struct({
  answers: Schema.Tuple([OpenAIAnswer]),
  error: Schema.optionalKey(Schema.Null),
  model: Schema.String,
})
const Noul = Schema.Struct({ noul: Probability, type: Schema.Literal('noul') })
const NoulAnswers = Schema.Record(Schema.String, Noul)
const SystemOneJevResponse = Schema.Struct({
  answers: NoulAnswers,
  error: Schema.optionalKey(Schema.Null),
})
const WorkersJevResponse = Schema.Struct({
  result: Schema.Struct({
    result: Schema.Struct({ answers: NoulAnswers }),
    state: Schema.Literal('Completed'),
  }),
  success: Schema.Literal(true),
})
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Gateway JSON has not crossed its schema boundary yet.
const decodeOpenAI = Schema.decodeUnknownEffect(OpenAIResponse)
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Gateway JSON has not crossed its schema boundary yet.
const decodeWorkersJev = Schema.decodeUnknownEffect(WorkersJevResponse)
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- System One JSON has not crossed its schema boundary yet.
const decodeSystemOneJev = Schema.decodeUnknownEffect(SystemOneJevResponse)

const invalidResponse = (): DecisionError =>
  decisionError('invalid-response', 'The remote response does not match the requested predicate.')

const networkError = (): DecisionError => decisionError('network', 'The predicate request did not complete.')

const normalizeNoul = (name: string, answers: typeof NoulAnswers.Type): Decision => {
  const [first, second] = Object.entries(answers)
  if (Predicate.isNullish(first) || Predicate.isNotNullish(second) || first[0] !== name) {
    return Effect.fail(invalidResponse())
  }
  return Effect.succeed(first[1].noul)
}

const normalizeJev = (connection: Extract<Connection, { provider: 'jev' }>, name: string, payload: unknown): Decision =>
  Effect.gen(function* () {
    if (Predicate.isNotNullish(connection.gatewayId)) {
      const response = yield* decodeWorkersJev(payload).pipe(Effect.mapError(invalidResponse))
      return yield* normalizeNoul(name, response.result.result.answers)
    }
    const { answers } = yield* decodeSystemOneJev(payload).pipe(Effect.mapError(invalidResponse))
    return yield* normalizeNoul(name, answers)
  })

const normalizeOpenAI = (request: PredicateRequest, payload: unknown): Decision =>
  Effect.gen(function* () {
    const response = yield* decodeOpenAI(payload).pipe(Effect.mapError(invalidResponse))
    const [answer] = response.answers
    if (response.model !== request.connection.model || answer.name !== request.predicate.name) {
      return yield* Effect.fail(invalidResponse())
    }
    return answer.probability
  })

const requestBody = ({ connection, input, predicate }: PredicateRequest): string => {
  const { model } = connection
  const { instructions, name } = predicate
  if (connection.provider === 'jev') {
    const questions = { [name]: { instructions, type: 'noul' } }
    return Predicate.isNullish(connection.gatewayId)
      ? JSON.stringify({ model, questions, state: input })
      : JSON.stringify({ input: { questions, state: input }, model })
  }
  return JSON.stringify({ input, model, questions: [{ instructions, name, type: 'predicate' }] })
}

const prepareRequest = (
  request: PredicateRequest,
  options: RemoteOptions,
  slot: CacheSlot,
): Effect.Effect<HttpClientRequest.HttpClientRequest, DecisionError> => {
  const destination = remoteDestination(request.connection, options, slot)
  if (Result.isFailure(destination)) {
    return Effect.fail(destination.failure)
  }
  const { headers, url } = destination.success
  const body = requestBody(request)
  const wire = HttpClientRequest.post(url.href, { headers })
  return Effect.succeed(HttpClientRequest.bodyText(wire, body, 'application/json'))
}

const httpError = (status: number): DecisionError =>
  new DecisionError({
    cause: undefined,
    code: 'http',
    message: 'The remote endpoint did not return a successful predicate response.',
    status,
  })

const readResponse = (
  request: PredicateRequest,
  response: HttpClientResponse.HttpClientResponse,
  sentUrl: string,
): Decision => {
  const { connection, predicate } = request
  if (String.isNonEmpty(response.url) && response.url !== sentUrl) {
    return Effect.fail(httpError(response.status))
  }
  return HttpClientResponse.filterStatusOk(response).pipe(
    Effect.mapError(() => httpError(response.status)),
    Effect.flatMap((message) =>
      message.json.pipe(
        Effect.mapError(() => decisionError('invalid-response', 'The remote predicate response is not valid JSON.')),
      ),
    ),
    Effect.flatMap((payload) =>
      connection.provider === 'jev'
        ? normalizeJev(connection, predicate.name, payload)
        : normalizeOpenAI(request, payload),
    ),
  )
}

export const fetchDecision = (request: PredicateRequest, options: RemoteOptions, slot: CacheSlot): Decision => {
  const run = Effect.gen(function* () {
    const wire = yield* prepareRequest(request, options, slot)
    const client = HttpClient.withScope(yield* HttpClient.HttpClient)
    const response = yield* client.execute(wire).pipe(Effect.mapError(networkError))
    return yield* readResponse(request, response, wire.url)
  }).pipe(
    Effect.scoped,
    // oxlint-disable-next-line rules/no-effect-provide -- HTTP boundary enforces redirect rejection without leaking transport configuration to callers.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'error' }),
    // oxlint-disable-next-line rules/no-effect-provide -- HTTP boundary disables tracer header propagation for external decision requests.
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    // oxlint-disable-next-line rules/no-effect-provide -- HTTP boundary redacts Cloudflare AI Gateway credentials from request diagnostics.
    Effect.updateService(Headers.CurrentRedactedNames, (names) => [...names, 'cf-aig-authorization']),
    Effect.timeoutOrElse({ duration: '90 seconds', orElse: () => Effect.fail(networkError()) }),
  )
  return Predicate.isNullish(options.httpClient)
    ? // oxlint-disable-next-line rules/no-effect-provide -- Public client supplies the default FetchHttpClient layer at the request boundary.
      run.pipe(Effect.provide(FetchHttpClient.layer))
    : // oxlint-disable-next-line rules/no-effect-provide -- Public client supplies the caller-provided HttpClient at the request boundary.
      run.pipe(Effect.provideService(HttpClient.HttpClient, options.httpClient))
}
