# Decision Kit for MoonBit

Use Decision Kit to read or request a probability from OpenAI Decisions or Jev in a MoonBit package.

## Usage

Call this code in an async function.
Set `cache_dir` to a private directory using `@path.Path`.

```moonbit nocheck
///|
let connection = @decision_kit.Connection::openai(
  endpoint="https://api.openai.com/v1/decisions",
  scope="team-a",
  model="gpt-6-luna",
)

///|
let predicate : @decision_kit.Predicate = {
  name: "accurate",
  instructions: "Does the test title describe its assertion?",
}

///|
let input = "Test title: returns zero. Assertion: result == 0."

///|
let request = @decision_kit.PredicateRequest::new(connection~, predicate~, input~)

///|
let cache_dir = @path.Path("tmp/decision-cache")

///|
let probability = @decision_kit.read_cached(request~, cache_dir~, ttl=3600)
```

`probability` is a number from `0` to `1`.
For a missing, expired, or future-dated entry, `read_cached` raises `CacheMiss`.
`read_cached` does not contact a provider.
Reuse `connection` and `predicate` when you evaluate another input.
To change the provider or the predicate, replace only that part of the request.

## Key features

- Read results from the same local cache as the TypeScript library.
- Choose OpenAI Decisions, Jev System One, or Jev through Cloudflare Workers AI.
- Control remote access separately from cache access.

## Prerequisites

- **MoonBit**: Use Wasm or native. The examples use Moon `0.1.20261119`.

## Setup

Add the module from Mooncakes:

```bash
moon add totto2727/decision-kit
```

Add these imports to `moon.pkg`:

```moonbit nocheck
///|
import {
  "moonbitlang/core/path",
  "totto2727/decision-kit" @decision_kit,
}
```

## API

| API                                                      | Result                                                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `Connection::openai(...)`                                | Settings for OpenAI Decisions.                                                                |
| `Connection::jev(...)`                                   | Settings for Jev.                                                                             |
| `Predicate`                                              | The name and instructions for one judgment.                                                   |
| `PredicateRequest::new(connection~, predicate~, input~)` | The three parts of one request.                                                               |
| `request.key()`                                          | The [local cache key](https://github.com/totto2727-org/decision-kit/blob/main/docs/cache.md). |
| `request.body()`                                         | The request body in the selected provider's format.                                           |
| `read_cached(request~, cache_dir~, ttl~)`                | A probability from the local cache.                                                           |
| `resolve(request~, cache_dir~, ttl~, remote?)`           | A probability from the cache or the configured remote client.                                 |

`read_cached` raises `InvalidCache` for a malformed record and `CacheReadFailed` for other filesystem read failures.
`ttl` is an `Int32` number of seconds that limits the age of a cache hit.
A nonpositive `ttl` cannot yield a cache hit.
Set `now=` to an integer Unix timestamp to use a fixed clock in a test.

### Remote resolution

`resolve` does not contact a provider without `remote`.
On `CacheMiss`, a remote client sends the full input to the selected URL.
Use `request` and `cache_dir` from [Usage](#usage).
Set `token` to a secret for that URL.

```moonbit nocheck
///|
let remote = @decision_kit.Remote::new(token~)

///|
let probability = @decision_kit.resolve(request~, cache_dir~, ttl=3600, remote~)
```

For Jev System One, use `Connection::jev` without `gateway_id`.
The model defaults to `jev-latest`.
For Jev through Workers AI, supply `gateway_id`.
The model defaults to `typesafe/jev`.
See [remote requests](https://github.com/totto2727-org/decision-kit/blob/main/docs/remote.md) for URLs, credentials, and `remote_cache`.

## Development

For development commands, see [AGENTS.md](https://github.com/totto2727-org/decision-kit/blob/main/AGENTS.md).

## License

[MIT](LICENSE)
