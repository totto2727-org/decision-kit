import { defineConfig } from 'vite-plus'

const sources = ['**/*.mbt', '**/moon.pkg', 'moon.mod']
const input = [
  { auto: true } as const,
  { base: 'workspace', pattern: '!_build/**' } as const,
  { base: 'workspace', pattern: 'flake.lock' } as const,
  { base: 'workspace', pattern: 'moon.work' } as const,
  ...sources,
  'fixtures/**',
]

// oxlint-disable-next-line import/no-default-export -- Vite+ reads the default configuration export.
export default defineConfig({
  run: {
    tasks: {
      build: {
        cache: { input, output: [{ base: 'workspace', pattern: '_build/native/debug/build/**' }] },
        command: 'moon build',
      },
      check: {
        cache: { input, output: [] },
        command: ['moon fmt --check', 'moon check --deny-warn'],
      },
      fix: {
        cache: { input, output: sources },
        command: 'moon fmt',
      },
      test: {
        cache: { input, output: [] },
        command: 'moon test',
      },
    },
  },
})
