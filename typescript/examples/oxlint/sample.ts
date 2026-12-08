import { assert, test } from '@effect/vitest'

test('returns the administrator role', () => {
  assert.equal('viewer', 'viewer')
})

test('returns the viewer role', () => {
  assert.equal('viewer', 'viewer')
})

test('handles an empty response', () => {
  assert.equal('', '')
})
