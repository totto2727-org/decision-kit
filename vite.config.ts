import { generateIgnorePatterns } from '@totto2727/gitignore-patterns'
import libraryPreset from '@totto2727/oxlint/preset/library'
import { defineConfig } from 'vite-plus'

const ignorePatterns = await generateIgnorePatterns(new URL('.', import.meta.url))

// oxlint-disable-next-line import/no-default-export -- Vite+ reads the default configuration export.
export default defineConfig({
  fmt: {
    arrowParens: 'always',
    experimentalSortImports: {
      ignoreCase: true,
      newlinesBetween: true,
      order: 'asc',
    },
    experimentalSortPackageJson: true,
    ignorePatterns,
    jsxSingleQuote: true,
    printWidth: 120,
    proseWrap: 'preserve',
    semi: false,
    singleQuote: true,
  },
  lint: {
    ...libraryPreset,
    env: { node: true },
    ignorePatterns,
    options: { ...libraryPreset.options, typeCheck: true },
  },
  pack: {
    clean: true,
    deps: { neverBundle: [/^effect(?:\/|$)/u, /^@effect\/platform-node(?:\/|$)/u] },
    dts: true,
    entry: ['typescript/src/decision-kit.ts'],
    fixedExtension: false,
    format: ['esm'],
    outDir: 'typescript/dist',
    platform: 'node',
  },
  resolve: { tsconfigPaths: true },
  run: {
    tasks: {
      build: { command: '', dependsOn: ['typescript:build', 'moonbit:build'] },
      check: { command: '', dependsOn: ['typescript:check', 'moonbit:check'] },
      ci: { command: '', dependsOn: ['typescript:ci', 'moonbit:ci'] },
      fix: { command: '', dependsOn: ['typescript:fix', 'moonbit:fix'] },
      'moonbit:build': 'moon build --target wasm,native',
      'moonbit:check': { command: 'moon fmt --check && moon check --target wasm,native --deny-warn' },
      'moonbit:ci': { command: '', dependsOn: ['moonbit:build', 'moonbit:check', 'moonbit:test'] },
      'moonbit:fix': 'moon fmt',
      'moonbit:test': 'moon test --target wasm,native',
      package: {
        cache: { output: ['tmp/totto2727-decision-kit-*.tgz'] },
        command: 'pnpm pack --pack-destination ../tmp',
        cwd: 'typescript',
        dependsOn: ['typescript:build'],
      },
      test: { command: '', dependsOn: ['typescript:test', 'moonbit:test'] },
      'typescript:build': {
        cache: {
          input: [{ auto: true }, '!typescript/dist/**'],
          output: ['typescript/dist/**'],
        },
        command: 'vp pack',
      },
      'typescript:check': {
        command: 'vp check',
        dependsOn: ['typescript:build'],
      },
      'typescript:ci': { command: '', dependsOn: ['typescript:check', 'typescript:test', 'package'] },
      'typescript:fix': {
        command: 'vp check --fix',
      },
      'typescript:test': {
        command: 'vp test run',
        dependsOn: ['typescript:build'],
      },
    },
  },
  test: { include: ['typescript/**/*.test.ts'] },
})
