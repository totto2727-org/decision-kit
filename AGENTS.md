# Decision Kit development

## Repository structure

- `typescript/` is the public npm package `@totto2727/decision-kit`. The workspace root stays private.
- `moonbit/` is the MoonBit module `totto2727/decision-kit` and a private Vite+ workspace package. It supports Wasm and native.
- Each binding keeps its library code in its `src/` directory.
- `moonbit/fixtures/` contains shared protocol test vectors.
- `typescript/examples/oxlint/` and `moonbit/examples/mbtlint/` show cache-only lint integrations.
- `vite.config.ts` defines the tasks for both libraries.
- `.github/workflows/ci.yml` validates the libraries independently and `.github/workflows/publish.yml` starts both release jobs on pushes to `main`.

## TypeScript development

Bootstrap Node.js 24 or later, Vite+, and the pnpm version from `packageManager`.
Run these commands at the repository root:

```sh
vp install --frozen-lockfile
vp run ci
```

The root Nix shell supplies nixfmt and enables local Git hooks through `vp config`.
It supplies `moonbit-bin.latest` from the overlay in `flake.lock` on Apple Silicon macOS and x86-64 Linux.
Use `nix develop .#ci` for the hook-free shell.
The root `ci`, `check`, `test`, `build`, and `fix` tasks run both bindings.
To bypass the task cache, put the option before the task name: `vp run --no-cache ci`.
Use `typescript:ci` or `moonbit:ci` to run one binding.
Use `vp run package` to pack only the npm artifact.

Keep pnpm as the only package manager and retain the 24-hour minimum release age in strict mode.
When upgrading Vite+, update the catalog entry and both overrides to match `vp toolchain`.
Use the shared `@totto2727/oxlint` library preset, including type-aware checks.
Write TypeScript tests for the Vite+ test runner and MoonBit tests for Moon. Do not add a separate test runner or standalone JavaScript test scripts.
The Oxlint sample is a TypeScript fixture for the plugin test.
Keep Effect external to the ESM bundle.
Return Effects from library code and compose them without calling an Effect runtime.
Run Effects only at application, host callback, or test entry points.
The SDK package exports the generated JavaScript and TypeScript declarations from `typescript/dist/`.
The TypeScript check resolves the public entry point from source and does not require a build.
The real Oxlint test loads the built npm entry point when it launches Oxlint.
`vp run package` creates a local archive in `tmp/` without publishing it.

## MoonBit development

Enter `nix develop .#ci` at the repository root, then run the tasks you need:

```sh
vp run moonbit:fix
vp run moonbit:check
vp run moonbit:build
vp run moonbit:test
```

Keep `moonbit/README.mbt.md` as the source for Mooncakes.
Keep `moonbit/README.md` as a relative link to `README.mbt.md`.
From the repository root, run `nix develop .#ci -c moon fmt --check moonbit/README.mbt.md` to verify the README format.
The root `moon.work` selects `moonbit/`, so the template's `setup-moonbit` and `check-moonbit` actions run from the repository root with `dev-shell: ci`.
The shared check runs `lint.mbtx` from the repository root.
Run module packaging and publication commands in `moonbit/`.
Use `moon info` to inspect generated interfaces. Do not commit `pkg.generated.mbti`.
Keep the shared fixtures and both bindings consistent when changing the request or cache contract.

Run the [recommended mbtlint preset](lint.mbtx) from the repository root with the script dependencies available from Mooncakes or a local Moon registry:

```sh
nix develop .#ci -c moon run lint.mbtx
```

The script discovers the files that `moon check` selects and does not send source to an AI provider.
Call `app.run()` directly in lint scripts and examples.
Do not catch errors from `app.run()` or set an exit code in the script.
For an unreleased mbtlint build, set `MOON_HOME` to the Moon home that contains its isolated registry.
All recommended rules stay enabled.
For a one-line exception, put `// mbtlint-ignore-next-line <rule-id> -- <reason>` immediately before the affected line.

## CI and registry policy

The TypeScript setup follows `template-vite-plus-lib`.
The MoonBit job uses the shared actions from `template-moonbit-simple`.
Keep both validation jobs on pull requests and pushes to `main`.
Keep both library publication jobs enabled on pushes to `main`. Do not publish from pull requests.
Configure the npm Trusted Publisher for `totto2727-org/decision-kit` and the exact workflow filename `publish.yml`.
The npm job stages only `@totto2727/decision-kit` with OIDC provenance. An npm maintainer approves the staged version for public release using 2FA.
The Mooncakes job uses `MOONCAKES_TOKEN` and publishes the module at `moonbit/` with the shared MoonBit shell.
Bump the corresponding package version for each release. If npm requires a first authenticated release to register the trusted publisher, the package owner must bootstrap it.
