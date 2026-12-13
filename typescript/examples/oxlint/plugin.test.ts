import { NodeServices } from '@effect/platform-node'
import { describe, expect, test } from '@effect/vitest'
import { createDecisionClient } from '@totto2727/decision-kit'
import type { DecisionError, PredicateRequest } from '@totto2727/decision-kit'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

import { requestForTestTitle } from './request.ts'

const prime = (
  cacheDir: string,
  request: PredicateRequest,
  probability: number,
): Effect.Effect<number, DecisionError> => {
  const client = createDecisionClient({
    cacheDir,
    httpClient: HttpClient.make((wire) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          wire,
          Response.json({
            answers: [{ name: request.predicate.name, probability, type: 'predicate' }],
            model: request.connection.model,
          }),
        ),
      ),
    ),
    mode: 'remote',
    token: 'mock-token',
    ttlSeconds: 3600,
  })
  return client.resolve(request)
}

const testCallback = "() => {\n  assert.equal('viewer', 'viewer')\n}"
const primeCache = (cacheDir: string): Effect.Effect<void, DecisionError> =>
  Effect.all(
    [
      prime(cacheDir, requestForTestTitle('returns the administrator role', testCallback), 0.01),
      prime(cacheDir, requestForTestTitle('returns the viewer role', testCallback), 0.99),
    ],
    { discard: true },
  )

const collectText = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<string, E> =>
  Stream.runFold(
    Stream.decodeText(stream),
    () => '',
    (text, chunk) => text + chunk,
  )

const lintExample = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const cacheDir = yield* fs.makeTempDirectoryScoped({ prefix: 'decision-kit-oxlint-' })
  yield* primeCache(cacheDir)
  const cli = yield* paths.fromFileUrl(new URL('bin/oxlint', import.meta.resolve('oxlint/package.json')))
  const cwd = yield* paths.fromFileUrl(new URL('.', import.meta.url))
  const command = ChildProcess.make('node', [cli, '-c', 'oxlint.json', '--format=json', 'sample.ts'], {
    cwd,
    env: { DECISION_KIT_CACHE_DIR: cacheDir },
    extendEnv: true,
  })
  const child = yield* ChildProcessSpawner.ChildProcessSpawner.use((spawner) => spawner.spawn(command))
  return yield* Effect.all(
    { status: child.exitCode, stderr: collectText(child.stderr), stdout: collectText(child.stdout) },
    { concurrency: 'unbounded' },
  )
}).pipe(
  Effect.scoped,
  Effect.timeout('10 seconds'),
  // oxlint-disable-next-line rules/no-effect-provide -- Integration test harness provides NodeServices to run the Oxlint CLI process.
  Effect.provide(NodeServices.layer),
)

describe('real Oxlint visitor', () => {
  test('distinguishes a low-probability decision from missing evidence', async () => {
    expect.hasAssertions()
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Run the scoped CLI test at the Vitest boundary.
    const output = await Effect.runPromise(lintExample)
    expect(output).toMatchObject({ status: 0, stderr: '' })
    const diagnostics: unknown = JSON.parse(output.stdout)
    expect(diagnostics).toMatchObject({
      diagnostics: [
        {
          labels: [{ span: { line: 3 } }],
          message: 'The cached decision suggests this test title does not describe its assertion.',
        },
        { labels: [{ span: { line: 11 } }], message: 'No usable cached test-title decision (cache-miss).' },
      ],
    })
  })
})
