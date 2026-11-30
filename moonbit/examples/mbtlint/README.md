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

An unavailable judgment exits with status `2`, a finding exits with `1`, and no findings exits with `0`.
