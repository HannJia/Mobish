// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import * as aiService from '@/services/ai'
import { projectTransferBusy } from '@/services/appLifecycle'
import { useConfigStore, type ModelConfig } from '@/stores/config'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { findingBatches, findingBatchKey, findingBatchOrigins, planFindingBatch, remainingFindingGroups, resolveFindingBatchItem } from './findingBatch'
import { useChapterAi } from './useChapterAi'
import { useChapterSession } from './useChapterSession'

const reply = (...texts: string[]) => ({ content: JSON.stringify({ edits: texts.map((text, i) => ({ id: String(i + 1), text })) }) })

function pendingReply() {
  let resolve!: (value: aiService.ChatCompletionResult) => void, reject!: (cause: Error) => void
  const promise = new Promise<aiService.ChatCompletionResult>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

describe('写作台一起修改', () => {
  let pinia: ReturnType<typeof createPinia>
  let wrapper: ReturnType<typeof mount>
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    vi.stubGlobal('electronAPI', { dbRead: async () => null, dbWrite: async () => {} })
  })
  afterEach(() => {
    wrapper.unmount()
    findingBatches.clear()
    disposePinia(pinia)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function setup(count = 2, ready = false) {
    const novels = useNovelStore()
    const novel = novels.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
      settings: novels.defaultSettings(), writingStyle: novels.defaultWritingStyle() })
    const quotes = Array.from({ length: count }, (_, i) => '原句' + i + '。')
    const chapter = novels.addChapter(novel.id, { content: quotes.join('\n') })!
    const other = novels.addChapter(novel.id, { content: '下一章。' })!
    await novels.saveNovelNow(novel.id)
    const chapterId = ref(chapter.id)
    let session!: ReturnType<typeof useChapterSession>
    let ai!: ReturnType<typeof useChapterAi>
    wrapper = mount(defineComponent({
      setup() {
        session = useChapterSession({ novelId: ref(novel.id), chapterId })
        ai = useChapterAi({ session, editor: ref() })
        return () => null
      },
    }))
    await flushPromises()
    expect(session.loadError.value).toBe('')
    const workspace = useReconstructionWorkspaceStore()
    // 各用例共用一份测试数据库，批注编号要按章区分。
    const ids = quotes.map((_, i) => chapter.id + ':' + i)
    workspace.replaceChapterFindings(novel.id, chapter.id, quotes.map((quotedText, i) => ({
      id: ids[i], chapterId: chapter.id, type: 'style', title: ready ? '错别字' : '语气', explanation: '请修改',
      severity: 'suggestion', status: 'open', evidence: [], blocksFinalization: false, quotedText,
      sourceVersionId: session.contentVersion.value, replacementText: ready ? '改好。' : undefined,
    })))
    if (!ready) useConfigStore().models.push({ id: 'writing', contextWindow: 8000 } as ModelConfig)
    const request = vi.spyOn(aiService, 'callAI').mockResolvedValue(reply())
    return { ai, session, request, chapterId, other, ids, key: findingBatchKey(novel.id, chapter.id) }
  }

  it('第一批即时可见，第二批失败后保留改字和勾选，接着写只请求剩余批注', async () => {
    const { ai, request, session } = await setup(13)
    const second = pendingReply()
    request.mockResolvedValueOnce(reply(...Array.from({ length: 12 }, (_, i) => '改' + i))).mockReturnValueOnce(second.promise)
    const running = ai.generateFindingBatch()
    await flushPromises()
    const batch = ai.findingBatch.value!
    expect(request).toHaveBeenCalledTimes(2)
    expect(batch).toMatchObject({ status: 'running', phase: 'waiting', completed: 12, total: 13 })
    expect(batch.items).toHaveLength(12)
    expect(session.pendingRevisions.value).toEqual([])
    expect(session.content.value).toBe(batch.items[0].baseContent)
    second.reject(new Error('连接中断'))
    await running
    expect(batch).toMatchObject({ status: 'done', error: '连接中断', completed: 12 })
    batch.items[0].text = '作者改字'
    batch.items[1].checked = false
    request.mockResolvedValueOnce(reply('最后一处'))
    await ai.generateFindingBatch({ keep: true })
    expect(request).toHaveBeenCalledTimes(3)
    expect(JSON.parse(request.mock.calls[2][0].messages[1].content).items).toMatchObject([{ id: '1', text: '原句12。' }])
    const items = ai.findingBatch.value!.items
    expect(items).toHaveLength(13)
    expect(items[0].text).toBe('作者改字')
    expect(items[1].checked).toBe(false)
    expect(items[12].text).toBe('最后一处')
  })

  async function setupParts(count = 2, shared = false) {
    const state = await setup(count)
    const { session } = state
    const row = session.findings.value[0]
    const id = 'report:' + row.id
    const quotes = session.findings.value.map(item => '“' + item.quotedText + '”').join('')
    const report = { ...row, id, explanation: '[叙事质量] 语气\n- 原文证据：' + quotes }
    useReconstructionWorkspaceStore().replaceChapterFindings(session.novel.value!.id, row.chapterId, shared ? [report, row] : [report])
    return { ...state, id }
  }

  it('片段批注按整句请求和采纳，作者改写整句后也不会重复前后文', async () => {
    const { ai, request, session } = await setup()
    const light = '路灯从背后照过来，把他的影子拉得很长。'
    const speech = '“你走吧。”她说，“别回来了。”'
    session.content.value = light + '\n' + speech
    await session.saveNow()
    const [a, b] = session.findings.value
    useReconstructionWorkspaceStore().replaceChapterFindings(session.novel.value!.id, a.chapterId, [
      { ...a, quotedText: '从背后照过来', sourceVersionId: session.contentVersion.value },
      { ...b, quotedText: '别回来了', sourceVersionId: session.contentVersion.value },
    ])
    request.mockResolvedValueOnce(reply('灯光斜照过来，把他的影子拉得很长。', '“你走吧。”她说，“别回头。”'))
    await ai.generateFindingBatch()
    expect(JSON.parse(request.mock.calls[0][0].messages[1].content).items).toMatchObject([{ text: light }, { text: speech }])
    ai.findingBatch.value!.items[1].text = '“你走吧。”她说，“别再回来了。”'
    expect(await ai.acceptFindingBatch()).toBe(2)
    expect(session.content.value).toBe('灯光斜照过来，把他的影子拉得很长。\n“你走吧。”她说，“别再回来了。”')
  })

  it('一条批注分两次采纳，最后一处写进正文才算处理完', async () => {
    const { ai, request, session } = await setupParts()
    request.mockResolvedValueOnce(reply('先改。', '再改。'))
    await ai.generateFindingBatch()
    const second = ai.findingBatch.value!.items[1]
    second.checked = false
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.content.value).toBe('先改。\n原句1。')
    expect(session.findings.value[0].status).toBe('open')
    expect(ai.findingBatch.value!.items).toEqual([second])
    expect(resolveFindingBatchItem(session.content.value, session.findings.value, second).state).toBe('ready')
    second.checked = true
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.content.value).toBe('先改。\n再改。')
    expect(session.findings.value[0].status).toBe('accepted')
    expect(ai.findingBatch.value).toBeUndefined()
  })

  it('一处改回原文后，采纳另一处就算处理完批注', async () => {
    const { ai, request, session } = await setupParts()
    request.mockResolvedValueOnce(reply('先改。', '再改。'))
    await ai.generateFindingBatch()
    const second = ai.findingBatch.value!.items[1]
    second.text = second.before
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.content.value).toBe('先改。\n原句1。')
    expect(session.findings.value[0].status).toBe('accepted')
    expect(ai.findingBatch.value).toBeUndefined()
  })

  it('两条批注共用一处时，只把没有剩余改法的那条标为已处理', async () => {
    const { ai, request, session, id, ids } = await setupParts(2, true)
    request.mockResolvedValueOnce(reply('一起改。', '再改。'))
    await ai.generateFindingBatch()
    ai.findingBatch.value!.items[1].checked = false
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.findings.value).toMatchObject([{ id, status: 'open' }, { id: ids[0], status: 'accepted' }])
  })

  it('原句改过以后接着写，新写好的替掉不能用的那处', async () => {
    const { ai, request, session } = await setup(2)
    session.content.value = '雾里的灯塔很远。\n原句1。'
    await session.saveNow()
    const [long, short] = session.findings.value
    useReconstructionWorkspaceStore().replaceChapterFindings(session.novel.value!.id, long.chapterId,
      [{ ...long, quotedText: '雾里的灯塔很远。', sourceVersionId: session.contentVersion.value }, { ...short, sourceVersionId: session.contentVersion.value }])
    request.mockResolvedValueOnce(reply('改零。', '改一。'))
    await ai.generateFindingBatch()
    session.content.value = '雾里的灯塔很远，还在闪。\n原句1。'
    request.mockResolvedValueOnce(reply('重写零。'))
    await ai.generateFindingBatch({ keep: true })
    expect(JSON.parse(request.mock.calls[1][0].messages[1].content).items).toHaveLength(1)
    expect(ai.findingBatch.value!.items.map(item => item.text)).toEqual(['重写零。', '改一。'])
  })

  it('停止后改过原句，接着写找回已写和未写的位置，只替掉重写成功的那处', async () => {
    const { ai, request, session } = await setupParts(5)
    const delayed = pendingReply()
    request.mockReturnValueOnce(delayed.promise)
    const running = ai.generateFindingBatch()
    await flushPromises()
    request.mock.calls[0][0].onChunk!(reply('旧零。', '旧一。', '旧二。').content)
    ai.stopFindingBatch()
    delayed.resolve(reply('旧零。', '旧一。', '旧二。'))
    await running
    session.content.value = '零改了。\n原句1。\n二改了。\n原句3。\n四改了。'
    const batch = ai.findingBatch.value!
    const plan = planFindingBatch(session.content.value, session.findings.value, () => false, findingBatchOrigins(batch))
    const left = remainingFindingGroups(session.content.value, session.findings.value, plan.groups, batch.items, batch.skipped)
    expect(left.map(group => group.before)).toEqual(['零改了。', '二改了。', '原句3。', '四改了。'])
    request.mockResolvedValueOnce(reply('重写零。'))
    await ai.generateFindingBatch({ keep: true })
    expect(JSON.parse(request.mock.calls[1][0].messages[1].content).items).toMatchObject(left.map(group => ({ text: group.before })))
    expect(ai.findingBatch.value!.items.map(item => item.text)).toEqual(['重写零。', '旧一。', '旧二。'])
    expect(ai.findingBatch.value!.unwritten.map(row => row.before)).toEqual(['二改了。', '原句3。', '四改了。'])
  })

  it('同一批注的一处失效但能重新定位，采纳另一处仍保留待处理状态', async () => {
    const { ai, request, session } = await setupParts()
    request.mockResolvedValueOnce(reply('先改。', '再改。'))
    await ai.generateFindingBatch()
    session.content.value = '原句0。\n作者改了。'
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.content.value).toBe('先改。\n作者改了。')
    expect(session.findings.value[0].status).toBe('open')
    expect(resolveFindingBatchItem(session.content.value, session.findings.value, ai.findingBatch.value!.items[0]).state).toBe('moved')
    request.mockResolvedValueOnce(reply('重写。'))
    await ai.generateFindingBatch({ keep: true })
    expect(JSON.parse(request.mock.calls[1][0].messages[1].content).items).toMatchObject([{ text: '作者改了。' }])
    expect(ai.findingBatch.value!.items.map(item => item.text)).toEqual(['重写。'])
  })

  it('停止后先采纳已写的一处，接着写只请求还没写的那处', async () => {
    const { ai, request, session } = await setupParts()
    const delayed = pendingReply()
    request.mockReturnValueOnce(delayed.promise)
    const running = ai.generateFindingBatch()
    await flushPromises()
    request.mock.calls[0][0].onChunk!('{"edits":[{"id":1,"text":"先改。"}')
    ai.stopFindingBatch()
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.findings.value[0].status).toBe('open')
    expect(ai.findingBatch.value).toMatchObject({ completed: 1, total: 2, items: [] })
    expect(findingBatchOrigins(ai.findingBatch.value).map(row => row.before)).toEqual(['原句1。'])
    delayed.resolve(reply('先改。'))
    await running
    request.mockResolvedValueOnce(reply('接着改。'))
    await ai.generateFindingBatch({ keep: true })
    expect(JSON.parse(request.mock.calls[1][0].messages[1].content).items).toMatchObject([{ text: '原句1。' }])
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.content.value).toBe('先改。\n接着改。')
    expect(session.findings.value[0].status).toBe('accepted')
    expect(ai.findingBatch.value).toBeUndefined()
  })

  it('部分采纳后只补写漏掉的那处，跳过 AI 说不用改的原句', async () => {
    const { ai, request, session } = await setupParts(3)
    request.mockResolvedValueOnce(reply('先改。', '原句1。'))
    await ai.generateFindingBatch()
    expect(ai.findingBatch.value!.unwritten.map(row => row.before)).toEqual(['原句2。'])
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.findings.value[0].status).toBe('open')
    request.mockResolvedValueOnce(reply('补改。'))
    await ai.generateFindingBatch({ keep: true })
    expect(JSON.parse(request.mock.calls[1][0].messages[1].content).items).toMatchObject([{ text: '原句2。' }])
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.findings.value[0].status).toBe('accepted')
    expect(ai.findingBatch.value).toBeUndefined()
  })

  it('同一条批注先写一处，停止后只接着写剩下的，迟到的结果不覆盖新清单', async () => {
    const { ai, request, session, id } = await setupParts()
    const delayed = pendingReply()
    request.mockReturnValueOnce(delayed.promise)
    const running = ai.generateFindingBatch()
    await flushPromises()
    const batch = ai.findingBatch.value!
    const { onThinking, onChunk } = request.mock.calls[0][0]
    expect(batch).toMatchObject({ startedAt: expect.any(Number), phase: 'waiting', completed: 0 })
    onThinking!()
    expect(batch.phase).toBe('thinking')
    onChunk!('{"edits":[{"id":1,"text":"先改。"}')
    onThinking!()
    expect(batch).toMatchObject({ phase: 'writing', completed: 1, total: 2, items: [{ id, text: '先改。' }] })
    ai.stopFindingBatch()
    expect(batch).toMatchObject({ status: 'done', stopped: true, completed: 1 })
    request.mockResolvedValueOnce(reply('接着改。'))
    await ai.generateFindingBatch({ keep: true })
    expect(JSON.parse(request.mock.calls[1][0].messages[1].content).items).toMatchObject([{ text: '原句1。' }])
    onChunk!(',{"id":2,"text":"迟到。"}]}')
    delayed.resolve(reply('先改。', '迟到。'))
    await running
    expect(batch.items).toHaveLength(1)
    expect(ai.findingBatch.value).toMatchObject({ completed: 1, total: 1,
      items: [{ id, text: '先改。' }, { id: id + '#1', text: '接着改。' }] })
    expect(await ai.acceptFindingBatch()).toBe(2)
    expect(session.content.value).toBe('先改。\n接着改。')
    expect(session.findings.value[0].status).toBe('accepted')
  })

  it.each(['stop', 'discard'])('停止不报错，丢弃后迟到结果不能恢复清单（%s）', async action => {
    const { ai, request, key } = await setup()
    const delayed = pendingReply()
    request.mockReturnValueOnce(delayed.promise)
    const running = ai.generateFindingBatch()
    await flushPromises()
    if (action === 'stop') ai.stopFindingBatch()
    else ai.discardFindingBatch()
    expect(request.mock.calls[0][0].signal!.aborted).toBe(true)
    delayed.resolve(reply('改一', '改二'))
    await running
    if (action === 'stop') expect(ai.findingBatch.value).toMatchObject({ status: 'done', stopped: true, error: '', items: [] })
    else expect(findingBatches.has(key)).toBe(false)
  })

  it('换章后请求继续，结果仍归原章', async () => {
    const { ai, request, chapterId, other, key } = await setup()
    const delayed = pendingReply()
    request.mockReturnValueOnce(delayed.promise)
    const running = ai.generateFindingBatch()
    await flushPromises()
    chapterId.value = other.id
    await flushPromises()
    delayed.resolve(reply('改一', '改二'))
    await running
    expect(ai.findingBatch.value).toBeUndefined()
    expect(findingBatches.get(key)?.items.map(row => row.text)).toEqual(['改一', '改二'])
  })

  it('生成中继续写作，采纳只写入仍能定位且勾选的改法', async () => {
    const { ai, request, session, ids } = await setup(3)
    const delayed = pendingReply()
    request.mockReturnValueOnce(delayed.promise)
    const running = ai.generateFindingBatch()
    await flushPromises()
    session.content.value = '新开头。\n作者重写。\n原句1。\n原句2。'
    delayed.resolve(reply('改零。', '改一。', '改二。'))
    await running
    ai.findingBatch.value!.items[2].checked = false
    expect(await ai.acceptFindingBatch()).toBe(1)
    expect(session.content.value).toBe('新开头。\n作者重写。\n改一。\n原句2。')
    expect(session.findings.value.filter(row => row.status === 'accepted').map(row => row.id)).toEqual([ids[1]])
    expect(ai.findingBatch.value!.items).toMatchObject([{ id: ids[0] }, { id: ids[2], checked: false }])
  })

  it('只有现成改法时无需模型，全部采纳后清单消失', async () => {
    const { ai, request, session } = await setup(2, true)
    await ai.generateFindingBatch()
    expect(request).not.toHaveBeenCalled()
    expect(ai.findingBatch.value).toMatchObject({ status: 'done', completed: 2, total: 2 })
    expect(await ai.acceptFindingBatch()).toBe(2)
    expect(session.content.value).toBe('改好。\n改好。')
    expect(session.revisionHistory.value).toMatchObject([{ status: 'accepted', reason: '一起修改 · 2 处' }])
    expect(session.chapter.value!.versions).toHaveLength(1)
    expect(ai.findingBatch.value).toBeUndefined()
  })

  it('备份期间启动失败也会结束登记', async () => {
    const { ai, request } = await setup()
    projectTransferBusy.value = true
    try { await ai.generateFindingBatch() }
    finally { projectTransferBusy.value = false }
    expect(request).not.toHaveBeenCalled()
    expect(ai.findingBatch.value?.status).toBe('done')
    expect(ai.findingBatch.value?.error).toContain('备份')
  })
})
