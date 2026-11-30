import { defineConfig } from 'vite-plus'

// oxlint-disable-next-line import/no-default-export -- Vite+ reads the default configuration export.
export default defineConfig({
  run: {
    tasks: {
      build: 'moon build',
      check: ['moon fmt --check', 'moon check --deny-warn'],
      fix: 'moon fmt',
      test: 'moon test',
    },
  },
})
