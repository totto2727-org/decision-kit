# Decision Kit

Decision Kit is a TypeScript and MoonBit library that returns the probability of a statement from OpenAI Decisions or Jev.
Use it to read a local result or to request a new result after a cache miss.

## Usage

- [TypeScript: read a cached probability with Effect](typescript/README.md#usage).
- [MoonBit: read a cached probability with MoonBit async](moonbit/README.mbt.md#usage).

A successful read returns a number from `0` to `1`.
A missing or invalid result returns an error, not a probability of `0`.

## Key features

- Read the same [local cache](docs/cache.md) from TypeScript and MoonBit.
- Choose a [direct provider URL, Cloudflare AI Gateway, or a trusted HTTPS proxy](docs/remote.md).
- Read cached results in [Oxlint](typescript/README.md#synchronous-oxlint-hosts) or [mbtlint](moonbit/examples/mbtlint/README.md) without sending source code to a provider.

## Prerequisites

- **TypeScript**: Node.js 24 or later and Effect 4 in an ESM project.
- **MoonBit**: A package that builds for Wasm or native. The examples use Moon `0.1.20261119`.

## Setup

Choose the setup for your language:

- [Install the TypeScript package from npm](typescript/README.md#setup).
- [Add the MoonBit module from Mooncakes](moonbit/README.mbt.md#setup).

## API

| Language   | Reference                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------- |
| TypeScript | [`createDecisionClient`, `loadDecisionSnapshot`, and `predicateKey`](typescript/README.md#api) |
| MoonBit    | [`PredicateRequest`, `read`, and `Remote`](moonbit/README.mbt.md#api)                          |

## Development

For project structure and development commands, see [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)

_This README was generated from the [share-artifact skill](https://raw.githubusercontent.com/totto2727-org/agent/refs/heads/main/plugins/totto2727-coding/skills/share-artifact/SKILL.md) and [README template](https://raw.githubusercontent.com/totto2727-org/agent/refs/heads/main/plugins/totto2727-coding/skills/share-artifact/readme/template.md)._
