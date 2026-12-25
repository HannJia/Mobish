// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callAI } from '@/services/ai'
import { loadBreakdownJobs, loadBreakdownSource } from '@/services/bookBreakdownDb'
import { knowledgeBreakdownSource, makeBreakdownSource, openingSections } from '@/services/bookBreakdownSource'
import { useBookBreakdownStore } from './bookBreakdown'
import { useKnowledgeStore } from './knowledge'
import type { KBEntry, KnowledgeBase } from '@/types/knowledge'
import { breakdownRequestEstimate } from '@/services/bookBreakdownAnalysis'
import { CHAPTER_FIELDS, PROFILE_FIELDS } from '@/services/deepBreakdown'
import { originalReference } from '@/services/originalRhythm'

vi.mock('@/services/ai', () => ({ callAI: vi.fn() }))
vi.mock('./config', () => {
  const model = { id: 'test', name: 'test', baseUrl: 'https://example.invalid', modelName: 'test', temperature: 0.3, topP: 1 }
  return { useConfigStore: () => ({ getModelForTask: () => model, models: [model] }) }
})
vi.mock('./novel', () => ({ useNovelStore: () => ({ getNovel: () => undefined }) }))
vi.mock('./knowledge', () => {
  const knowledgeBases: KnowledgeBase[] = []
  return { useKnowledgeStore: () => ({ knowledgeBases }) }
})

const response = (quote = '门开了。') => ({
  content: JSON.stringify({ cards: [{ title: '悬念', observation: '门打开', interpretation: '留下结果', application: '先写动作',
    evidence: [{ block: 'P2', quote }] }] }),
  usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 },
})
const sourceOf = (first = '门开了。') => makeBreakdownSource('书', `序章\r\n序言正文。\r\n第一章开端\r\n门开了。\r\n${first}\r\n第二章 去路\r\n他看见黎明。\r\n门开了。`, { kind: 'file' })

const deepResponse = (messages: Array<{ role: string; content: string }>) => {
  const isSummary = messages[0]?.content.includes('按顺序合成')
  const values = isSummary ? PROFILE_FIELDS.map(field => [field, { text: '汇总判断', refs: ['E1'] }])
    : CHAPTER_FIELDS.map(field => [field, { text: field === '功能' ? '铺垫、兑现' : '章节判断', block: 'P1', quote: '门开了。' }])
  return { content: JSON.stringify(Object.fromEntries(values)), usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 } }
}

