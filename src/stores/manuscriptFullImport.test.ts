// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callAI, type ChatCompletionResult } from '@/services/ai'
import { breakdownRequestEstimate } from '@/services/bookBreakdownAnalysis'
import { fullImportMaxTokens, type FullImportItem } from '@/services/manuscriptFullImport'
import { extractMessages } from '@/services/manuscriptFullImportAnalysis'
import { deleteFullImportJobsForNovel, loadFullImportJobs, saveFullImportJob } from '@/services/manuscriptFullImportStorage'
import { planImportChapter } from '@/services/manuscriptImportTask'
import type { Chapter, Novel } from '@/types/novel'
import type { CandidateChange } from '@/types/reconstruction'
import { useManuscriptImportStore } from './manuscriptImport'

const { model, getNovel, saveChapterSummary, publishImportCandidates, applyImportDraft } = vi.hoisted(() => ({
  model: { id: 'test', name: 'test', baseUrl: 'https://example.invalid', apiKey: 'k', modelName: 'test',
    temperature: 0.3, topP: 1, maxTokens: 2000, contextWindow: 32000 },
  getNovel: vi.fn(),
  saveChapterSummary: vi.fn(),
  publishImportCandidates: vi.fn(),
  applyImportDraft: vi.fn(),
}))

vi.mock('@/services/ai', () => ({ callAI: vi.fn() }))
vi.mock('./config', () => ({ useConfigStore: () => ({ getModelForTask: () => model }) }))
vi.mock('./novel', () => ({ useNovelStore: () => ({ getNovel, saveChapterSummary }) }))
vi.mock('./reconstructionWorkspace', () => ({ useReconstructionWorkspaceStore: () => ({ publishImportCandidates, applyImportDraft }) }))

const chapter = (index: number): Chapter => ({
  id: `c${index + 1}`, chapterIndex: index, volumeIndex: index === 1 ? -1 : 0,
  title: `开篇 ${index + 1}`, content: `第${index + 1}章里，阿青又一次推开了城楼上那扇紧闭的木门。`,
  summary: `阿青到了城楼（${index + 1}）。`, status: 'completed',
} as Chapter)
const book = (): Novel => ({
  id: 'book', outline: '', chapters: Array.from({ length: 4 }, (_, index) => chapter(index)),
  volumes: [{ id: 'v1', volumeIndex: 0, title: '第一卷', summary: '', keyTurningPoints: '', characterChanges: '' }],
} as Novel)
const usage = { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 }
const result = (output: object): ChatCompletionResult => ({ content: JSON.stringify(output), finishReason: 'stop', usage })
const character = { name: '阿青', aliases: [], identity: '', personality: '', description: '', status: '活跃' }

function characterResult(request: Parameters<typeof callAI>[0]) {
  const input = request.messages[1].content
  if (input.startsWith('[')) {
    const parts: Array<{ evidence: Array<{ id: string }> }> = JSON.parse(input)
    return result({ characters: [{ ...character, evidenceIds: parts.flatMap(part => part.evidence.map(row => row.id)) }] })
  }
  return result({ characters: [{ ...character, quotes: [input.split('\n原文：\n')[1]] }] })
}

let novel: Novel
beforeEach(async () => {
  await deleteFullImportJobsForNovel('book')
  localStorage.clear()
  setActivePinia(createPinia())
  novel = book()
  getNovel.mockReset().mockReturnValue(novel)
  saveChapterSummary.mockReset().mockResolvedValue(undefined)
  publishImportCandidates.mockReset().mockImplementation(async (_novelId: string, candidates: CandidateChange[]) => candidates.map(row => row.id))
  applyImportDraft.mockReset()
  vi.mocked(callAI).mockReset().mockImplementation(async request => characterResult(request))
})

function createSummary(concurrency: 2 | 3) {
  const store = useManuscriptImportStore()
  const summary = store.createJob(novel.id, {
    concurrency, budgetTokens: 100_000, chapterIds: novel.chapters.map(row => row.id),
    source: { kind: 'manuscript', fileName: '旧稿.txt', importedAt: '', authoredBySelf: true },
  })
  return { store, summary }
}

async function createFull(items: FullImportItem[], concurrency: 2 | 3 = 2) {
  const { store, summary } = createSummary(concurrency)
  const options = { items, concurrency, budgetTokens: 100_000 }
  const estimate = store.estimateFull(summary.id, options)
  const job = await store.createFull(summary.id, options, estimate.units)
  return { store, summary, job, estimate }
}

