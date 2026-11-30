import { describe, expect, test } from 'vite-plus/test'

// oxlint-disable-next-line import/no-relative-parent-imports -- Both bindings consume this shared protocol fixture.
import sharedJevVector from '../../moonbit/fixtures/jev-predicate-v1.json' with { type: 'json' }
// oxlint-disable-next-line import/no-relative-parent-imports -- Both bindings consume this shared protocol fixture.
import sharedSystemOneVector from '../../moonbit/fixtures/jev-systemone-v1.json' with { type: 'json' }
// oxlint-disable-next-line import/no-relative-parent-imports -- Both bindings consume this shared protocol fixture.
import sharedVector from '../../moonbit/fixtures/predicate-v1.json' with { type: 'json' }
import { predicateKey } from './decision-kit.ts'

describe('shared v1 cache keys', () => {
  test('matches the OpenAI Decisions cache key', () => {
    const { endpoint, input, instructions, key, model, name, scope } = sharedVector
    expect(predicateKey({ connection: { endpoint, model, scope }, input, predicate: { instructions, name } })).toBe(key)
  })

  test('matches the Workers AI Jev cache key', () => {
    const { endpoint, gatewayId, input, instructions, key, model, name, provider, scope } = sharedJevVector
    expect(provider).toBe('jev')
    expect(
      predicateKey({
        connection: { endpoint, gatewayId, model, provider: 'jev', scope },
        input,
        predicate: { instructions, name },
      }),
    ).toBe(key)
  })

  test('matches the direct Jev System One cache key', () => {
    const { endpoint, input, instructions, key, model, name, provider, scope } = sharedSystemOneVector
    expect(provider).toBe('jev')
    expect(
      predicateKey({
        connection: { endpoint, model, provider: 'jev', scope },
        input,
        predicate: { instructions, name },
      }),
    ).toBe(key)
  })
})