describe('independent breakdown checkpoints', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.mocked(callAI).mockReset().mockResolvedValue(response())
    useKnowledgeStore().knowledgeBases.splice(0)
  })

  it('persists budget interruption, skips saved units after restart, and binds a repeated quote to its actual paragraph', async () => {
    const store = useBookBreakdownStore()
    await store.initialize()
    const source = sourceOf()
    const selection = openingSections(source)
    expect(selection).toHaveLength(2)
    const created = await store.create(source, 'opening', selection, null, '节奏', 1, 6000)
    await store.resume(created, 1, 6000)
    const paused = (await loadBreakdownJobs()).find(job => job.id === created.id)!
    expect(paused.status).toBe('budget')
    expect(paused.units.map(unit => unit.cards?.length)).toEqual([1, undefined])
    expect(paused.units[0].cards![0].evidence[0].start).toBe(source.text.lastIndexOf('门开了。', source.text.indexOf('第二章')))
    expect(paused.usage).toEqual({ input: 20, output: 30, charged: 50, estimated: false })
    setActivePinia(createPinia())
    const reopened = useBookBreakdownStore()
    await reopened.initialize()
    const saved = reopened.jobs.find(job => job.id === created.id)!
    await reopened.resume(saved, 3, 7000)
    expect(reopened.jobs.find(job => job.id === created.id)?.status).toBe('complete')
    expect(vi.mocked(callAI)).toHaveBeenCalledTimes(2)
    expect((await loadBreakdownSource(created.id, source.version))?.text).toBe(source.text)
  })

  it('keeps the completed unit when a later result fails and preserves author edits across a source change', async () => {
    const store = useBookBreakdownStore()
    const source = sourceOf()
    const created = await store.create(source, 'book', source.sections.map(section => section.key), null, '节奏', 8, 18000)
    vi.mocked(callAI).mockResolvedValueOnce({ ...response(), content: '{"cards":[]}' })
      .mockResolvedValueOnce(response()).mockResolvedValueOnce({ ...response(), content: 'bad JSON' }).mockResolvedValueOnce({ ...response(), content: '' })
    await store.resume(created, 8, 18000)
    const current = store.jobs.find(job => job.id === created.id)!
    expect(current.status).toBe('failed')
    expect(current.units.map(unit => unit.cards?.length)).toEqual([0, 1, undefined])
    expect(current.usage.charged).toBe(200)
    expect(current.error).toContain('回复是空的')
    expect(current.error).toContain('已自动重试一次')
    const edit = { ...current.units[1].cards![0], interpretation: '作者的校订' }
    const edited = await store.editCard(current, edit)
    const next = await store.refreshSource(edited, sourceOf('门已经关上。'))
    expect(next.units.map(unit => unit.cards?.length)).toEqual([0, undefined, undefined])
    expect(next.archive[0]).toMatchObject({ version: source.version, card: { interpretation: edit.interpretation, edited: true } })
  })

  it('charges a timed-out request once and resumes only the unfinished chapter after reopening', async () => {
    const source = sourceOf('原稿还在。')
    const store = useBookBreakdownStore()
    const created = await store.create(source, 'opening', openingSections(source), null, '节奏', 2, 9000)
    vi.mocked(callAI).mockResolvedValueOnce(response('原稿还在。')).mockRejectedValueOnce(new Error('模型 60 秒没有新的输出，已停止本次请求'))
    await store.resume(created, 2, 9000)
    const failed = store.jobs.find(job => job.id === created.id)!
    expect(failed).toMatchObject({ status: 'failed', attempts: 2, error: '模型 60 秒没有新的输出，已停止本次请求' })
    expect(failed.usage.charged).toBeGreaterThan(50)
    expect(callAI).toHaveBeenLastCalledWith(expect.objectContaining({ stream: true, onChunk: expect.any(Function), noAutomaticRetry: true }))
    await store.editCard(failed, { ...failed.units[0].cards![0], interpretation: '作者校订' })
    setActivePinia(createPinia())
    const reopened = useBookBreakdownStore()
    await reopened.initialize()
    await reopened.resume(reopened.jobs.find(job => job.id === created.id)!, 3, 9000)
    const completed = reopened.jobs.find(job => job.id === created.id)!
    expect(completed).toMatchObject({ status: 'complete', attempts: 3 })
    expect(completed.units[0].cards![0]).toMatchObject({ interpretation: '作者校订', edited: true })
    expect(callAI).toHaveBeenCalledTimes(3)
  })

  it('rechecks the shared knowledge visibility after an earlier request finishes', async () => {
    const knowledge = useKnowledgeStore()
    const entry: KBEntry = { id: 'entry', title: '资料', content: sourceOf().text, category: '', summary: '',
      tags: [], createdAt: '', updatedAt: '' }
    knowledge.knowledgeBases.push({ id: 'base', name: '资料库', description: '', createdAt: '', entries: [entry] })
    const store = useBookBreakdownStore()
    const source = knowledgeBreakdownSource('base', entry)
    const created = await store.create(source, 'opening', openingSections(source), null, '节奏', 4, 12000)
    vi.mocked(callAI).mockImplementationOnce(async () => {
      entry.visibility = { mode: 'never' }
      return response()
    })
    await store.resume(created, 4, 12000)
    expect(vi.mocked(callAI)).toHaveBeenCalledTimes(1)
    expect(store.jobs.find(job => job.id === created.id)?.status).toBe('failed')
    expect(() => store.authorize(created)).toThrow('保密')
  })

  it('按实际用量校正预估与预留：中转站每次多计的输入算进 Token 上限', async () => {
    const source = sourceOf('炉火未熄。')
    const store = useBookBreakdownStore()
    const selection = openingSections(source)
    const before = store.estimate(source, selection, null, '节奏')
    expect(before.requestOverhead).toBe(0)
    vi.mocked(callAI).mockImplementation(async ({ messages }) => {
      const prompt = breakdownRequestEstimate(messages).input + 5000
      return { ...response('炉火未熄。'), usage: { prompt_tokens: prompt, completion_tokens: 30, total_tokens: prompt + 30 } } as never
    })
    const first = await store.create(source, 'opening', selection, null, '节奏', 1, 99_000)
    await store.resume(first, 1, 99_000)
    const after = store.estimate(source, selection, null, '节奏')
    expect(after.requestOverhead).toBe(5000)
    expect(after.tokens).toBe(before.tokens + 5000 * after.calls)
    // 按旧口径刚好够一次请求的上限，校正后不再放行。
    const second = await store.create(source, 'opening', selection, null, '节奏', 2, Math.ceil(before.tokens / before.calls) + 10)
    vi.mocked(callAI).mockClear()
    await store.resume(second, 2, Math.ceil(before.tokens / before.calls) + 10)
    expect(callAI).not.toHaveBeenCalled()
    expect(store.jobs.find(job => job.id === second.id)?.status).toBe('budget')
  })

  it('网文结构精拆先停在样本，明确确认后才扩展全书', async () => {
    const source = makeBreakdownSource('网文', [
      '第一章 开门\n门开了。\n',
      '第二章 回声\n门开了。\n',
      '第三章 代价\n门开了。\n',
      '第四章 归途\n门开了。\n',
    ].join('\n'), { kind: 'file' }, undefined, true)
    const store = useBookBreakdownStore()
    vi.mocked(callAI).mockImplementation(async ({ messages }) => deepResponse(messages as Array<{ role: string; content: string }>))
    const created = await store.create(source, 'selected', [source.sections[0].key], null, '网文结构精拆', 3, 9000, true)
    await store.resume(created, 3, 9000)
    const stopped = store.jobs.find(item => item.id === created.id)!
    expect(stopped.deep?.phase).toBe('sample')
    expect(stopped.units).toHaveLength(1)
    expect(vi.mocked(callAI)).toHaveBeenCalledTimes(1)
    await store.confirmStructure(stopped, 20, 20000)
    const full = store.jobs.find(item => item.id === created.id)!
    expect(full.deep?.phase).toBe('full')
    expect(full.units.length).toBeGreaterThan(stopped.units.length)
    expect(vi.mocked(callAI).mock.calls.length).toBeGreaterThan(1)
  })

  it('回复格式不合格时在额度内自动补一次，额度不够就写明原因并暂停', async () => {
    const source = makeBreakdownSource('格式', '第一章 开门\n门开了。\n第二章 回声\n门开了。\n', { kind: 'file' }, undefined, true)
    const store = useBookBreakdownStore(), keys = source.sections.map(s => s.key)
    const good = async ({ messages }: { messages: unknown }) => deepResponse(messages as Array<{ role: string; content: string }>)
    const bad = { content: '{"第二章":{"目标":"开门"}}', usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 } }
    const run = async (calls: number) => {
      vi.mocked(callAI).mockReset().mockImplementation(good as never).mockImplementationOnce(good as never).mockResolvedValueOnce(bad)
      const created = await store.create(source, 'selected', keys, null, '网文结构精拆', calls, 40000, true)
      await store.resume(created, calls, 40000)
      return store.jobs.find(item => item.id === created.id)!
    }
    expect(await run(3)).toMatchObject({ status: 'complete', attempts: 3, usage: { charged: 150 } })
    // 重试要告诉模型错在哪里，原样重发多半得到同样的格式。
    const [, first, second] = vi.mocked(callAI).mock.calls.map(([request]) => request.messages)
    expect(first[0].content).not.toContain('上一次的回复不合格')
    expect(second[0].content).toContain('上一次的回复不合格。模型没有按约定格式回复：分析项没有写成「判断加依据」。')
    expect(second.slice(1)).toEqual(first.slice(1))
    const paused = await run(2)
    expect(paused).toMatchObject({ status: 'budget', attempts: 2 })
    expect(paused.error).toContain('分析项没有写成「判断加依据」')
    expect(paused.units.map(unit => !!unit.cards)).toEqual([true, false])
    await store.resume(paused, 3, 40000)
    const done = store.jobs.find(item => item.id === paused.id)!
    expect(done).toMatchObject({ status: 'complete', attempts: 3 })
    expect(done.error).toBeUndefined()
  })

  it('卷汇总两次都不合格时停下，逐章结果仍能带走节奏参考；续跑只补汇总', async () => {
    const source = makeBreakdownSource('汇总', '第一章 开门\n门开了。\n第二章 回声\n门开了。\n', { kind: 'file' }, undefined, true)
    const store = useBookBreakdownStore()
    let broken = true
    vi.mocked(callAI).mockImplementation(async ({ messages }) => {
      const rows = messages as Array<{ role: string; content: string }>
      return broken && rows[0].content.includes('按顺序合成') ? { content: '{"总结":"写得不错"}' } : deepResponse(rows)
    })
    const created = await store.create(source, 'selected', [source.sections[0].key], null, '网文结构精拆', 9, 90000, true)
    await store.resume(created, 9, 90000)
    await store.confirmStructure(store.jobs.find(item => item.id === created.id)!, 9, 90000)
    const stopped = store.jobs.find(item => item.id === created.id)!
    expect(stopped).toMatchObject({ status: 'failed', attempts: 4 })
    expect(stopped.error).toContain('缺少需要的分析项。已自动重试一次')
    expect(originalReference(stopped, source).preview('铺垫 · 先给一个限制', 0).plan).toContain('铺垫')
    broken = false
    await store.resume(stopped, 9, 90000)
    const done = store.jobs.find(item => item.id === created.id)!
    expect(done).toMatchObject({ status: 'complete', attempts: 6 })
    expect(done.units).toEqual(stopped.units)
  })

  it('预算暂停后续跑只请求未完成单元，并拒绝原上限续跑', async () => {
    const source = makeBreakdownSource('预算', '第一章 开门\n门开了。\n第二章 回声\n门开了。\n', { kind: 'file' }, undefined, true)
    expect(source.sections.length).toBe(2)
    const store = useBookBreakdownStore()
    vi.mocked(callAI).mockImplementation(async ({ messages }) => deepResponse(messages as Array<{ role: string; content: string }>))
    const created = await store.create(source, 'selected', source.sections.map(s => s.key), null, '网文结构精拆', 1, 5000, true)
    expect(created.units.length).toBe(2)
    await store.resume(created, 1, 5000)
    const paused = store.jobs.find(item => item.id === created.id)!
    expect(paused.status).toBe('budget')
    expect(paused.units.filter(unit => unit.cards).length).toBe(1)
    await store.resume(paused, 1, 5000)
    expect(vi.mocked(callAI)).toHaveBeenCalledTimes(1)
    expect(store.jobs.find(item => item.id === created.id)?.status).toBe('budget')
    await store.resume(store.jobs.find(item => item.id === created.id)!, 3, 40000)
    const resumed = store.jobs.find(item => item.id === created.id)!
    expect(resumed.attempts).toBe(2)
    expect(resumed.units.filter(unit => unit.cards).length).toBe(2)
    expect(vi.mocked(callAI)).toHaveBeenCalledTimes(2)
  })

  it('删除拆书记录时连同各版原文一起删除，不影响其他记录', async () => {
    const store = useBookBreakdownStore()
    await store.initialize()
    const source = sourceOf('檐下听雨。')
    const removed = await store.create(source, 'opening', openingSections(source), null, '节奏', 1, 9000)
    const newer = makeBreakdownSource('书', source.text + '\r\n第三章 归途\r\n雨停了。', { kind: 'file' })
    await store.refreshSource(removed, newer)
    const kept = await store.create(source, 'opening', openingSections(source), null, '人物', 1, 9000)
    await store.remove(store.jobs.find(job => job.id === removed.id)!)
    for (const ids of [store.jobs.map(job => job.id), (await loadBreakdownJobs()).map(job => job.id)]) {
      expect(ids).toContain(kept.id)
      expect(ids).not.toContain(removed.id)
    }
    expect(await loadBreakdownSource(removed.id, source.version)).toBeUndefined()
    expect(await loadBreakdownSource(removed.id, newer.version)).toBeUndefined()
    expect((await loadBreakdownSource(kept.id, source.version))?.text).toBe(source.text)
  })
})
