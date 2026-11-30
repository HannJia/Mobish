import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callAI, type ChatCompletionResult } from './ai'
import { loadImportJobs, saveImportJob } from './manuscriptImportStorage'
import { useManuscriptImportStore } from '@/stores/manuscriptImport'

vi.mock('./ai', () => ({ callAI: vi.fn() }))
vi.mock('@/stores/config', () => ({ useConfigStore: () => ({ getModelForTask: () => model }) }))
vi.mock('@/stores/novel', () => ({ useNovelStore: () => ({ getNovel: () => novel, saveChapterSummary: write }) }))

const model = { id: 'model', modelName: 'model', baseUrl: 'https://example.test/v1', apiKey: 'test',
  name: 'Model', maxTokens: 1024, temperature: 0.5, topP: 1, contextWindow: 32_000 }
const source = { kind: 'manuscript' as const, fileName: '小说.txt', importedAt: '2026-01-01T00:00:00.000Z', authoredBySelf: true }
const ai = vi.mocked(callAI)
const write = vi.fn(async (_novelId: string, chapterId: string, content: string, expected: string, summary: string) => {
  const chapter = novel.chapters.find(item => item.id === chapterId)!
  if (chapter.content !== content || chapter.summary !== expected) throw new Error('正文或总结已变化')
  chapter.summary = summary
})
let novel: { chapters: Array<{ id: string; chapterIndex: number; status: string; content: string; summary: string }> }

function reply(summary = '章末抵达城镇', finishReason = 'stop'): ChatCompletionResult {
  return { content: JSON.stringify({ summary }), finishReason, usage: { prompt_tokens: 17, completion_tokens: 13, total_tokens: 30 } }
}

function create(count = 3, budgetTokens = 50_000) {
  const store = useManuscriptImportStore()
  const job = store.createJob('novel', { source, concurrency: 2, budgetTokens, chapterIds: novel.chapters.slice(0, count).map(chapter => chapter.id) })
  return { store, job }
}

describe('manuscript import tasks', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) })
    model.contextWindow = 32_000
    novel = { chapters: Array.from({ length: 4 }, (_, chapterIndex) => ({
      id: String(chapterIndex), chapterIndex, status: chapterIndex === 3 ? 'draft' : 'completed',
      content: chapterIndex === 3 ? '' : '主角走进城镇。', summary: '',
    })) }
    write.mockClear()
    ai.mockReset()
    ai.mockResolvedValue(reply())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('writes three summaries and settles reported usage', async () => {
    ai.mockResolvedValueOnce(reply('甲')).mockResolvedValueOnce(reply('乙')).mockResolvedValueOnce(reply('丙'))
    const { store, job } = create()
    expect(job.status).toBe('ready')
    expect(ai).not.toHaveBeenCalled()
    await store.start(job.id)
    expect(novel.chapters.map(chapter => chapter.summary)).toEqual(['甲', '乙', '丙', ''])
    expect(job.status).toBe('done')
    expect(job.usedTokens).toBe(90)
    expect(loadImportJobs()[0].units.map(unit => unit.status)).toEqual(['done', 'done', 'done'])
  })

  it('preserves author changes to the chapter or its summary', async () => {
    ai.mockImplementationOnce(async () => {
      novel.chapters[0].content += '作者修改。'
      return reply()
    }).mockImplementationOnce(async () => {
      novel.chapters[1].summary = '作者摘要'
      return reply()
    })
    const { store, job } = create()
    await store.start(job.id)
    expect(job.units.map(unit => unit.status)).toEqual(['skipped', 'skipped', 'done'])
    expect(job.units[1].error).toBe('已有摘要，未覆盖')
    expect(novel.chapters.map(chapter => chapter.summary)).toEqual(['', '作者摘要', '章末抵达城镇', ''])
  })

  it('accounts for a truncated response without writing it', async () => {
    ai.mockResolvedValueOnce(reply('半句', 'length'))
    const { store, job } = create(1)
    await store.start(job.id)
    expect(job.units[0]).toMatchObject({ status: 'failed', usage: { input: 17, output: 13, estimated: false } })
    expect(job.usedTokens).toBe(30)
    expect(write).not.toHaveBeenCalled()
  })

  it('cools down after concurrent 429s and pauses on a newly sent serial 429', async () => {
    vi.useFakeTimers()
    const limited = Object.assign(new Error('限流'), { status: 429, retryAfterSeconds: 2 })
    ai.mockRejectedValueOnce(limited).mockRejectedValueOnce(limited).mockRejectedValueOnce(limited)
    const { store, job } = create()
    const done = store.start(job.id)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(job.status).toBe('running')
    expect(job.effectiveConcurrency).toBe(1)
    expect(job.usedTokens).toBe(0)
    expect(ai).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(ai).toHaveBeenCalledTimes(3)
    expect(job.pauseReason).toBe('模型服务限流，稍后点「继续」')
    expect(job.status).toBe('paused')
    await store.resume(job.id)
    expect(job.status).toBe('done')
    expect(job.usedTokens).toBe(90)
  })

  it('does not dispatch a chapter without its full reservation', async () => {
    const { store, job } = create(3, 1)
    await store.start(job.id)
    expect(job.status).toBe('budget')
    expect(ai).not.toHaveBeenCalled()
    store.setBudgetTokens(job.id, 50_000)
    await store.resume(job.id)
    expect(job.status).toBe('done')
  })

  it('recovers interrupted jobs without starting requests', () => {
    const { job } = create()
    saveImportJob({ ...job, status: 'running', units: job.units.map(unit => ({ ...unit, status: 'running' })) })
    setActivePinia(createPinia())
    const store = useManuscriptImportStore()
    store.load()
    expect(store.jobForNovel('novel')).toMatchObject({ status: 'paused', pauseReason: '软件重开后已暂停，点「继续」接着处理' })
    expect(store.jobs[0].units.map(unit => unit.status)).toEqual(['pending', 'pending', 'pending'])
    expect(ai).not.toHaveBeenCalled()
  })

  it('includes the same ordered blocks and merge in planning and execution', async () => {
    model.contextWindow = 2_300
    const content = ['甲'.repeat(900), '乙'.repeat(900), '丙'.repeat(900)].join('\n')
    novel.chapters[0].content = content
    const { store, job } = create(1)
    const estimate = store.estimate('novel', 2)
    expect(estimate).toMatchObject({ chapters: 1, requests: 4, minutes: [1, 2] })
    expect(estimate.sendChars).toBeGreaterThan(content.length)
    await store.start(job.id)
    const sent = ai.mock.calls.map(([request]) => request.messages[1].content)
    expect(sent).toHaveLength(estimate.requests)
    expect(sent.slice(0, -1).map(text => text.slice('原文：\n'.length)).join('')).toBe(content)
    expect(sent[3]).toContain('按顺序合并')
    expect(job.units[0].status).toBe('done')
  })

  it('finishes active chapters before a manual pause', async () => {
    const { store, job } = create()
    const running = store.start(job.id)
    store.pause(job.id)
    await running
    expect(job.status).toBe('paused')
    expect(job.units.map(unit => unit.status)).toEqual(['done', 'done', 'pending'])
    await store.resume(job.id)
    expect(job.status).toBe('done')
  })

  it('aborts in-flight requests on cancellation and prevents writeback', async () => {
    const { store, job } = create()
    const running = store.start(job.id)
    store.cancelForNovel('novel')
    await running
    expect(ai.mock.calls.every(([request]) => request.signal?.aborted)).toBe(true)
    expect(write).not.toHaveBeenCalled()
    expect(store.jobForNovel('novel')).toBeUndefined()
  })
})
