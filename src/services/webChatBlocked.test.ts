// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ModelConfig } from '@/stores/config'

vi.mock('./features', async importOriginal => ({ ...await importOriginal<typeof import('./features')>(), IS_WEB_BUILD: true }))

const { callAI } = await import('./ai')
const { WEB_CHAT_BLOCKED, webChatBlocked } = await import('./modelProviders')
const { explainAiError } = await import('./aiErrorExplain')

const model: ModelConfig = {
  id: 'zhipu', name: '智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  apiKey: 'synthetic-test-key', modelName: 'glm-test', maxTokens: 1000, temperature: 0.7, topP: 0.9,
}
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => vi.unstubAllGlobals())

it('网页版只拦智谱的对话接口', () => {
  expect(webChatBlocked('https://open.bigmodel.cn/api/paas/v4')).toBe(true)
  expect(webChatBlocked('https://api.z.ai/api/paas/v4')).toBe(true)
  expect(webChatBlocked('https://api.deepseek.com')).toBe(false)
  expect(webChatBlocked('https://relay.example.test/v1')).toBe(false)
})

it('网页版调用智谱对话时不发请求，直接说明原因', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  await expect(callAI({ model, messages: [{ role: 'user', content: '你好' }], noAutomaticRetry: true })).rejects.toThrow(WEB_CHAT_BLOCKED)
  expect(fetcher).not.toHaveBeenCalled()
})

it('网页版连不上时提示可能是接口不允许网页直接调用', () => {
  expect(explainAiError('Failed to fetch').hint).toContain('不允许网页直接调用')
})
