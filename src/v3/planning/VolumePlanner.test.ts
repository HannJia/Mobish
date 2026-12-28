// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, shallowMount } from '@vue/test-utils'
import VolumeOutline from '@/v3/planning/VolumePlanner.vue'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useConfigStore } from '@/stores/config'
import { callAI } from '@/services/ai'
import { chapterPlanRuns, chapterPlanSuggestions, planningFailures, volumeGenerationRuns, volumeRewriteRuns } from './volumeGenerationRuns'
import type { ReconstructionWorkspaceSnapshot } from '@/types/reconstruction'
import { createEmptyCreationDraft } from '@/types/reconstruction'

const { route, error, dialog } = vi.hoisted(() => ({ route: { params: { novelId: '' } }, error: vi.fn(), dialog: { warning: vi.fn() } }))
vi.mock('vue-router', () => ({ useRoute: () => route }))
vi.mock('@/services/ai', () => ({ callAI: vi.fn() }))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => ({ error, success: vi.fn(), warning: vi.fn(), info: vi.fn() }), useDialog: () => dialog }))
let wrapper: ReturnType<typeof shallowMount>
type VolumeOutlineProps = { compact?: boolean; chapterPlanConfirmed?: boolean }
function setup(props: VolumeOutlineProps = {}) {
  const store = useNovelStore()
  const created = store.addNovel({ genre: 'urban', subGenre: 'mystery', tags: [], targetWordCountMin: 50, targetWordCountMax: 100,
    settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
  const novel = store.getNovel(created.id)!
  store.updateOutline(novel.id, '原始总纲')
  store.setVolumes(novel.id, [0, 1].map(index => ({ id: 'volume-' + index, volumeIndex: index, title: '卷' + index,
    theme: '', summary: '卷纲' + index, keyTurningPoints: '', characterChanges: '', estimatedChapters: 10, estimatedWordCount: 2, versions: [] })))
  store.setChapterPlanConfirmed(novel.id, true)
  route.params.novelId = novel.id
  const snapshot: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], canonMutations: [], aiRuns: [] }
  vi.spyOn(useReconstructionWorkspaceStore(), 'transactStory').mockImplementation(async (id, operation) => operation({ novel: store.getNovel(id)!, workspace: snapshot }))
  const model = vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 4096 } as never)
  wrapper = shallowMount(VolumeOutline, { props, global: { renderStubDefaultSlot: true, stubs: { 'router-link': true, ChapterPlanFields: false,
  } } })
  return { store, novel, model }
}
const button = (label: string) => wrapper.findAll('button').find(item => item.text().trim() === label)!
const generated = '## 第1卷《新方向》\n**主题**：调查\n**剧情概要**：找到新线索\n**预估章节数和字数**：约12章，约3万字'
function chapterPlanResult(chapters: number[], finishReason = 'stop') {
  return {
    content: JSON.stringify({ plans: chapters.map(chapter => ({
      targetChapterStart: chapter,
      targetChapterEnd: chapter,
      title: `第${chapter}章`,
      objective: '推进目标',
      summary: '剧情摘要',
      beats: ['关键事件'],
      relatedArcIds: [],
      relatedEventIds: [],
    })) }),
    finishReason,
  }
}

const truncatedVolumeResult = [
  '## 第1卷《完整一》',
  '**主题**：调查',
  '**剧情概要**：第一卷概要',
  '**预估章节数和字数**：约10章，约2万字',
  '',
  '## 第2卷《完整二》',
  '**主题**：追查',
  '**剧情概要**：第二卷概要',
  '**预估章节数和字数**：约10章，约2万字',
  '',
  '## 第3卷《半卷》',
  '**主题**：未完成',
].join('\n')
beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(callAI).mockReset()
  chapterPlanRuns.clear()
  volumeGenerationRuns.clear()
  chapterPlanSuggestions.clear()
  planningFailures.clear()
  volumeRewriteRuns.clear()
})
afterEach(() => wrapper?.unmount())

