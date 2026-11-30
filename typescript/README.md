# Decision Kit for TypeScript

Use Decision Kit to read or request a probability from OpenAI Decisions or Jev in a Node.js application.

## Usage

Replace `cacheDir` with the path to a private cache directory.
This example reads the local cache without a token or a network connection.

```ts
import { createDecisionClient, type Connection, type Predicate, type PredicateRequest } from '@totto2727/decision-kit'
import { Config, Effect } from 'effect'

const connection = {
  endpoint: 'https://api.openai.com/v1/decisions',
  scope: 'team-a',
  model: 'gpt-6-luna',
} satisfies Connection
const predicate = {
  name: 'accurate',
  instructions: 'Does the test title describe its assertion?',
} satisfies Predicate
const request = {
  connection,
  predicate,
  input: 'Title: returns zero. Assertion: result == 0.',
} satisfies PredicateRequest

const cacheDir = '/path/to/private/cache'
const client = createDecisionClient({ cacheDir, ttlSeconds: 3600 })
const result = await Effect.runPromise(
  Effect.match(client.lookup(request), {
    onSuccess: (probability) => probability,
    onFailure: (error) => error.code,
  }),
)
```

`result` is the cached probability on success.
If the entry is missing, expired, or dated in the future, `result` is `'cache-miss'`.
Reuse the same `connection` and `predicate` for other inputs, for example with `{ ...request, input: nextInput }`.

## Key features

- Run cache and remote operations as Effect values with typed errors.
- Use direct provider URLs, Cloudflare AI Gateway, or a trusted HTTPS proxy.
- Share local cache entries with the MoonBit library.

## Prerequisites

- **Node.js**: Version 24 or later in an ESM project.
- **Effect**: Version 4.
- **Vite+**: The setup command uses `vp`.

## Setup

Install the library and Effect with Vite+:

```bash
vp add @totto2727/decision-kit effect@^4
```

## API

| API                             | Result                                                                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createDecisionClient(options)` | A client with `lookup(request)` and `resolve(request)` operations.                                                                                    |
| `client.lookup(request)`        | A cache-only `Effect.Effect<number, DecisionError>`.                                                                                                  |
| `client.resolve(request)`       | An `Effect.Effect<number, DecisionError>` that reads the cache first.                                                                                 |
| `loadDecisionSnapshot(options)` | An Effect that loads local cache records into memory without a network request.                                                                       |
| `snapshot.lookup(request)`      | An `Effect.Effect<number, DecisionError>` that can run synchronously without reading from disk.                                                       |
| `predicateKey(request)`         | An `Effect.Effect<string, DecisionError>` that computes the [local cache key](https://github.com/totto2727-org/decision-kit/blob/main/docs/cache.md). |

A `PredicateRequest` contains a `Connection`, a `Predicate`, and an input string.
The connection selects the endpoint and model and sets the cache namespace with `scope`.
The predicate supplies the question name and instructions.
Credentials and endpoint pins are client options, not request fields.

Creating an Effect does not read or write the cache or contact a provider.
Invalid records and filesystem errors fail with codes other than `'cache-miss'`.

### Remote resolution

`resolve` is cache-only unless you set `mode: 'remote'`.
On a cache miss, a remote client sends the full input to the selected URL.
Provide a token for that URL in `OPENAI_API_KEY` before you run this example.
Use `cacheDir` and `request` from [Usage](#usage).

```ts
const resolve = Effect.gen(function* () {
  const token = yield* Config.String('OPENAI_API_KEY')
  const remote = createDecisionClient({ cacheDir, ttlSeconds: 3600, mode: 'remote', token })
  return yield* remote.resolve(request)
})
const probability = await Effect.runPromise(resolve)
```

For Jev, set `provider: 'jev'` in the connection.
Set `gatewayId` for Workers AI and omit it for System One.
Set `model` to a name that your endpoint accepts, such as `'typesafe/jev'` for Workers AI or `'jev-latest'` for System One.
The default Effect HTTP client does not follow redirects.
If you set the optional `httpClient` to a custom `HttpClient.HttpClient` from `effect/http`, use a trusted implementation that does not follow redirects.
See [remote requests](https://github.com/totto2727-org/decision-kit/blob/main/docs/remote.md) for URLs, credentials, and `remoteCache`.

### Synchronous Oxlint hosts

Before loading the example's plugin, set `DECISION_KIT_CACHE_DIR` to a private cache directory.
The plugin runs `loadDecisionSnapshot` at startup.
Each rule visitor runs the Effect returned by `snapshot.lookup(request)` with `Effect.runSync` at the Oxlint callback boundary.
Visitor lookups check freshness but do not read from disk or contact a provider.
Write the decisions you need before starting Oxlint. The snapshot does not see records written during the run.
Use the same request fields and input text to write and read an entry.
Report a cache miss separately from a low probability.
See the [Oxlint plugin](https://github.com/totto2727-org/decision-kit/blob/main/typescript/examples/oxlint/plugin.ts) for an example.

## Development

For development commands, see [AGENTS.md](https://github.com/totto2727-org/decision-kit/blob/main/AGENTS.md).

## License

[MIT](https://github.com/totto2727-org/decision-kit/blob/main/LICENSE)
