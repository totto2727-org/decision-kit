import type { Plugin } from '@oxlint/plugins'
import { loadDecisionSnapshot } from '@totto2727/decision-kit'
import { Config, Effect, Result, String } from 'effect'

import { requestForTestTitle } from './request.ts'

const probabilityThreshold = 0.2
const prepare = Effect.gen(function* () {
  const cacheDir = yield* Config.String('DECISION_KIT_CACHE_DIR')
  return yield* loadDecisionSnapshot({ cacheDir, ttlSeconds: 3600 })
})
// oxlint-disable-next-line rules/no-effect-runtime-run -- Oxlint awaits module loading, then calls visitors synchronously.
const snapshot = await Effect.runPromise(prepare)

const plugin: Plugin = {
  meta: { name: 'decision-demo' },
  rules: {
    'accurate-test-title': {
      create(context) {
        return {
          CallExpression(node) {
            if (node.callee.type !== 'Identifier' || node.callee.name !== 'test') {
              return
            }
            const [title, callback] = node.arguments
            if (
              title?.type !== 'Literal' ||
              !String.isString(title.value) ||
              (callback?.type !== 'ArrowFunctionExpression' && callback?.type !== 'FunctionExpression')
            ) {
              return
            }
            const request = requestForTestTitle(title.value, context.sourceCode.getText(callback))
            // oxlint-disable-next-line rules/no-effect-runtime-run -- The Oxlint visitor is the synchronous host boundary.
            const decision = Effect.runSync(Effect.result(snapshot.lookup(request)))
            if (Result.isFailure(decision)) {
              context.report({ data: { code: decision.failure.code }, messageId: 'unavailable', node: title })
            } else if (decision.success < probabilityThreshold) {
              context.report({ messageId: 'mismatch', node: title })
            }
          },
        }
      },
      meta: {
        messages: {
          mismatch: 'The cached decision suggests this test title does not describe its assertion.',
          unavailable: 'No usable cached test-title decision ({{code}}).',
        },
      },
    },
  },
}

// oxlint-disable-next-line import/no-default-export -- Oxlint loads the plugin's default export.
export default plugin
