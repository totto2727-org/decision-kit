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
moon run lint.mbtx
```

The script calls `app.run()` directly.
With no file arguments, the engine checks `sample_test.mbt`.
A lint error or a missing cache entry causes the command to fail.
