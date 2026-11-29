# Local cache format

Use this reference to share Decision Kit cache entries between TypeScript and MoonBit.
Both libraries use one file per request key.

## Scope

Use a nonsecret `scope` to separate requests that must not share results.
Change `scope` if the tenant, credential permissions, or model deployment changes.
Do not put credentials in `scope`.

## Cache key

Each row lists the fields in their exact order.
The first field identifies the request format.

| Format                 | Fields in order                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- |
| OpenAI Decisions       | `decision-kit/predicate/v1`, `scope`, `endpoint`, `model`, `name`, `instructions`, `input`                  |
| Jev through Workers AI | `decision-kit/predicate/jev/v1`, `scope`, `endpoint`, `gatewayId`, `model`, `name`, `instructions`, `input` |
| Jev System One         | `decision-kit/predicate/jev-systemone/v1`, `scope`, `endpoint`, `model`, `name`, `instructions`, `input`    |

1. Encode each field as UTF-8.
2. Put the byte count in decimal ASCII and a colon before each encoded field.
3. Join the fields without a separator.
4. Calculate the SHA-256 digest as lowercase hexadecimal text.

The [OpenAI](../moonbit/fixtures/predicate-v1.json), [Workers AI](../moonbit/fixtures/jev-predicate-v1.json), and [System One](../moonbit/fixtures/jev-systemone-v1.json) fixtures show the expected digests for requests with Unicode text.

## Cache record

The file name is `<digest>.json`.
The JSON fields are `version`, `key`, `createdAt`, `expiresAt`, and `probability`.
`version` is `1`.
`key` is the expected digest.
The timestamps use integer Unix seconds in the JavaScript safe integer range.
`probability` is a finite number from `0` to `1`.

The requested time to live is an integer from `60` to `2592000` seconds.
A record is valid only if its version and key match and `createdAt <= now < min(expiresAt, createdAt + requestedTTL)`.
A missing, expired, or future-dated record is a cache miss, not a probability of `0`.

## Access

Use a directory that only your application or trusted processes can change.
The key does not authenticate the process that wrote the record.
The libraries do not store input, questions, credentials, provider responses, or failures in the cache record.
