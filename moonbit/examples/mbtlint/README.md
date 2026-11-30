# Use a decision from a MoonBit lint rule

The [test title rule](lint.mbtx) reads one cached decision for the test in [`sample_test.mbt`](sample_test.mbt).
It reports a diagnostic at the title when the probability is below `0.1`.
That threshold illustrates wiring, not a calibrated policy.
The script never contacts a provider, and it never edits the source.
It does not attach a cache revision to its rule because its input includes external decisions with an expiration time.

Prepare an OpenAI Decisions [cache entry](../../../docs/cache.md) in the example's `tmp/cache/` directory with the request fields in `lint.mbtx`.
Use the complete contents of `sample_test.mbt` as the input, including the final newline.
With both modules available to Moon, run this command from `moonbit/examples/mbtlint`:

```sh
moon run --target native lint.mbtx
```

The engine prints diagnostics for `sample_test.mbt`.
The script exits with `1` for a lint error or `0` if linting passes.
An unavailable judgment or another execution error exits with `2`.
