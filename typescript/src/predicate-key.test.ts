import { Effect } from 'effect'
import { describe, expect, test, vi } from 'vite-plus/test'

import sharedJevVector from '#fixtures/jev-predicate-v1.json' with { type: 'json' }
import sharedSystemOneVector from '#fixtures/jev-systemone-v1.json' with { type: 'json' }
import sharedVector from '#fixtures/predicate-v1.json' with { type: 'json' }

import { predicateKey } from './decision-kit.ts'
import type { PredicateRequest } from './decision-kit.ts'

describe('shared v1 cache keys', () => {
  test('matches the OpenAI Decisions cache key', async () => {
    const { endpoint, input, instructions, key, model, name, scope } = sharedVector
    const digest = predicateKey({ connection: { endpoint, model, scope }, input, predicate: { instructions, name } })
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Execute the public Effect at the Vitest boundary.
    await expect(Effect.runPromise(digest)).resolves.toBe(key)
  })

  test('matches the Workers AI Jev cache key', async () => {
    const { endpoint, gatewayId, input, instructions, key, model, name, provider, scope } = sharedJevVector
    expect(provider).toBe('jev')
    const digest = predicateKey({
      connection: { endpoint, gatewayId, model, provider: 'jev', scope },
      input,
      predicate: { instructions, name },
    })
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Execute the public Effect at the Vitest boundary.
    await expect(Effect.runPromise(digest)).resolves.toBe(key)
  })

  test('matches the direct Jev System One cache key', async () => {
    const { endpoint, input, instructions, key, model, name, provider, scope } = sharedSystemOneVector
    expect(provider).toBe('jev')
    const digest = predicateKey({
      connection: { endpoint, model, provider: 'jev', scope },
      input,
      predicate: { instructions, name },
    })
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Execute the public Effect at the Vitest boundary.
    await expect(Effect.runPromise(digest)).resolves.toBe(key)
  })

  test('does not inspect the request until the key Effect runs', async () => {
    const { endpoint, input, instructions, key, model, name, scope } = sharedVector
    const readInput = vi.fn<() => string>(() => input)
    const request = {
      connection: { endpoint, model, scope },
      get input(): string {
        return readInput()
      },
      predicate: { instructions, name },
    } satisfies PredicateRequest
    const digest = predicateKey(request)
    expect(readInput).not.toHaveBeenCalled()
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Execute the public Effect at the Vitest boundary.
    await expect(Effect.runPromise(digest)).resolves.toBe(key)
    expect(readInput).toHaveBeenCalledWith()
  })
})