describe('完整导入', () => {
  it('重试旧稿摘要时只发送失败章节并沿用累计用量', async () => {
    novel.chapters[0].summary = ''
    novel.chapters[1].summary = ''
    const { store, summary } = createSummary(2)
    vi.mocked(callAI).mockResolvedValue(result({ summary: '阿青进入城楼。' })).mockRejectedValueOnce(new Error('请求失败'))
    await store.start(summary.id)
    expect(summary.units.map(unit => unit.status)).toEqual(['failed', 'done', 'skipped', 'skipped'])
    const before = summary.usedTokens
    vi.mocked(callAI).mockClear()
    await store.retryFailedSummaries(summary.id)
    expect(callAI).toHaveBeenCalledTimes(1)
    expect(summary.units.map(unit => unit.status)).toEqual(['done', 'done', 'skipped', 'skipped'])
    expect(summary.usedTokens).toBeGreaterThan(before)
  })

  it('只读取原文提取人物，合并后向审校中心登记一条候选', async () => {
    const { store, job, estimate } = await createFull(['characters'])
    expect(estimate.requests).toBe(5)
    await store.startFull(job.id)
    expect(callAI).toHaveBeenCalledTimes(5)
    expect(callAI).toHaveBeenCalledWith(expect.objectContaining({ stream: true, onChunk: expect.any(Function), noAutomaticRetry: true, disableThinking: true }))
    const id = `import:${job.id}:character:阿青`
    expect(publishImportCandidates).toHaveBeenCalledWith(novel.id, [expect.objectContaining({
      id, chapterId: 'c1', type: 'fact', source: 'import', status: 'proposed',
      evidence: [expect.objectContaining({ sourceId: 'c1', quote: novel.chapters[0].content })],
    })])
    expect(job).toMatchObject({ status: 'done', publishedCandidateIds: [id], usedTokens: 250 })
  })

  it('只发送已有摘要，未分卷组参与总纲但没有卷草稿', async () => {
    novel.chapters[3].summary = ''
    const { store, job, estimate } = await createFull(['outline'])
    expect(estimate).toMatchObject({ requests: 3, originalChapters: 0, missingSummaries: 1 })
    const part = { summary: '卷概要', keyTurningPoints: '转折', characterChanges: '人物变化' }
    vi.mocked(callAI).mockResolvedValueOnce(result(part)).mockResolvedValueOnce(result(part))
      .mockResolvedValueOnce(result({ outline: '# 前文' }))
    await store.startFull(job.id)
    expect(callAI).toHaveBeenCalledTimes(3)
    expect(vi.mocked(callAI).mock.calls.map(([request]) => request.messages[1].content).join('\n')).not.toContain('紧闭的木门')
    expect(vi.mocked(callAI).mock.calls[2][0].messages[1].content).toContain('未分卷')
    expect(job.drafts.map(row => row.id)).toEqual([
      'outline', 'volume:v1:summary', 'volume:v1:keyTurningPoints', 'volume:v1:characterChanges',
    ])
    const draft = job.drafts[0]
    applyImportDraft.mockResolvedValueOnce('conflict').mockResolvedValueOnce('applied')
    expect(await store.applyFullDraft(job.id, draft.id, '改过的建议')).toBe('conflict')
    expect(draft.status).toBe('pending')
    expect(await store.applyFullDraft(job.id, draft.id, '改过的建议')).toBe('applied')
    expect(applyImportDraft).toHaveBeenLastCalledWith(novel.id, expect.objectContaining({ id: draft.id }), '改过的建议')
    expect(draft.status).toBe('applied')
    await store.discardFullDraft(job.id, job.drafts[1].id)
    expect((await loadFullImportJobs()).find(row => row.id === job.id)?.drafts.map(row => row.status))
      .toEqual(['applied', 'discarded', 'pending', 'pending'])
  })

  it('跳过正文有变动的单元，合并只使用成功的提取结果', async () => {
    const { store, job } = await createFull(['characters'])
    novel.chapters[0].content += '作者续写。'
    vi.mocked(callAI).mockResolvedValueOnce({ content: '{"characters":', finishReason: 'length', usage })
    await store.startFull(job.id)
    expect(callAI).toHaveBeenCalledTimes(4)
    expect(job.units.map(unit => unit.status)).toEqual(['skipped', 'failed', 'done', 'done', 'done'])
    expect(job.units[0].error).toBe('正文已修改，未读取')
    expect(job.units[1].usage).toEqual({ input: 20, output: 30, estimated: false })
    const mergeInput = JSON.parse(vi.mocked(callAI).mock.calls[3][0].messages[1].content)
    expect(mergeInput.map((row: { evidence: Array<{ chapterNumber: number }> }) => row.evidence[0].chapterNumber)).toEqual([3, 4])
    expect(job.usedTokens).toBe(200)
  })

  it('重开把在途任务恢复为暂停，并把在途单元放回队列', async () => {
    const { summary, job } = await createFull(['characters'])
    job.status = 'running'
    job.units[0].status = 'running'
    await saveFullImportJob(job)
    setActivePinia(createPinia())
    const reopened = useManuscriptImportStore()
    await reopened.loadFull()
    expect(reopened.fullJobFor(summary.id)).toMatchObject({
      status: 'paused', pauseReason: '软件重开后已暂停，点「继续」接着处理',
    })
    expect(reopened.fullJobFor(summary.id)?.units[0].status).toBe('pending')
    expect(callAI).not.toHaveBeenCalled()
  })

  it('按实际用量校正下次预估，预算准入也补上服务商额外计入的部分', async () => {
    const { store, summary, job, estimate } = await createFull(['characters'])
    expect(estimate.requestOverhead).toBe(0)
    // 模拟中转站：每次请求的输入比软件发送的多 5,000 Token。
    vi.mocked(callAI).mockImplementation(async request => {
      const prompt = breakdownRequestEstimate(request.messages, 0).input + 5000
      return { ...characterResult(request), usage: { prompt_tokens: prompt, completion_tokens: 30, total_tokens: prompt + 30 } }
    })
    await store.startFull(job.id)
    const next = store.estimateFull(summary.id, job.options)
    expect(next.requestOverhead).toBe(5000)
    expect(next.inputTokens).toBe(estimate.inputTokens + 5000 * next.requests)
    expect(store.estimate(novel.id, 2).requestOverhead).toBe(5000)

    const first = breakdownRequestEstimate(extractMessages(novel.chapters[0], novel.chapters[0].content, job.options.items),
      fullImportMaxTokens('extract', model)).charged
    const again = await store.createFull(summary.id, job.options, next.units)
    await store.setFullBudget(again.id, first + 100)
    vi.mocked(callAI).mockClear()
    await store.startFull(again.id)
    expect(callAI).not.toHaveBeenCalled()
    expect(again.status).toBe('budget')
  })

  it('替换摘要任务对应的旧完整导入记录', async () => {
    const { store, summary, job, estimate } = await createFull(['characters'])
    const replacement = await store.createFull(summary.id, job.options, estimate.units)
    expect(store.fullJobFor(summary.id)?.id).toBe(replacement.id)
    expect((await loadFullImportJobs()).map(row => row.id)).toEqual([replacement.id])
  })
})