describe('volume planning persistence and request baselines', () => {
  it('confirms deletion with the volume name and deletes against the baseline captured on open', async () => {
    const { store, novel } = setup()
    const remove = vi.spyOn(store, 'deleteVolumeWithImpact').mockResolvedValue(true as never)
    const capture = vi.spyOn(store, 'capturePlanningEditBaseline')
    await wrapper.get('button[aria-label="更多操作"]').trigger('click')
    await button('删除本卷').trigger('click')
    expect(remove).not.toHaveBeenCalled()
    const options = dialog.warning.mock.calls[0][0] as { content: string; onPositiveClick: () => void }
    expect(options.content).toContain('第 1 卷「卷0」')
    const opening = capture.mock.results.slice(-1)[0].value
    options.onPositiveClick(); await flushPromises()
    expect(remove).toHaveBeenCalledWith(novel.id, 'volume-0', opening)
  })


  it('renders explicit card fields and separates real chapters from estimates', async () => {
    const { store, novel } = setup()
    novel.volumes[0].summary = '卷纲概要\n**目标**：寻找失踪账册。\n- **冲突**: 守灯人拒绝交出钥匙。\n### 收束：揭开旧案。'
    novel.volumes[0].keyTurningPoints = '查到旧档'
    novel.volumes[0].characterChanges = '沈砚：怀疑 → 追查'
    store.addChapter(novel.id, { title: '第一章', volumeIndex: 0 })
    store.addChapter(novel.id, { title: '第二章', volumeIndex: 0 })
    await flushPromises()

    const cards = wrapper.findAll('.volc')
    expect(cards).toHaveLength(2)
    expect(cards[0].classes()).toContain('cur')
    expect(cards[0].text()).toContain('寻找失踪账册。')
    expect(cards[0].text()).toContain('正文 2 章')
    expect(cards[0].text()).toContain('10 章')
    expect(cards[0].text()).not.toContain('共 10 章')
    const flow = wrapper.find('.volume-flow-grid').text()
    expect(flow).toContain('目标寻找失踪账册。')
    expect(flow).toContain('冲突守灯人拒绝交出钥匙。')
    expect(flow).toContain('转折查到旧档')
    expect(flow).toContain('收束揭开旧案。')

    await cards[1].trigger('click')
    expect(cards[0].classes()).not.toContain('cur')
    expect(cards[1].classes()).toContain('cur')
    expect(cards[1].attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('.volume-detail-panel').text()).toContain('卷1')
  })

  it('keeps the master-detail panel visible in compact mode and marks unsaved edits on the list card', async () => {
    setup({ compact: true })
    expect(wrapper.find('.volume-detail-panel').exists()).toBe(true)
    await button('编辑本卷').trigger('click')
    expect(wrapper.find('.edit-form').exists()).toBe(true)
    expect(wrapper.find('.volc.cur .vol-unsaved').text()).toBe('未保存')
    await button('取消修改').trigger('click')
    expect(wrapper.find('.edit-form').exists()).toBe(false)
    expect(wrapper.find('.volume-detail-panel').exists()).toBe(true)
  })

  it('最少和最多字数相同时只写一个数', async () => {
    const { novel } = setup()
    expect(wrapper.get('.ov-zone').text()).toBe('契约 50–100 万字')
    Object.assign(novel, { targetWordCountMin: 4, targetWordCountMax: 4 })
    await flushPromises()
    expect(wrapper.get('.ov-zone').text()).toBe('契约 4 万字')
    expect(wrapper.get('.len-chip').text()).toBe('和契约的 4 万字一致')
  })

  it('marks missing flow fields as unfilled without treating character changes as closure', async () => {
    const { novel } = setup()
    novel.volumes[0].characterChanges = '人物变化记录'
    await flushPromises()

    const flow = wrapper.find('.volume-flow-grid').text()
    expect(flow).toContain('目标未填写')
    expect(flow).toContain('冲突未填写')
    expect(flow).toContain('收束未填写')
    expect(flow).not.toContain('人物变化记录')
  })

  it('recovers saved blank-line lists for the details and edit form without overwriting author edits', async () => {
    const { novel } = setup({ compact: true })
    const volume = novel.volumes[0]
    volume.summary = '目标：核对账册\n**关键转折点**：\n\n- 发现旧钥匙\n\n- 向邻居求证\n**本卷角色变化**：\n\n- 沈砚：怀疑 → 追查\n\n**卷级伏笔**：\n- 本卷伏笔：墙上留着印记'
    await flushPromises()
    expect(wrapper.findAll('.volume-flow-grid li').map(item => item.text())).toEqual(['发现旧钥匙', '向邻居求证'])
    expect(wrapper.find('.sec.two').text()).toContain('追查')
    expect(volume.keyTurningPoints).toBe('')
    expect(volume.characterChanges).toBe('')

    volume.keyTurningPoints = '作者调整的转折'
    await flushPromises()
    expect(wrapper.findAll('.volume-flow-grid li').map(item => item.text())).toEqual(['作者调整的转折'])
    await button('编辑本卷').trigger('click')
    expect((wrapper.get('textarea[aria-label="本卷转折"]').element as HTMLTextAreaElement).value).toBe('作者调整的转折')
    expect((wrapper.get('textarea[aria-label="角色变化"]').element as HTMLTextAreaElement).value).toBe('沈砚：怀疑 → 追查')
  })

  it('leaves creation-flow confirmation to its parent while keeping volume cards and details', () => {
    setup({ compact: true })
    const labels = wrapper.findAll('button').map(item => item.text().trim())
    expect(wrapper.findAll('.volc')).toHaveLength(2)
    expect(wrapper.find('.volume-nav').exists()).toBe(false)
    expect(labels).not.toContain('确认分卷并生成章节计划')
  })

  it('retains form input after failed save, blocks duplicate actions, and permits retry', async () => {
    const { store, novel } = setup()
    await button('编辑本卷').trigger('click')
    await wrapper.get('textarea[aria-label="本卷目标"]').setValue('作者手写的新卷目标')
    await flushPromises()
    let reject!: (error: Error) => void
    vi.spyOn(store, 'updateVolumeWithImpact').mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    await button('保存本卷').trigger('click')
    expect(button('保存本卷').attributes('disabled')).toBeDefined()
    expect(button('取消修改').attributes('disabled')).toBeDefined()
    expect(button('确认分卷并生成章节计划').attributes('disabled')).toBeDefined()
    reject(new Error('磁盘失败')); await flushPromises()
    expect(novel.chapterPlanConfirmed).toBe(true)
    expect((wrapper.get('textarea[aria-label="本卷目标"]').element as HTMLTextAreaElement).value).toBe('作者手写的新卷目标')
    await button('保存本卷').trigger('click'); await flushPromises()
    expect(novel.volumes[0].summary).toContain('作者手写的新卷目标')
    expect(novel.chapterPlanConfirmed).toBe(false)
    expect(wrapper.find('.edit-form').exists()).toBe(false)
  })

  it('retains the original form baseline when switching between volume drafts', async () => {
    const { store, novel } = setup()
    await button('编辑本卷').trigger('click')
    await wrapper.get('textarea[aria-label="本卷目标"]').setValue('未保存的作者输入')
    await wrapper.findAll('.volc')[1].trigger('click')
    await store.updateVolumeWithImpact(novel.id, novel.volumes[0].id, { summary: '目标：另一个窗口已保存' })
    await wrapper.findAll('.volc')[0].trigger('click')
    await button('保存本卷').trigger('click'); await flushPromises()
    expect(novel.volumes[0].summary).toBe('目标：另一个窗口已保存')
    expect((wrapper.get('textarea[aria-label="本卷目标"]').element as HTMLTextAreaElement).value).toBe('未保存的作者输入')
    expect(error).toHaveBeenCalledWith(expect.stringContaining('已经变化'))
  })

  it('does not clear approval when generation fails before any volume is saved', async () => {
    const { novel } = setup(), before = JSON.stringify(novel.volumes)
    vi.mocked(callAI).mockRejectedValueOnce(new Error('模型失败'))
    await button('AI 重新规划全部').trigger('click'); await flushPromises()
    expect(novel.chapterPlanConfirmed).toBe(true)
    expect(JSON.stringify(novel.volumes)).toBe(before)
  })

  it.each(['outline', 'length', 'references', 'contract'] as const)('rejects late generation when %s changed during the request', async field => {
    const { store, novel } = setup(), before = JSON.stringify(novel.volumes)
    let release!: (value: never) => void
    vi.mocked(callAI).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await button('AI 重新规划全部').trigger('click')
    if (field === 'outline') store.updateOutline(novel.id, '请求期间的新总纲')
    else if (field === 'length') novel.targetWordCountMax += 5
    else if (field === 'references') novel.knowledgeBaseIds = ['new-reference']
    else useReconstructionWorkspaceStore().setCreationDraft(novel.id, createEmptyCreationDraft({ id: 'new-direction', now: '2026-11-13T00:00:00Z' }))
    release({ content: generated, finishReason: 'stop' } as never); await flushPromises()
    expect(JSON.stringify(novel.volumes)).toBe(before)
    expect(novel.chapterPlanConfirmed).toBe(true)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('已经变化'))
  })

  it('rejects a late local regeneration after another edit', async () => {
    const { store, novel } = setup()
    let release!: (value: never) => void
    vi.mocked(callAI).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await button('AI 重写本卷').trigger('click')
    await store.updateVolumeWithImpact(novel.id, novel.volumes[0].id, { summary: '新保存的卷纲' })
    release({ content: JSON.stringify({ title: '迟到', summary: '旧请求内容' }) } as never); await flushPromises()
    expect(novel.volumes[0].summary).toBe('新保存的卷纲')
    expect(error).toHaveBeenCalledWith(expect.stringContaining('已经变化'))
  })

  it('invalidates confirmation only after successful generation and prevents a truncated result from replacing it', async () => {
    const { novel } = setup(), before = JSON.stringify(novel.volumes)
    vi.mocked(callAI).mockResolvedValueOnce({ content: generated, finishReason: 'length' } as never)
    await button('AI 重新规划全部').trigger('click'); await flushPromises()
    expect(JSON.stringify(novel.volumes)).toBe(before)
    expect(novel.chapterPlanConfirmed).toBe(true)
    vi.mocked(callAI).mockResolvedValueOnce({ content: generated, finishReason: 'stop' } as never)
    await button('AI 重新规划全部').trigger('click'); await flushPromises()
    expect(novel.volumes).toHaveLength(1)
    expect(novel.volumes[0].title).toContain('新方向')
    expect(novel.chapterPlanConfirmed).toBe(false)
  })

  it('streams volumes progressively into the master-detail view and keeps completed volumes when stopped', async () => {
    const { novel } = setup()
    let emitChunk!: (chunk: string) => void
    let abortSignal!: AbortSignal
    vi.mocked(callAI).mockImplementationOnce((opts: any) => new Promise((_resolve, reject) => {
      emitChunk = opts.onChunk
      abortSignal = opts.signal
      abortSignal.addEventListener('abort', () => reject(abortSignal.reason))
    }))

    await button('AI 重新规划全部').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.volc.pending')).toHaveLength(1)

    emitChunk('## 第1卷《老街的夏天》\n**主题**：留下\n**剧情概要**：\n**目标**：修好第一条旧渔船\n**冲突**：三家料行催债\n**收束**：决定押铺投标\n**关键转折点**：\n\n- 老船主愿意担保\n\n**本卷角色变化**：\n\n- 林岸：犹豫 → 投标\n\n**预估章节数和字数**：约40章，约10万字\n')
    await flushPromises()
    expect(wrapper.findAll('.volc')).toHaveLength(1)
    expect(wrapper.find('.volume-detail-panel').text()).toContain('老街的夏天')
    expect(wrapper.find('.volume-flow-grid').text()).toContain('修好第一条旧渔船')

    emitChunk('\n## 第2卷《渡船大单》\n**主题**：账本与船台\n**目标**：拿下二十条渡船订单\n')
    await flushPromises()
    expect(wrapper.findAll('.volc')).toHaveLength(2)
    expect(wrapper.findAll('.volc.pending')).toHaveLength(1)
    expect(wrapper.find('.overview').text()).toContain('已规划 1 卷')
    expect(wrapper.find('.volume-detail-panel').text()).toContain('渡船大单')

    ;(wrapper.vm as any).stopAndKeepGeneratedVolumes()
    await flushPromises()
    expect(novel.volumes).toHaveLength(2)
    expect(novel.volumes[0].title).toBe('老街的夏天')
    expect(novel.volumes[0].keyTurningPoints).toBe('老船主愿意担保')
    expect(novel.volumes[0].characterChanges).toBe('林岸：犹豫 → 投标')
    expect(novel.volumes[1].title).toBe('渡船大单')
    expect(wrapper.find('.volume-detail-panel').text()).toContain('老街的夏天')
  })

  it('keeps planning volumes after leaving the page, shows progress when reopened, and saves the result', async () => {
    const { novel } = setup()
    let finish!: () => void
    let signal!: AbortSignal
    vi.mocked(callAI).mockImplementationOnce((opts: any) => new Promise(resolve => {
      signal = opts.signal
      opts.onChunk('## 第1卷《离开后》\n**主题**：继续\n')
      finish = () => { opts.onChunk('**剧情概要**：页面离开后完成\n**预估章节数和字数**：约12章，约3万字'); resolve({ content: '', finishReason: 'stop' }) }
    }))
    await button('AI 重新规划全部').trigger('click')
    await flushPromises()
    wrapper.unmount()
    expect(signal.aborted).toBe(false)

    wrapper = shallowMount(VolumeOutline, { global: { renderStubDefaultSlot: true } })
    await flushPromises()
    expect(wrapper.findAll('.volc')).toHaveLength(1)
    expect(wrapper.find('.volume-detail-panel').text()).toContain('离开后')
    finish()
    await flushPromises()
    expect(novel.volumes).toHaveLength(1)
    expect(novel.volumes[0].summary).toContain('页面离开后完成')
    expect(wrapper.findAll('.volc.pending')).toHaveLength(0)
  })

  it('章纲生成中离开页面仍继续并在完成后清空登记', async () => {
    const { novel, model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    let release!: (value: never) => void
    vi.mocked(callAI)
      .mockResolvedValueOnce(chapterPlanResult([1, 2, 3, 4, 5, 6]) as never)
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    expect(wrapper.find('.gen-note').text()).toContain('已写好 6 / 10 章')

    wrapper.unmount()
    wrapper = shallowMount(VolumeOutline, { global: { renderStubDefaultSlot: true } })
    await flushPromises()
    expect(wrapper.find('.gen-note').text()).toContain('已写好 6 / 10 章')
    release(chapterPlanResult([7, 8, 9, 10]) as never)
    await flushPromises()
    expect(chapterPlanSuggestions.get(novel.id)).toHaveLength(10)
    expect(chapterPlanRuns.has(novel.id)).toBe(false)
    expect(wrapper.find('.gen-note').exists()).toBe(false)
    expect(button('AI 生成本卷章纲').exists()).toBe(true)
  })

  it('章纲建议和已存章纲都能看到并修改剧情概要和要点', async () => {
    const { store, novel, model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    vi.mocked(callAI).mockResolvedValueOnce(chapterPlanResult([1]) as never)
    await button('AI 生成本卷章纲').trigger('click'); await flushPromises()
    const detail = wrapper.get('.plan.sug .plan-detail')
    expect(detail.text()).toContain('剧情摘要')
    expect(detail.findAll('li').map(item => item.text())).toEqual(['关键事件'])
    await wrapper.get('.plan.sug .pib').trigger('click')
    await wrapper.get('textarea[aria-label="要点，每行一条"]').setValue('翻出铜匣\n\n2. 查当簿')
    await button('保存').trigger('click'); await flushPromises()
    expect(chapterPlanSuggestions.get(novel.id)![0].draft).toMatchObject({ summary: '剧情摘要', beats: ['翻出铜匣', '查当簿'] })

    await button('确认选中的 1 条').trigger('click'); await flushPromises()
    await wrapper.get('.plan:not(.sug) .pib').trigger('click')
    await wrapper.get('textarea[aria-label="剧情概要"]').setValue('')
    await wrapper.get('textarea[aria-label="这几章的目标"]').setValue('翻出父亲的铜匣')
    await button('保存').trigger('click'); await flushPromises()
    expect(store.getNovel(novel.id)!.chapterPlans![0]).toMatchObject({ objective: '翻出父亲的铜匣', summary: '翻出父亲的铜匣', beats: ['翻出铜匣', '查当簿'] })
  })

  it('已经写了细纲的章显示细纲，不在分卷页改概要和要点', async () => {
    const { store, novel } = setup()
    store.addChapterPlan(novel.id, { horizon: 'next', title: '铜匣', objective: '翻出铜匣', summary: '旧概要', beats: ['旧要点'], targetChapterStart: 0,
      targetChapterEnd: 0, relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'ai',
      outline: { plot: '细纲剧情', keyEvents: ['查当簿'], endingState: '陆三爷在门口', castCharacterIds: [], mustHappen: [], withheldReveals: [] } } as never)
    await flushPromises()
    expect(wrapper.get('.plan .plan-detail').text()).toContain('章末：陆三爷在门口')
    expect(wrapper.get('.plan').text()).not.toContain('旧概要')
    await wrapper.get('.plan .pib').trigger('click')
    expect(wrapper.find('textarea[aria-label="剧情概要"]').exists()).toBe(false)
    await wrapper.get('textarea[aria-label="这几章的目标"]').setValue('新目标')
    await button('保存').trigger('click'); await flushPromises()
    expect(store.getNovel(novel.id)!.chapterPlans![0]).toMatchObject({ objective: '新目标', summary: '旧概要', beats: ['旧要点'], outline: { plot: '细纲剧情' } })
  })

  it('同页生成章纲时第一批建议和进度立即显示', async () => {
    const { model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    let release!: (value: never) => void
    vi.mocked(callAI)
      .mockResolvedValueOnce(chapterPlanResult([1, 2, 3, 4, 5, 6]) as never)
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    expect(wrapper.find('.gen-note').text()).toContain('已写好 6 / 10 章')
    expect(wrapper.findAll('.plan.sug')).toHaveLength(6)
    release(chapterPlanResult([7, 8, 9, 10]) as never)
    await flushPromises()
  })

  it('第二批截断时保留第一批并显示输出上限原因', async () => {
    const { model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    vi.mocked(callAI)
      .mockResolvedValueOnce(chapterPlanResult([1, 2, 3, 4, 5, 6]) as never)
      .mockResolvedValueOnce(chapterPlanResult([7, 8, 9, 10], 'length') as never)
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.plan.sug')).toHaveLength(6)
    expect(wrapper.find('.gen-failure').text()).toContain('写好了 6 / 10 章')
    expect(wrapper.find('.gen-failure').text()).toContain('最大输出 Token 数')
    await button('知道了').trigger('click')
    expect(wrapper.find('.gen-failure').exists()).toBe(false)
  })

  it('作者停止章纲生成时保留已写好的内容且不记失败', async () => {
    const { novel, model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    vi.mocked(callAI)
      .mockResolvedValueOnce(chapterPlanResult([1, 2, 3, 4, 5, 6]) as never)
      .mockImplementationOnce((opts: any) => new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason))
      }))
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    await button('停止并保留写好的').trigger('click')
    await flushPromises()
    expect(chapterPlanSuggestions.get(novel.id)).toHaveLength(6)
    expect(planningFailures.get(novel.id)).toBeUndefined()
  })

  it('没有报错但漏章时记录写好的进度和漏章数', async () => {
    const { novel, model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    vi.mocked(callAI)
      .mockResolvedValueOnce(chapterPlanResult([1, 2, 3, 4, 5]) as never)
      .mockResolvedValueOnce(chapterPlanResult([7, 8, 9, 10]) as never)
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    const failure = planningFailures.get(novel.id)?.find(item => item.kind === 'plans')
    expect(failure?.text).toContain('写好了 9 / 10 章')
    expect(failure?.text).toContain('模型漏掉了 1 章。')
    expect(failure?.text).toContain('写好的已经留下，确认后可以接着排。')
  })

  it('一章可用的都没有时提示重新生成', async () => {
    const { novel, model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    vi.mocked(callAI)
      .mockResolvedValueOnce(chapterPlanResult([]) as never)
      .mockResolvedValueOnce(chapterPlanResult([]) as never)
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    const failure = planningFailures.get(novel.id)?.find(item => item.kind === 'plans')
    expect(failure?.text).toBe('模型没有返回可用的章纲，请重试。')
  })

  it('资料变化后第一次加入只核对，第二次才提交章纲', async () => {
    const { novel, model, store } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    vi.mocked(callAI)
      .mockResolvedValueOnce(chapterPlanResult([1, 2, 3, 4, 5, 6]) as never)
      .mockResolvedValueOnce(chapterPlanResult([7, 8, 9, 10]) as never)
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    store.updateOutline(novel.id, '改过的大纲')
    await flushPromises()
    await button('确认选中的 10 条').trigger('click')
    expect(novel.chapterPlans || []).toHaveLength(0)
    expect(button('已核对，加入选中的 10 条').exists()).toBe(true)
    await button('已核对，加入选中的 10 条').trigger('click')
    await flushPromises()
    expect(novel.chapterPlans).toHaveLength(10)
  })

  it('生成未完成时先加入前一批，后一批只保留新建议', async () => {
    const { novel, model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    let release!: (value: never) => void
    vi.mocked(callAI)
      .mockResolvedValueOnce(chapterPlanResult([1, 2, 3, 4, 5, 6]) as never)
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    await button('确认选中的 6 条').trigger('click')
    await flushPromises()
    expect(novel.chapterPlans).toHaveLength(6)
    release(chapterPlanResult([7, 8, 9, 10]) as never)
    await flushPromises()
    expect(chapterPlanSuggestions.get(novel.id)).toHaveLength(4)
    expect(wrapper.findAll('.plan.sug')).toHaveLength(4)
  })

  it('整书分卷截断且原来没有分卷时保存写好的卷', async () => {
    const { store, novel } = setup()
    await store.setVolumes(novel.id, [])
    await flushPromises()
    vi.mocked(callAI).mockResolvedValueOnce({ content: truncatedVolumeResult, finishReason: 'length' } as never)
    await wrapper.get('.choice.recommended').trigger('click')
    await flushPromises()
    expect(novel.volumes).toHaveLength(2)
    expect(novel.volumes.map(volume => volume.title)).toEqual(['完整一', '完整二'])
    expect(planningFailures.get(novel.id)?.[0]?.text).toContain('已保留写好的 2 卷')
    expect(planningFailures.get(novel.id)?.[0]?.text).not.toContain('现在的分卷没有变')
  })

  it('整书分卷截断且原来有分卷时先保留失败记录再替换', async () => {
    const { novel } = setup()
    vi.mocked(callAI).mockResolvedValueOnce({ content: truncatedVolumeResult, finishReason: 'length' } as never)
    await button('AI 重新规划全部').trigger('click')
    await flushPromises()
    expect(novel.volumes.map(volume => volume.title)).toEqual(['卷0', '卷1'])
    expect(planningFailures.get(novel.id)?.[0]?.volumes).toHaveLength(2)
    await button('用写好的 2 卷替换现在的分卷').trigger('click')
    await flushPromises()
    expect(novel.volumes.map(volume => volume.title)).toEqual(['完整一', '完整二'])
  })

  it('单卷重写使用模型上限并在离开页面后保存结果', async () => {
    const { novel, model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 7777 } as never)
    let release!: (value: never) => void
    vi.mocked(callAI).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await button('AI 重写本卷').trigger('click')
    expect(vi.mocked(callAI).mock.calls[0][0]).toEqual(expect.objectContaining({ taskName: '重写本卷', maxTokens: 7777 }))
    wrapper.unmount()
    wrapper = shallowMount(VolumeOutline, { global: { renderStubDefaultSlot: true } })
    release({ content: JSON.stringify({ title: '重写后', summary: '新的概要' }), finishReason: 'stop' } as never)
    await flushPromises()
    expect(novel.volumes[0].title).toBe('重写后')
    expect(volumeRewriteRuns.has(novel.id)).toBe(false)
  })

  it('停止单卷重写时保持原卷且不记失败', async () => {
    const { novel, model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 7777 } as never)
    const before = JSON.stringify(novel.volumes[0])
    vi.mocked(callAI).mockImplementationOnce((opts: any) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason))
    }))
    await button('AI 重写本卷').trigger('click')
    await flushPromises()
    await button('停止重写').trigger('click')
    await flushPromises()
    expect(JSON.stringify(novel.volumes[0])).toBe(before)
    expect(planningFailures.get(novel.id)).toBeUndefined()
    expect(volumeRewriteRuns.has(novel.id)).toBe(false)
  })

  it('整体替换分卷后旧建议不计入状态', async () => {
    const { novel } = setup()
    chapterPlanSuggestions.set(novel.id, [{
      id: 'old-suggestion',
      volumeId: 'volume-0',
      checked: true,
      sourceVersion: 'old',
      draft: {} as never,
    }])
    const replacement = novel.volumes.map((volume, index) => ({ ...volume, id: `replacement-${index}`, title: `替换${index}`, volumeIndex: index }))
    planningFailures.set(novel.id, [{ kind: 'volumes', text: '失败', volumes: replacement }])
    await (wrapper.vm as any).useFailedVolumes()
    await flushPromises()
    const states = wrapper.emitted('state-change') || []
    const state = states[states.length - 1]?.[0] as { pendingSuggestionsCount: number }
    expect(state.pendingSuggestionsCount).toBe(0)
  })

  it('章纲生成期间重新规划和重写本卷都不发请求', async () => {
    const { model } = setup()
    model.mockReturnValue({ id: 'test', modelName: 'test', maxTokens: 6000 } as never)
    vi.mocked(callAI).mockImplementationOnce((opts: any) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason))
    }))
    await button('AI 生成本卷章纲').trigger('click')
    await flushPromises()
    await button('AI 重新规划全部').trigger('click')
    await button('AI 重写本卷').trigger('click')
    expect(callAI).toHaveBeenCalledTimes(1)
    await button('停止并保留写好的').trigger('click')
    await flushPromises()
  })
})
