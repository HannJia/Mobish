// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import type { ModelConfig } from '@/stores/config'
import type { Chapter } from '@/types/novel'
import type { ChatCompletionOptions } from './ai'
import { splitReviewChunks } from './chapterReviewCheckpoint'
import { estimateReviewBatch, loadReviewBatch, reviewBatchLifecycle, saveReviewBatch } from './reviewBatch'

const request = { messages: [{ role: 'user', content: '审校这一章。' }], maxTokens: 100, model: { id: 'm', maxTokens: 100 } } as ChatCompletionOptions
const start = (over = {}) => saveReviewBatch('book', { calls: 0, callLimit: 3, tokens: 0, tokenLimit: 1000, finished: false, ...over })

beforeEach(() => localStorage.clear())

it('先记预留，收到回复后换成实际用量，中断的请求保留预留值', async () => {
  start()
  const lifecycle = reviewBatchLifecycle('book', () => {})
  await lifecycle.beforeRequest(request)
  const reserved = loadReviewBatch('book')!
  expect(reserved.calls).toBe(1)
  expect(reserved.tokens).toBeGreaterThan(100)
  await lifecycle.afterRequest({ result: { content: '通过', usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } } })
  expect(loadReviewBatch('book')).toMatchObject({ calls: 1, tokens: 50 })

  await lifecycle.beforeRequest(request)
  await lifecycle.afterRequest({ error: new Error('网络中断') })
  expect(loadReviewBatch('book')).toMatchObject({ calls: 2, tokens: 50 + reserved.tokens })
})

it('次数或 Token 不够时不放行，也不改动已记的用量', async () => {
  for (const over of [{ calls: 3 }, { tokens: 950 }]) {
    start(over)
    const before = loadReviewBatch('book')
    await expect(reviewBatchLifecycle('book', () => {}).beforeRequest(request)).rejects.toThrow('已到本轮上限')
    expect(loadReviewBatch('book')).toEqual(before)
  }
})

it('各作品分开记账，损坏的记录当作没有', () => {
  start()
  saveReviewBatch('other', { calls: 1, callLimit: 1, tokens: 1, tokenLimit: 1, finished: true })
  expect(loadReviewBatch('book')?.calls).toBe(0)
  localStorage.setItem('mojian-review-batch-v1', '{"book":{"calls":-1}}')
  expect(loadReviewBatch('book')).toBeUndefined()
  localStorage.setItem('mojian-review-batch-v1', '坏数据')
  expect(loadReviewBatch('book')).toBeUndefined()
})

it('预估只扣掉还能接着用的分段；审校依据变了就按整章重审算', () => {
  setActivePinia(createPinia())
  const novels = useNovelStore(), novel = novels.addNovel({ genre: 'fantasy', subGenre: 'xuanhuan', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
    writingStyle: novels.defaultWritingStyle(), settings: novels.defaultSettings() })
  const content = Array.from({ length: 200 }, (_, i) => `黎安数到第${i}只木箱，记下封条的颜色。`).join('\n')
  const long = novels.addChapter(novel.id, { title: '长章', content })!, short = novels.addChapter(novel.id, { title: '短章', content: '周岚关上侧门。' })!
  const [first] = splitReviewChunks(content)
  long.contentReviewCoverage = { checkpoint: { chunks: [first] } } as unknown as Chapter['contentReviewCoverage']
  const model = { id: 'm', baseUrl: 'http://127.0.0.1:1', maxTokens: 1000 } as ModelConfig
  const estimate = (resumable: boolean, skill = '') => estimateReviewBatch(novel, [{ chapter: long, resumable }, { chapter: short, resumable: false }], model, skill, {})
  expect(estimate(true).calls).toBe(3)
  expect(estimate(false).calls).toBe(4)
  expect(estimate(false).tokens).toBeGreaterThan(4 * 1000)
  expect(estimate(false, '审校技能'.repeat(200)).tokens).toBeGreaterThan(estimate(false).tokens)
})