describe.each(['摘要', '完整导入'] as const)('%s 调度', kind => {
  async function setup(concurrency: 2 | 3) {
    if (kind === '摘要') {
      novel.chapters.forEach(row => { row.summary = '' })
      const { store, summary: job } = createSummary(concurrency)
      return { job, start: () => store.start(job.id), pause: () => store.pause(job.id),
        setBudget: () => store.setBudgetTokens(job.id, planImportChapter(novel.chapters[0].content, model).reserved) }
    }
    const { store, job } = await createFull(['characters'], concurrency)
    return { job, start: () => store.startFull(job.id), pause: () => store.pauseFull(job.id),
      setBudget: () => store.setFullBudget(job.id, breakdownRequestEstimate(
        extractMessages(novel.chapters[0], novel.chapters[0].content, job.options.items), fullImportMaxTokens('extract', model),
      ).charged) }
  }

  function holdRequests() {
    const pending: Array<{ finish: () => void; limit: () => void }> = []
    vi.mocked(callAI).mockImplementation(request => new Promise<ChatCompletionResult>((resolve, reject) => {
      pending.push({
        finish: () => resolve(kind === '摘要' ? result({ summary: '阿青打开城门。' }) : characterResult(request)),
        limit: () => reject(Object.assign(new Error('限流'), { status: 429, retryAfterSeconds: 0 })),
      })
    }))
    return pending
  }

  it('放行三个并发单元，暂停后只结算在途请求', async () => {
    const { job, start, pause } = await setup(3)
    const pending = holdRequests()
    const running = start()
    await vi.waitFor(() => expect(pending).toHaveLength(3))
    await pause()
    pending.forEach(request => request.finish())
    await running
    expect(pending).toHaveLength(3)
    expect(job.status).toBe('paused')
    expect(job.units.map(unit => unit.status).slice(0, 4)).toEqual(['done', 'done', 'done', 'pending'])
  })

  it('并发请求遇到 429 后降为单请求，单请求再限流时暂停', async () => {
    const { job, start } = await setup(2)
    const pending = holdRequests()
    const running = start()
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    pending[0].limit()
    await vi.waitFor(() => expect(job.effectiveConcurrency).toBe(1))
    expect(pending).toHaveLength(2)
    pending[1].finish()
    await vi.waitFor(() => expect(pending).toHaveLength(3))
    pending[2].limit()
    await running
    expect(pending).toHaveLength(3)
    expect(job).toMatchObject({ status: 'paused', usedTokens: 50, pauseReason: '模型服务限流，稍后点「继续」' })
  })

  it('等在途请求结算后仍超出预算就不派下一单元', async () => {
    const { job, start, setBudget } = await setup(2)
    await setBudget()
    const pending = holdRequests()
    const running = start()
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0].finish()
    await running
    expect(pending).toHaveLength(1)
    expect(job).toMatchObject({ status: 'budget', usedTokens: 50 })
    expect(job.units[0].status).toBe('done')
    expect(job.units[1].status).toBe('pending')
  })
})
