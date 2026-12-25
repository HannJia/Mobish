// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, ref, type ComponentOptions, type ComponentPublicInstance, type Ref } from 'vue'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useNovelStore } from '@/stores/novel'
import { useConfigStore, type ModelConfig } from '@/stores/config'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import * as aiService from '@/services/ai'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { revisionSegments } from '@/services/styleLearning'
import type { useChapterSession } from './useChapterSession'
import type { useChapterAi } from './useChapterAi'
import type { ChapterWorkflow } from '../selectors/chapterWorkflow'
import type { CandidateChange, ReviewFinding } from '@/types/reconstruction'
import type { Chapter, ChapterRevision } from '@/types/novel'
import WriteView from './WriteView.vue'

const state = vi.hoisted(() => ({ session: {} as ReturnType<typeof useChapterSession>, ai: {} as ReturnType<typeof useChapterAi> }))
vi.mock('./useChapterSession', () => ({ useChapterSession: () => state.session }))
vi.mock('./useChapterAi', () => ({ useChapterAi: () => state.ai }))
const copyText = vi.hoisted(() => vi.fn())
vi.mock('@/utils/clipboard', () => ({ copyText }))
vi.mock('@/composables/useWritingAdvisor', () => ({ useWritingAdvisor: () => ({
  error: ref(''), analyzing: ref(false), stale: ref(false), result: ref(null), lastMode: ref('scene'), analyzingModes: ref([]),
  analyze: vi.fn(), stop: vi.fn(), clear: vi.fn(), getSuggestionSourceVersion: vi.fn(),
}) }))

const revealRange = vi.fn()
const replaceText = vi.fn()
const EditorDouble = defineComponent({
  props: ['modelValue', 'marks', 'readonly'], emits: ['selection', 'scroll', 'layout', 'ready', 'mark-click', 'update:modelValue', 'compositionstart', 'compositionend'],
  setup(_props, { expose }) {
    expose({ getSelectionOffsets: () => ({ start: 0, end: 3 }), revealRange, replaceText, coordsAtOffset: () => ({ top: 250, bottom: 286, left: 200 }) })
    return {}
  },
  template: '<div class="editor-double"><div class="editor-content">{{ modelValue }}</div><slot /></div>',
})

let pinia: ReturnType<typeof createPinia>, wrapper: ReturnType<typeof mount>
let currentChapter: ReturnType<typeof useNovelStore>['novels'][number]['chapters'][number]

function button(text: string) {
  const found = wrapper.findAll('button').find(item => item.text() === text)
  if (found) return found
  const teleported = [...document.querySelectorAll<HTMLButtonElement>('#v3-status button, #v3-tools button')]
    .find(item => item.textContent?.trim() === text)
  if (teleported) {
    return {
      text: () => teleported.textContent?.trim() || '',
      attributes: (name: string) => teleported.getAttribute(name) ?? undefined,
      trigger: async (event: string) => {
        if (event === 'click') teleported.click()
        else teleported.dispatchEvent(new Event(event, { bubbles: true }))
        await flushPromises()
      },
    }
  }
  throw new Error('按钮不存在：' + text)
}
/** 顶栏「完成本章」弹层里的第 n 步按钮（1 全章审校、2 处理审校意见、3 定稿核对）。 */
function finishStep(n: number) {
  return { trigger: async () => {
    document.querySelector<HTMLButtonElement>('#v3-tools .finish-btn')!.click()
    await flushPromises()
    document.querySelector<HTMLButtonElement>(`#v3-tools .finish-steps li:nth-child(${n}) .m-btn`)!.click()
    await flushPromises()
  } }
}
async function mountDesk(query: Record<string, string> = {}, mixins: ComponentOptions[] = []) {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/write/:novelId/:chapterId', component: WriteView },
    { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
  ] })
  await router.push({ path: `/write/${state.session.novel.value!.id}/${currentChapter.id}`, query })
  wrapper = mount(defineComponent({ template: '<router-view />' }), { attachTo: document.body, global: { plugins: [pinia, router], mixins, stubs: {
    PlainTextEditor: EditorDouble, WriteRecoveryNotice: true, ImportSummaryBar: true, ChapterTimePanel: true, CharacterAvatar: true,
    BookChat: true, WritingAdvisorSidebar: true, StoryCandidateEditor: true, EventCausalityPanel: true,
  } } })
  await flushPromises()
  return router
}

beforeEach(() => {
  localStorage.removeItem("mojian-style-ignored-terms-v1")
  document.body.innerHTML = ['v3-crumb', 'v3-lifecycle', 'v3-tools', 'v3-view-tools', 'v3-status'].map(id => `<div id="${id}"></div>`).join('')
  localStorage.removeItem('mojian-v3-writing-typography')
  revealRange.mockReset().mockReturnValue(true)
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1440)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  pinia = createPinia(); setActivePinia(pinia)
  const novels = useNovelStore()
  const novel = novels.addNovel({ workingTitle: '合成渡口', genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
    settings: novels.defaultSettings(), writingStyle: novels.defaultWritingStyle() })
  novel.volumes.push({ id: 'v1', volumeIndex: 0, title: '灯起', theme: '', summary: '', keyTurningPoints: '', characterChanges: '', estimatedChapters: 2, estimatedWordCount: 1 })
  currentChapter = novels.addChapter(novel.id, { title: '雨夜', content: '林澈推门进来。灯还亮着。\n他没有拆信。'.repeat(12) })!
  currentChapter.status = 'completed'
  const content = ref(currentChapter.content)
  const workflow = ref<ChapterWorkflow>({ status: 'ready_to_finalize', locked: false, saved: true,
    reviewCurrent: true,
    coverage: { completed: 2, total: 2, covered: content.value.length, chars: content.value.length }, blockers: [], openFindings: [], pendingCandidates: [],
    gate: [{ key: 'review', label: '全章审校', state: 'ok', detail: '当前正文已审校通过' }], primary: 'finalize' })
  state.session = { novel: ref(novel), chapter: ref(currentChapter), title: ref(currentChapter.title), content,
    loading: ref(false), loadError: ref(''), saveError: ref(''), saving: ref(false), stale: ref(false),
    saved: computed(() => content.value === currentChapter.content),
    stableContent: computed(() => content.value),
    contentVersion: computed(() => buildAnalysisSourceVersionId(content.value)), contextVersion: ref('ctx'), reviewSourceVersion: ref('review-source'),
    reviewSignature: ref('signature'), findings: ref([]), candidates: ref([]), latestReview: ref(undefined),
    storyTime: ref({ known: true, startDay: 0, endDay: 1, elapsedDays: 1 }), workflow, drafts: ref([]), pendingRevision: ref(undefined), hasPlan: ref(false),
    saveNow: vi.fn().mockResolvedValue(true), saveTitle: vi.fn(), beginComposition: vi.fn(), endComposition: vi.fn(), restoreDraft: vi.fn(), discardDraft: vi.fn(), restoreVersion: vi.fn(),
    refreshRevision: vi.fn(), acceptRevision: vi.fn().mockResolvedValue(true), rejectRevision: vi.fn().mockResolvedValue(true), markChanged: vi.fn(),
  } as unknown as ReturnType<typeof useChapterSession>
  state.ai = { reviewBusy: ref(false), selectionBusy: ref(false), completeBusy: ref(false), statusText: ref(''), error: ref(''),
    reviewReport: ref(''), reviewCoverage: ref(undefined), lastSelection: ref(null), backgroundTasks: ref([]), currentMarks: ref([]),
    generateSelection: vi.fn(), reviewChapter: vi.fn(), completeChapter: vi.fn(), finalizeChapter: vi.fn(),
    acceptCandidate: vi.fn(), rejectCandidate: vi.fn(), deferCandidate: vi.fn(), resolveFinding: vi.fn(),
  } as unknown as ReturnType<typeof useChapterAi>
})
afterEach(() => { wrapper?.unmount(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = '' })

describe('V3 写作台原型交互', () => {
  it('把正文编辑器的组合输入边界传给章节会话', async () => {
    await mountDesk()
    const editor = wrapper.findComponent(EditorDouble)
    editor.vm.$emit('compositionstart')
    editor.vm.$emit('compositionend')
    expect(state.session.beginComposition).toHaveBeenCalledOnce()
    expect(state.session.endComposition).toHaveBeenCalledOnce()
  })

  it('hides the internal review schema version in the writing desk', async () => {
    await mountDesk()
    await button('审校').trigger('click')
    expect(wrapper.get('.desk-side').text()).toContain('全章审校')
    expect(wrapper.get('.desk-side').text()).not.toContain('review-v')
  })

  it('本章没有细纲时默认打开对话，没有批注时不预留空批注栏', async () => {
    await mountDesk()
    expect(wrapper.findAll('.desk-tabs button').map(tab => tab.text())).toEqual(['细纲', '对话', '角色', '记忆', '候选', '审校'])
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('对话')
    expect(wrapper.get('.desk-tabs button.on').attributes('aria-selected')).toBe('true')
    expect(wrapper.get('.paper').classes()).not.toContain('with-margins')
    expect(wrapper.find('.paper-margins').exists()).toBe(false)
    expect(wrapper.find('.paper-mnote').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('正文以纯文本保存，页边批注与浮签不属于正式稿。')
    await button('对话').trigger('click')
    expect(wrapper.find('.paper-margins').exists()).toBe(false)
    expect(state.ai.reviewChapter).not.toHaveBeenCalled()
    expect(state.ai.generateSelection).not.toHaveBeenCalled()
  })

  it('在稿纸右上角调整并保存正文排版，底栏不重复显示故事时间和计划视角', async () => {
    await mountDesk()
    const status = document.querySelector('#v3-status')!
    expect(status.textContent).not.toContain('故事时间')
    expect(status.textContent).not.toContain('计划视角')
    const trigger = document.querySelector<HTMLButtonElement>('.paper-tools [aria-label="正文排版"]')!
    trigger.click()
    await flushPromises()
    const panel = document.querySelector('[role="dialog"][aria-label="正文排版设置"]')!
    const changes = [
      ['write-font-size', '22', '--write-font-size: 22px'],
      ['write-paragraph-spacing', '1.3', '--write-paragraph-spacing: 1.3em'],
      ['write-letter-spacing', '0.08', '--write-letter-spacing: 0.08em'],
    ]
    for (const [id, value, expectedStyle] of changes) {
      const input = panel.querySelector<HTMLInputElement>(`#${id}`)!
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      expect(wrapper.get('.editor-host').attributes('style')).toContain(expectedStyle)
    }
    expect(localStorage.getItem('mojian-v3-writing-typography')).toContain('"fontSize":22')
    expect(localStorage.getItem('mojian-v3-writing-typography')).toContain('"paragraphSpacing":1.3')
    expect(localStorage.getItem('mojian-v3-writing-typography')).toContain('"letterSpacing":0.08')
  })

  it('正文排版里可以一键清理本章多余空行，经由编辑器改写以便撤销', async () => {
    replaceText.mockClear()
    ;(state.session.content as Ref<string>).value = '林澈推门进来。\n\n灯还亮着。\n\n\n\n他没有拆信。'
    await mountDesk()
    document.querySelector<HTMLButtonElement>('.paper-tools [aria-label="正文排版"]')!.click()
    await flushPromises()
    const tidy = [...document.querySelectorAll<HTMLButtonElement>('.write-type-tidy button')].find(item => item.textContent?.includes('清理本章多余空行'))!
    tidy.click()
    await flushPromises()
    expect(replaceText).toHaveBeenCalledWith('林澈推门进来。\n灯还亮着。\n\n他没有拆信。')
    ;(state.session.content as Ref<string>).value = '林澈推门进来。\n灯还亮着。'
    await flushPromises()
    tidy.click()
    expect(replaceText).toHaveBeenCalledOnce()
  })

  it('正文排版里可以按手机发布格式复制本章，编辑器正文不变', async () => {
    copyText.mockReset().mockResolvedValue(undefined)
    ;(state.session.content as Ref<string>).value = '林澈推门进来。\n灯还亮着。'
    await mountDesk()
    document.querySelector<HTMLButtonElement>('.paper-tools [aria-label="正文排版"]')!.click()
    await flushPromises()
    ;[...document.querySelectorAll<HTMLButtonElement>('.write-type-tidy button')].find(item => item.textContent?.includes('手机发布格式'))!.click()
    await flushPromises()
    expect(copyText).toHaveBeenCalledWith('　　林澈推门进来。\n\n　　灯还亮着。')
    expect(state.session.content.value).toBe('林澈推门进来。\n灯还亮着。')
  })

  it('稿纸区纯粹保留正文不嵌定稿检查卡，顶栏主笔左侧只留一个写着下一步的「完成本章」', async () => {
    await mountDesk()
    const editor = wrapper.getComponent(EditorDouble)
    const text = Array.from({ length: 80 }, (_, index) => `第${index + 1}段正文。`).join('\n')
    editor.vm.$emit('update:modelValue', text)
    await flushPromises()
    expect(editor.get('.editor-content').text()).toBe(text)
    expect(wrapper.find('.chapter-gate').exists()).toBe(false)
    const toolsText = document.querySelector('#v3-tools')?.textContent || ''
    // 刚改过正文、还没保存，下一步是审校
    expect(toolsText).toContain('完成本章下一步：审校')
    expect(toolsText).not.toContain('全章审校')
    expect(toolsText).not.toContain('定稿检查')
    expect(toolsText.indexOf('完成本章')).toBeLessThan(toolsText.indexOf('主笔'))
    expect(document.querySelector('#v3-status [aria-label="保存正文"]')?.textContent).toContain('正文未保存')
    expect(document.querySelector('#v3-status')?.textContent).not.toContain('字')

    editor.vm.$emit('selection', { start: 0, end: 3, text: text.slice(0, 3), rect: { left: 100, right: 200, top: 220, bottom: 250 } })
    await flushPromises()
    expect(wrapper.find('.selection-tools').exists()).toBe(true)
    await wrapper.get('.selection-toggle').trigger('click')
    expect(wrapper.get('.selection-tools').text()).toBe('展开选区工具')
    await wrapper.get('.selection-toggle').trigger('click')
    expect(wrapper.get('.selection-tools').text()).toContain('润色')
    expect(state.session.content.value).toBe(text)
    editor.vm.$emit('scroll')
    await flushPromises()
    expect(wrapper.find('.selection-tools').exists()).toBe(false)
    expect(wrapper.find('.chapter-gate').exists()).toBe(false)
  })

  it('开始审核才自动切到审校，审核完成后允许手动回到对话', async () => {
    await mountDesk()
    state.ai.reviewBusy.value = true
    await flushPromises()
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('审校')
    state.ai.reviewBusy.value = false
    await flushPromises()
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('审校')
    await button('对话').trigger('click')
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('对话')
    await finishStep(1).trigger()
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('审校')
    expect(state.ai.reviewChapter).toHaveBeenCalledOnce()
  })

  it('窄屏从定稿核对打开候选案头时收起目录，两个抽屉不会相互遮挡', async () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(540)
    ;(state.session.candidates as Ref<CandidateChange[]>).value = [{ id: 'c-narrow', novelId: state.session.novel.value!.id,
      chapterId: currentChapter.id, type: 'fact', status: 'proposed', proposedValue: '{"title":"灯仍亮着"}',
      evidence: [], createdAt: '', updatedAt: '' } as CandidateChange]
    await mountDesk()
    ;(document.querySelector('[aria-label="切换目录"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(wrapper.find('.tree-side').exists()).toBe(true)
    await finishStep(3).trigger()
    await button('去案头逐条核对').trigger('click')
    expect(wrapper.find('.tree-side').exists()).toBe(false)
    expect(wrapper.get('.desk-side').text()).toContain('灯仍亮着')
    ;(document.querySelector('[aria-label="切换目录"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(wrapper.find('.tree-side').exists()).toBe(true)
    expect(wrapper.find('.desk-side').isVisible()).toBe(false)
    ;(document.querySelector('[aria-label="切换案头"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(wrapper.find('.tree-side').exists()).toBe(false)
    expect(wrapper.find('.desk-side').isVisible()).toBe(true)
    expect(state.ai.acceptCandidate).not.toHaveBeenCalled()
  })
  it('从桌面缩到窄屏时保留案头并收起会覆盖它的目录', async () => {
    await mountDesk()
    expect(wrapper.find('.tree-side').exists()).toBe(true)
    expect(wrapper.find('.desk-side').isVisible()).toBe(true)
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(540)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.find('.tree-side').exists()).toBe(false)
    expect(wrapper.find('.desk-side').isVisible()).toBe(true)
  })
  it('展示真实卷章、生命周期与状态栏定稿入口，核对弹窗包含四项统计，专注退出后恢复案头', async () => {
    await mountDesk()
    expect(wrapper.get('.volume-head').text()).toContain('卷1 · 灯起')
    // 稿纸章头按原型把中文章号逐字展开；读屏文本仍是阿拉伯数字章号。
    expect(wrapper.get('.paper-kicker').text()).toMatch(/^第 [一二三四五六七八九十百零 ]+ 章$/)
    expect(wrapper.get('.paper-kicker').attributes('aria-label')).toMatch(/^第\d+章$/)
    expect(wrapper.get('.paper-stage').text()).toBe('可定稿')
    document.querySelector<HTMLButtonElement>('#v3-tools .finish-btn')!.click()
    await flushPromises()
    expect(document.querySelector('#v3-tools .finish-track .cur')?.textContent).toBe('可定稿')
    expect(document.querySelector('#v3-tools .finish-steps li.cur b')?.textContent).toBe('定稿核对')
    document.querySelector<HTMLButtonElement>('#v3-tools .finish-btn')!.click()
    await flushPromises()
    expect(wrapper.find('.chapter-gate').exists()).toBe(false)
    await finishStep(3).trigger()
    expect(wrapper.get('.gate-stats').text()).toContain('2/2')
    await button('返回写作').trigger('click')
    ;(document.querySelector('[aria-label="切换专注模式"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(wrapper.find('.desk-side').isVisible()).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('.desk-side').isVisible()).toBe(true)
  })
  it('跨卷计划能直达全书对应章纲，不建正文，不参与删除和定稿统计', async () => {
    const novel = state.session.novel.value!
    currentChapter.volumeIndex = 0
    novel.volumes.push({ ...novel.volumes[0], id: 'v2', volumeIndex: 1, title: '旧案', estimatedChapters: 1 })
    novel.chapterPlans = ['渡口', '归人', '回声'].map((title, index) => ({
      id: 'p' + index, horizon: 'next', title, objective: title, summary: '', beats: [],
      targetChapterStart: index, targetChapterEnd: index, relatedArcIds: [], relatedEventIds: [],
      status: 'planned', source: 'user', createdAt: '', updatedAt: '',
    }))
    const router = await mountDesk()
    expect(wrapper.get('.tree-guide').text()).toContain('全书连续编号')
    expect(wrapper.get('.tree-plan').text()).toBe('2归人计划')
    expect(wrapper.get('.tree-progress .m-num').text()).toBe('0 / 1')
    const second = wrapper.findAll('.volume-head')[1]
    expect(second.text()).toContain('1 条计划')
    await second.trigger('click')
    expect(wrapper.find('.tree-empty').exists()).toBe(false)
    expect(wrapper.findAll('.tree-del')).toHaveLength(1)
    expect(wrapper.findAll('.tree-plan')[1].text()).toBe('3回声计划')
    useNovelStore().addChapter(novel.id, { title: '归人', volumeIndex: 0 })
    await flushPromises()
    expect(wrapper.findAll('.tree-plan')).toHaveLength(1)
    expect(wrapper.get('.tree-plan').text()).toBe('3回声计划')
    await wrapper.get('.tree-plan').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({ path: '/plan/' + novel.id, query: { view: 'outlines', planChapter: '3' } })
    expect(novel.chapters).toHaveLength(2)
  })

  it('目录默认只展开当前章所在的卷，手动展开后保留', async () => {
    const novel = state.session.novel.value!
    novel.volumes.push({ id: 'v2', volumeIndex: 1, title: '旧河', theme: '', summary: '', keyTurningPoints: '', characterChanges: '', estimatedChapters: 1, estimatedWordCount: 1 })
    const other = useNovelStore().addChapter(novel.id, { title: '渡口', content: '另一卷的章' })!
    other.volumeIndex = 1
    const router = await mountDesk()
    let heads = wrapper.findAll('.volume-head')
    expect(heads).toHaveLength(2)
    expect(heads[0].attributes('aria-expanded')).toBe('true')
    expect(heads[1].attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.tree-item')).toHaveLength(1)
    // 跳到另一卷的章：新卷自动展开，上一卷因为是自动展开的、没被手动动过，随之收起。
    await router.push(`/write/${novel.id}/${other.id}`)
    await flushPromises()
    heads = wrapper.findAll('.volume-head')
    expect(heads[0].attributes('aria-expanded')).toBe('false')
    expect(heads[1].attributes('aria-expanded')).toBe('true')
    // 手动展开过的卷不会被自动收起。
    await heads[0].trigger('click')
    expect(wrapper.findAll('.tree-item')).toHaveLength(2)
    await router.push(`/write/${novel.id}/${currentChapter.id}`)
    await flushPromises()
    heads = wrapper.findAll('.volume-head')
    expect(heads[0].attributes('aria-expanded')).toBe('true')
    expect(heads[1].attributes('aria-expanded')).toBe('false')
  })

  it('等目录挂载并选中当前章才定位，同卷切章和重新展开会定位，打字不抢滚动', async () => {
    const novel = state.session.novel.value!
    const other = useNovelStore().addChapter(novel.id, { title: '渡口', content: '另一章', volumeIndex: 0 })!
    const active = state.session.chapter as Ref<Chapter> // 测试替身用可写的 ref 模拟异步载入
    const revealed: Element[] = []
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      if (this.matches('.tree-item')) revealed.push(this)
    })
    state.session.loading.value = true
    const router = await mountDesk()
    expect(wrapper.find('.chapter-tree').exists()).toBe(false)
    state.session.loading.value = false
    await flushPromises()
    expect(revealed).toEqual([wrapper.get('.tree-item.on').element])
    revealed.length = 0
    await router.push(`/write/${novel.id}/${other.id}`)
    await flushPromises()
    expect(revealed).toHaveLength(0)
    active.value = other
    await flushPromises()
    expect(revealed).toEqual([wrapper.get('.tree-item[aria-current="page"]').element])
    revealed.length = 0
    state.session.content.value += '改字'
    await flushPromises()
    const [directory, search] = wrapper.findAll('.tree-side .side-tabs button')
    await search.trigger('click')
    await directory.trigger('click')
    await flushPromises()
    expect(revealed).toHaveLength(0)
    await search.trigger('click')
    await router.push(`/write/${novel.id}/${currentChapter.id}`)
    active.value = currentChapter
    await flushPromises()
    expect(revealed).toHaveLength(0)
    await directory.trigger('click')
    await flushPromises()
    expect(revealed).toEqual([wrapper.get('.tree-item.on').element])
    revealed.length = 0
    const toggle = document.querySelector<HTMLButtonElement>('[aria-label="切换目录"]')!
    toggle.click(); await flushPromises()
    toggle.click(); await flushPromises()
    expect(revealed).toEqual([wrapper.get('.tree-item.on').element])
  })

  it('打字、改标题时目录本身和其余章节行都不重画，只重画正在写的那一行', async () => {
    const novels = useNovelStore()
    for (let index = 0; index < 40; index++) novels.addChapter(novels.novels[0].id, { title: `旧章${index}`, content: '旧章正文。', volumeIndex: 0 })
    const updates: string[] = []
    const counter: ComponentOptions = { beforeUpdate(this: ComponentPublicInstance) {
      const name = (this.$.type as { __name?: string }).__name
      if (name === 'WriteChapterTree') updates.push('目录')
      if (name === 'WriteChapterTreeRow') updates.push((this.$props as { chapter: Chapter }).chapter.id)
    } }
    await mountDesk({}, [counter])
    expect(wrapper.findAll('.tree-item')).toHaveLength(41)
    const current = wrapper.get('.tree-item.on')
    state.session.content.value += '新写的一句话。'
    await flushPromises()
    expect(current.get('.m-num').text()).toBe(state.session.content.value.replace(/\s/g, '').length.toLocaleString())
    expect(current.get('.tree-dot').classes()).toContain('work')
    state.session.title.value = '雨夜（改）'
    await flushPromises()
    expect(current.get('.tree-label').text()).toContain('雨夜（改）')
    expect(updates.length).toBeGreaterThan(0)
    expect(new Set(updates)).toEqual(new Set([currentChapter.id]))
  })
  it('收起侧栏再展开，作者手动展开的卷仍然展开', async () => {
    const novel = state.session.novel.value!
    novel.volumes.push({ id: 'v2', volumeIndex: 1, title: '旧河', theme: '', summary: '', keyTurningPoints: '', characterChanges: '', estimatedChapters: 1, estimatedWordCount: 1 })
    const other = useNovelStore().addChapter(novel.id, { title: '渡口', content: '另一卷的章' })!
    other.volumeIndex = 1
    await mountDesk()
    await wrapper.findAll('.volume-head')[1].trigger('click')
    expect(wrapper.findAll('.tree-item')).toHaveLength(2)
    const toggle = document.querySelector<HTMLButtonElement>('[aria-label="切换目录"]')!
    toggle.click(); await flushPromises()
    expect(wrapper.find('.chapter-tree').exists()).toBe(false)
    toggle.click(); await flushPromises()
    expect(wrapper.findAll('.volume-head').map(head => head.attributes('aria-expanded'))).toEqual(['true', 'true'])
    expect(wrapper.findAll('.tree-item')).toHaveLength(2)
  })

  it('写作模式切换只保存偏好，不自动请求模型', async () => {
    await mountDesk()
    const mode = [...document.querySelectorAll<HTMLButtonElement>('#v3-tools button')].find(item => item.textContent === '协作')!
    mode.click(); await flushPromises()
    expect(state.session.novel.value!.writingMode).toBe('ai')
    expect(state.ai.generateSelection).not.toHaveBeenCalled()
    expect(state.ai.completeChapter).not.toHaveBeenCalled()
  })
  it('自动保存、选区 AI、全章审校期间正文和标题仍可编辑，完成本章时才锁住', async () => {
    await mountDesk()
    const editor = () => wrapper.getComponent(EditorDouble).props('readonly')
    const titleInput = () => wrapper.get<HTMLInputElement>('input.chapter-title').element.readOnly
    for (const flag of [state.session.saving, state.ai.selectionBusy, state.ai.reviewBusy]) {
      flag.value = true; await flushPromises()
      expect(editor()).toBe(false)
      expect(titleInput()).toBe(false)
      flag.value = false
    }
    state.ai.completeBusy.value = true; await flushPromises()
    expect(editor()).toBe(true)
    expect(titleInput()).toBe(true)
    state.ai.completeBusy.value = false
  })
  it('本章有细纲时默认打开细纲；标题下入口打开细纲；点出场人物转到角色标签', async () => {
    const novel = state.session.novel.value!
    novel.characters.push({ id: 'p-lin', name: '林澈' } as typeof novel.characters[number])
    novel.chapterPlans = [{ id: 'plan-1', horizon: 'next', title: '雨夜拆信', objective: '', summary: '', beats: [],
      targetChapterStart: currentChapter.chapterIndex, targetChapterEnd: currentChapter.chapterIndex, relatedArcIds: [], relatedEventIds: [],
      status: 'planned', source: 'user', createdAt: '', updatedAt: '',
      outline: { plot: '林澈在灯下拆开那封信。', keyEvents: ['推门', '拆信'], endingState: '他决定连夜出城。', viewpointCharacterId: 'p-lin',
        castCharacterIds: [], mustHappen: [], withheldReveals: [] } }]
    await mountDesk()
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('细纲')
    expect(wrapper.get('#desk-panel-outline').text()).toContain('他决定连夜出城。')
    expect(wrapper.get('.outline-link').text()).toBe('本章细纲')
    await button('对话').trigger('click')
    await wrapper.get('.outline-link').trigger('click')
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('细纲')
    await wrapper.get('#desk-panel-outline .ol-person').trigger('click')
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('角色')
  })
  it('旧链接 ?tab=style 打开审校里的文风检查', async () => {
    await mountDesk({ tab: 'style' })
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('审校')
    expect(wrapper.get('.review-seg button[aria-pressed="true"]').text()).toBe('文风检查')
  })
  it('文风标签本地体检：列出命中、点一条定位原句，改写此处走选区候选，对白命中默认折叠', async () => {
    state.session.content.value = '她不由得低头。\n“我不禁想笑。”他说。'
    await mountDesk()
    await button('审校').trigger('click')
    await button('文风检查').trigger('click')
    expect(wrapper.get('.review-seg button[aria-pressed="true"]').text()).toBe('文风检查')
    await wrapper.findAll('button').find(item => item.text() === '本地体检')!.trigger('click')
    await flushPromises()
    const items = wrapper.findAll('.style-panel > .style-list li')
    expect(items.map(item => item.get('.style-quote').text())).toEqual([expect.stringContaining('「不由得」')])
    expect(wrapper.get('.style-dialogue summary').text()).toContain('对白里的命中 1 处')
    const editor = wrapper.getComponent(EditorDouble)
    expect((editor.props('marks') as Array<{ id: string }>).some(mark => mark.id.startsWith('style:'))).toBe(true)
    await items[0].get('.style-quote').trigger('click')
    await items[0].findAll('button').find(item => item.text() === '改写此处')!.trigger('click')
    await flushPromises()
    expect(state.ai.generateSelection).toHaveBeenCalledWith('rewrite', expect.any(String), { start: 1, end: 4 }, undefined)
    await items[0].findAll('button').find(item => item.text().startsWith('本书忽略'))!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.style-panel > .style-list li')).toHaveLength(0)
  })
  it('文风改稿后复检会显示对白占比的百分点变化', async () => {
    state.session.content.value = '他抬头看向门口。'
    await mountDesk({ tab: 'style' })
    await wrapper.findAll('button').find(item => item.text() === '本地体检')!.trigger('click')
    state.session.content.value = '他抬头看向门口。\n“我回来了。”她说。'
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '本地体检')!.trigger('click')
    expect(wrapper.get('.style-metric-change').text()).toContain('对白占比')
    expect(wrapper.get('.style-metric-change').text()).toContain('个百分点')
  })
  it('切换章节前先保存未保存正文', async () => {
    const novels = useNovelStore()
    const second = novels.addChapter(novels.novels[0].id, { title: '旧河', content: '第二章正文。' })!
    state.session.content.value += '\n未保存的正文。'
    const router = await mountDesk()
    const chapterButtons = wrapper.findAll('.tree-item')
    expect(chapterButtons).toHaveLength(2)
    await chapterButtons[1].trigger('click')
    await flushPromises()
    expect(state.session.saveNow).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.params.chapterId).toBe(second.id)
  })
  it('直接改变 chapterId 路由参数时也先保存未保存正文', async () => {
    const novels = useNovelStore()
    const second = novels.addChapter(novels.novels[0].id, { title: '参数切换', content: '第二章正文。' })!
    state.session.content.value += '\n直接切换参数前的正文。'
    const router = await mountDesk()
    await router.push(`/write/${novels.novels[0].id}/${second.id}`)
    await flushPromises()
    expect(state.session.saveNow).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.params.chapterId).toBe(second.id)
  })
  it('离开写作台路由前自动保存未保存正文', async () => {
    state.session.content.value += '\n离开前仍未保存的正文。'
    const router = await mountDesk()
    await router.push('/settings')
    expect(state.session.saveNow).toHaveBeenCalledTimes(1)
  })
  it('离开写作台保存失败时等待确认，确认后才放弃未保存修改', async () => {
    state.session.content.value += '\n保存失败时仍未保存的正文。'
    vi.mocked(state.session.saveNow).mockRejectedValueOnce(new Error('磁盘写入失败'))
    const router = await mountDesk()
    const navigation = router.push('/settings')
    await flushPromises()
    const { dialogs, runDialogAction } = await import('../feedback')
    const dialog = dialogs[dialogs.length - 1]!
    expect(dialog.title).toBe('放弃未保存的修改？')
    expect(router.currentRoute.value.path).toContain('/write/')
    await runDialogAction(dialog.id, 'positive')
    await navigation
    expect(router.currentRoute.value.path).toBe('/settings')
  })
  it('空白作品没有章节时显示创建第一章入口，不显示虚假的第一章面包屑', async () => {
    const novel = state.session.novel.value!
    novel.chapters.splice(0)
    ;(state.session.chapter as Ref<Chapter | undefined>).value = undefined
    const router = await mountDesk()
    expect(wrapper.find('.crumb-b').exists()).toBe(false)
    expect(wrapper.get('.write-empty').text()).toContain('这部作品还没有章节')
    expect(wrapper.get('.write-empty').text()).toContain('新建第一章')
    await wrapper.get('.write-empty .m-btn.pri').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toContain('/write/')
  })
  it('目录悬停删除：先保存当前章，按删除预览确认，删掉正在写的章后换到下一章', async () => {
    const novels = useNovelStore()
    const novelId = novels.novels[0].id
    const second = novels.addChapter(novelId, { title: '旧河', content: '第二章正文。' })!
    state.session.content.value += '\n未保存的正文。'
    const preview = vi.spyOn(novels, 'previewChapterDeletion').mockReturnValue({ kind: 'middle', reviewItems: ['事件「夜访」原计划在被删的第 1 章，现在落在新的第 1 章，请核对'],
      deleted: [{ id: currentChapter.id, number: 1, title: '雨夜', wordCount: 300, hasOutline: true }], movedOutlineChapterCount: 1,
      outlineMoves: [{ before: [2, 2], after: [1, 1] }], changedRangePlans: [{ title: '旧火', before: [1, 3], after: [1, 2] }] })
    const baseline = { novelId } as ReturnType<typeof novels.captureChapterDeletionBaseline>
    vi.spyOn(novels, 'captureChapterDeletionBaseline').mockReturnValue(baseline)
    const remove = vi.spyOn(novels, 'deleteChapter').mockResolvedValue(true)
    const router = await mountDesk()
    const { dialogs, runDialogAction } = await import('../feedback')
    const del = wrapper.findAll('.tree-del').find(item => item.attributes('aria-label') === `删除第 ${currentChapter.chapterIndex + 1} 章`)!
    await del.trigger('click'); await flushPromises()
    expect(state.session.saveNow).toHaveBeenCalledTimes(1)
    expect(preview).toHaveBeenCalledWith(novelId, currentChapter.id)
    const dialog = dialogs[dialogs.length - 1]!
    expect(dialog.title).toBe('删除章节')
    expect(dialog.content).toContain('这一章的细纲会一起归档')
    expect(dialog.content).toContain('第 2 章 → 第 1 章')
    expect(dialog.content).toContain('跨章规划「旧火」：第 1–3 章 → 第 1–2 章')
    expect(dialog.content).toContain('· 事件「夜访」')
    await runDialogAction(dialog.id, 'positive'); await flushPromises()
    expect(remove).toHaveBeenCalledWith(novelId, currentChapter.id, baseline)
    expect(router.currentRoute.value.params.chapterId).toBe(second.id)
  })
  it('目录右键菜单可删除；仍被阻止时只说明原因，不进入删除', async () => {
    const novels = useNovelStore()
    novels.addChapter(novels.novels[0].id, { title: '旧河', content: '第二章正文。' })
    vi.spyOn(novels, 'previewChapterDeletion').mockReturnValue({ kind: 'tail', deleted: [], movedOutlineChapterCount: 0, outlineMoves: [],
      changedRangePlans: [], reviewItems: [], blockingReason: '删除会移除或调整已锁定的章节，请先解锁。' })
    const remove = vi.spyOn(novels, 'deleteChapter')
    await mountDesk()
    const { dialogs } = await import('../feedback')
    await wrapper.findAll('.tree-row')[1].trigger('contextmenu', { clientX: 40, clientY: 200 })
    expect(wrapper.findAll('.tree-menu [role="menuitem"]').map(item => item.text())).toEqual(['打开', '删除本章…'])
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await flushPromises()
    expect(wrapper.find('.tree-menu').exists()).toBe(false)
    await wrapper.findAll('.tree-row')[1].trigger('contextmenu', { clientX: 40, clientY: 200 })
    await wrapper.find('.tree-menu .danger').trigger('click'); await flushPromises()
    expect(wrapper.find('.tree-menu').exists()).toBe(false)
    expect(dialogs[dialogs.length - 1]).toMatchObject({ title: '暂时不能删除这一章', content: '删除会移除或调整已锁定的章节，请先解锁。', positiveText: '知道了' })
    expect(remove).not.toHaveBeenCalled()
  })
  it('标题失焦触发的保存进行中点目录，等保存完成后照常换到所点的章节', async () => {
    const novels = useNovelStore()
    const second = novels.addChapter(novels.novels[0].id, { title: '旧河', content: '第二章正文。' })!
    state.session.content.value += '刚写的一句。'
    const router = await mountDesk()
    let finish!: (value: boolean) => void
    state.session.saving.value = true
    vi.mocked(state.session.saveNow).mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
    await wrapper.findAll('.tree-item')[1].trigger('click')
    await flushPromises()
    expect(state.session.saveNow).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.params.chapterId).toBe(currentChapter.id)
    const pending = wrapper.findAll('.tree-item')[1]
    expect(pending.attributes('aria-busy')).toBe('true')
    expect(pending.get('.tree-pending').text()).toBe('正在保存…')
    state.session.saving.value = false
    finish(true)
    await flushPromises()
    expect(router.currentRoute.value.params.chapterId).toBe(second.id)
    expect(wrapper.find('.tree-pending').exists()).toBe(false)
    expect(wrapper.findAll('.tree-item')[1].attributes('aria-busy')).toBeUndefined()
  })
  it('页边批注不随案头标签消失；正文改动后旧批注按引文淡色保留、只能重审后标记', async () => {
    const finding: ReviewFinding = { id: 'f1', chapterId: currentChapter.id, type: 'knowledge', severity: 'blocker', title: '核对知情', explanation: '尚未拆信。',
      quotedText: '灯还亮着。', startOffset: 1, endOffset: 7, evidence: [], status: 'open', blocksFinalization: true, sourceVersionId: state.session.contentVersion.value }
    ;(state.session.findings as Ref<ReviewFinding[]>).value = [finding]
    await mountDesk()
    expect(wrapper.get('.paper').classes()).toContain('with-margins')
    expect(wrapper.findAll('.margin-note')).toHaveLength(1)
    await wrapper.get('.margin-note').trigger('click')
    expect(revealRange).toHaveBeenCalledWith(7, 12, { focus: false })
    await button('记忆').trigger('click')
    expect(wrapper.findAll('.margin-note')).toHaveLength(1)
    state.session.workflow.value!.reviewCurrent = false
    await flushPromises()
    revealRange.mockClear()
    expect(wrapper.findAll('.margin-note')).toHaveLength(1)
    expect(wrapper.get('.margin-note').classes()).toContain('stale')
    await wrapper.get('#desk-tab-review').trigger('click')
    await wrapper.get('.finding').trigger('click')
    expect(revealRange).toHaveBeenCalledWith(7, 12, { focus: false })
    expect(wrapper.get('.finding').text()).toContain('需复核')
    expect(wrapper.findAll('button').some(item => item.text() === '已处理')).toBe(false)
    expect(wrapper.findAll('.finding .m-btn.pri').map(item => item.text())).toEqual(['重审本章'])
    await wrapper.get('.stale-actions .m-btn').trigger('click')
    expect(state.ai.reviewChapter).toHaveBeenCalledOnce()
  })
  it('引文所在段落已改的旧批注不进页边，只在案头列为待重审', async () => {
    ;(state.session.findings as Ref<ReviewFinding[]>).value = [{ id: 'f-gone', chapterId: currentChapter.id, type: 'plot', severity: 'warning', title: '情节跳跃',
      explanation: '', quotedText: '已经被作者删掉的一句话', startOffset: 1, endOffset: 7, evidence: [], status: 'open', blocksFinalization: false, sourceVersionId: 'old-version' } as ReviewFinding]
    await mountDesk({ tab: 'review' })
    expect(wrapper.find('.paper-margins').exists()).toBe(false)
    expect(wrapper.get('.finding').text()).toContain('原文位置已变化')
    expect(wrapper.findAll('.finding .m-btn.pri').map(item => item.text())).toEqual(['重审本章'])
  })
  it('从审校中心跳入时打开审校并定位到指定批注', async () => {
    ;(state.session.findings as Ref<ReviewFinding[]>).value = [
      { id: 'f0', chapterId: currentChapter.id, type: 'style', severity: 'suggestion', title: '另一条', explanation: '', quotedText: '他没有拆信。',
        evidence: [], status: 'open', blocksFinalization: false, sourceVersionId: state.session.contentVersion.value } as ReviewFinding,
      { id: 'f1', chapterId: currentChapter.id, type: 'knowledge', severity: 'blocker', title: '核对知情', explanation: '尚未拆信。', quotedText: '灯还亮着。',
        startOffset: 7, endOffset: 12, evidence: [], status: 'open', blocksFinalization: false, sourceVersionId: state.session.contentVersion.value } as ReviewFinding,
    ]
    await mountDesk({ tab: 'review', finding: 'f1' })
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('审校2')
    expect(revealRange).toHaveBeenCalledWith(7, 12, { focus: false })
    expect(wrapper.get('[data-finding="f1"]').classes()).toContain('on')
  })
  it('外部证据定位等待正文和编辑器就绪，失败的早期尝试不消费定位请求', async () => {
    state.session.loading.value = true
    const query = { evidenceVersion: state.session.contentVersion.value, evidenceStart: '7', evidenceEnd: '12' }
    await mountDesk(query)
    expect(revealRange).not.toHaveBeenCalled()
    revealRange.mockReturnValueOnce(false)
    state.session.loading.value = false; await flushPromises()
    expect(revealRange).toHaveBeenCalledWith(7, 12)
    wrapper.getComponent(EditorDouble).vm.$emit('ready'); await flushPromises()
    expect(revealRange).toHaveBeenCalledTimes(2)
    wrapper.getComponent(EditorDouble).vm.$emit('ready'); await flushPromises()
    expect(revealRange).toHaveBeenCalledTimes(2)
    expect(state.session.content.value).toBe(currentChapter.content)
    expect(state.session.saveNow).not.toHaveBeenCalled()
  })
  it('外部证据签名过期或范围越界时不定位，重新进入有效链接仍可定位', async () => {
    const router = await mountDesk({ evidenceVersion: '旧正文版本', evidenceStart: '7', evidenceEnd: '12' })
    expect(revealRange).not.toHaveBeenCalled()
    await router.replace({ query: { evidenceVersion: state.session.contentVersion.value, evidenceStart: '7', evidenceEnd: String(state.session.content.value.length + 1) } })
    await flushPromises(); expect(revealRange).not.toHaveBeenCalled()
    const query = { evidenceVersion: state.session.contentVersion.value, evidenceStart: '7', evidenceEnd: '12' }
    await router.replace({ query }); await flushPromises()
    expect(revealRange).toHaveBeenCalledTimes(1)
    await router.replace({ query: {} }); await flushPromises()
    await router.replace({ query }); await flushPromises()
    expect(revealRange).toHaveBeenCalledTimes(2)
  })
  it('选区工具条不改正文，滚动或 Escape 后收起', async () => {
    await mountDesk()
    const original = state.session.content.value
    wrapper.getComponent(EditorDouble).vm.$emit('selection', { start: 0, end: 3, text: original.slice(0, 3), rect: { left: 100, right: 200, top: 220, bottom: 250 } })
    await flushPromises()
    expect(wrapper.get('[aria-label="选区 AI 操作"]').text()).toContain('润色')
    expect(state.session.content.value).toBe(original)
    await wrapper.get('.write-main').trigger('scroll')
    expect(wrapper.find('.selection-tools').exists()).toBe(false)
    expect(state.ai.generateSelection).not.toHaveBeenCalled()
  })
  it('选文提炼、编辑后试写，只有确认当前对照才保存规则', async () => {
    vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue({ modelName: 'fixture' } as ModelConfig)
    const request = vi.spyOn(aiService, 'callAI')
      .mockResolvedValueOnce({ content: JSON.stringify({ rules: '短句写动作。' }) })
      .mockResolvedValue({ content: JSON.stringify({ rewrite: '灯没熄。他把信放下。' }) })
    const save = vi.spyOn(useNovelStore(), 'updateSampleStyleRules').mockResolvedValue(true)
    await mountDesk()
    const original = state.session.content.value
    wrapper.getComponent(EditorDouble).vm.$emit('selection', { start: 0, end: 7, text: original.slice(0, 7),
      rect: { left: 100, right: 200, top: 220, bottom: 250 } })
    await flushPromises()
    await button('提炼写法').trigger('click')
    await button('AI 提炼规则').trigger('click')
    await flushPromises()
    const fields = wrapper.get('[role="dialog"]').findAll('textarea')
    expect(fields[0].element.value).toBe('短句写动作。')
    await fields[0].setValue('先写动作，再写感受。')
    await fields[1].setValue('灯还亮着。他放下了信。')
    await button('生成对照预览').trigger('click')
    await flushPromises()
    expect(wrapper.get('[aria-label="原文和试写对照"]').text()).toContain('灯没熄。他把信放下。')
    expect(save).not.toHaveBeenCalled()
    await fields[0].setValue('动作和感受分开写。')
    expect(button('确认应用写法').attributes('disabled')).toBeDefined()
    await button('生成对照预览').trigger('click')
    await flushPromises()
    await button('确认应用写法').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledExactlyOnceWith(state.session.novel.value!.id, '动作和感受分开写。', '')
    expect(request).toHaveBeenCalledTimes(3)
    expect(state.session.content.value).toBe(original)
  })
  it('正文浮签直接显示在页边，可暂存；拒绝只调用拒绝事务；上下文过期后禁止采纳', async () => {
    const original = state.session.content.value
    ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = { id: 'r1', novelId: state.session.novel.value!.id, chapterId: currentChapter.id, baseContent: original,
      proposedContent: '新' + original.slice(1), source: 'ai', status: 'pending', diff: '', reason: '选区候选', createdAt: '', updatedAt: '',
      selection: { mode: 'rewrite', startOffset: 0, endOffset: 1, contextVersion: 'ctx' } }
    await mountDesk()
    expect(wrapper.get('.margin-slip').text()).toContain('未入正文')
    expect(state.session.content.value).toBe(original)
    await button('暂存').trigger('click')
    expect(wrapper.find('.margin-slip').exists()).toBe(false)
    await button('候选1').trigger('click')
    expect(wrapper.get('.revision-card').text()).toContain('已暂存')
    expect(wrapper.get('.revision-diff').text()).toContain('新')
    await button('放回页边').trigger('click')
    expect(wrapper.find('.margin-slip').exists()).toBe(true)
    ;(state.session.contextVersion as Ref<string>).value = 'changed'
    await flushPromises()
    expect(button('采纳入正文').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.margin-slip').exists()).toBe(false)
    await button('不用').trigger('click'); await flushPromises()
    expect(state.session.rejectRevision).toHaveBeenCalledWith('r1')
    expect(state.session.acceptRevision).not.toHaveBeenCalled()
    expect(state.session.content.value).toBe(original)
  })
  it('换一版先按原位置生成新候选，成功后才放弃旧版', async () => {
    const original = state.session.content.value
    const base = { novelId: state.session.novel.value!.id, chapterId: currentChapter.id, baseContent: original, source: 'ai' as const, status: 'pending' as const,
      diff: '', reason: '选区候选', createdAt: '', updatedAt: '', selection: { mode: 'polish' as const, startOffset: 0, endOffset: 2, contextVersion: 'ctx' } }
    ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = { ...base, id: 'r1', proposedContent: '新' + original.slice(1) }
    vi.mocked(state.ai.generateSelection).mockImplementationOnce(async () => {
      ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = { ...base, id: 'r2', proposedContent: '另' + original.slice(1) }
    })
    await mountDesk()
    await button('换一版').trigger('click'); await flushPromises()
    expect(state.ai.generateSelection).toHaveBeenCalledWith('polish', expect.stringContaining('不同'), { start: 0, end: 2 }, undefined)
    expect(state.session.rejectRevision).toHaveBeenCalledWith('r1', 'rerolled')
    expect(state.session.content.value).toBe(original)
  })
  it('整章修订有多处改动时逐处勾选，只采纳勾选的，其余保留原文', async () => {
    const original = state.session.content.value
    const lines = original.split('\n')
    const proposedLines = [...lines]
    proposedLines[0] = lines[0].replace('灯还亮着', '灯已经灭了')
    proposedLines[2] = lines[2].replace('他没有拆信', '他拆开了信')
    const proposed = proposedLines.join('\n')
    ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = { id: 'r1', novelId: state.session.novel.value!.id, chapterId: currentChapter.id,
      baseContent: original, proposedContent: proposed, source: 'ai', status: 'pending', diff: '', reason: '整章润色', createdAt: '', updatedAt: '' }
    await mountDesk()
    await wrapper.findAll('[role="tab"]').find(item => item.text().includes('候选'))!.trigger('click')
    const card = wrapper.get('.revision-card')
    expect(card.text()).toContain('共 2 处改动')
    expect(card.findAll('ins').map(item => item.text())).toEqual(['已经灭了', '拆开了'])
    const boxes = card.findAll('input[type="checkbox"]')
    expect(boxes).toHaveLength(2)
    await boxes[1].setValue(false)
    expect(card.text()).toContain('第 2 处：保留原文')
    await button('采纳勾选的 1 处').trigger('click'); await flushPromises()
    const [id, segment] = vi.mocked(state.session.acceptRevision).mock.calls[0]
    expect(id).toBe('r1')
    const row = state.session.pendingRevision.value!
    const { start, end } = revisionSegments(row)
    expect(row.proposedContent.slice(0, start) + segment + row.proposedContent.slice(end))
      .toBe([proposedLines[0], ...lines.slice(1)].join('\n'))
    await boxes[0].setValue(false)
    expect(button('采纳勾选的 0 处').attributes('disabled')).toBeDefined()
  })
  it('修订候选多于一条时可以全部不用，确认期间新生成的候选不受影响', async () => {
    const original = state.session.content.value
    const row = (id: string, start: number) => ({ id, novelId: state.session.novel.value!.id, chapterId: currentChapter.id, baseContent: original,
      source: 'ai' as const, status: 'pending' as const, diff: '', reason: '选区候选', createdAt: '', updatedAt: '',
      proposedContent: original.slice(0, start) + '改' + original.slice(start + 1),
      selection: { mode: 'polish' as const, startOffset: start, endOffset: start + 1, contextVersion: 'ctx' } })
    const rows = ref<ChapterRevision[]>([row('r1', 0), row('r2', 5)])
    ;(state.session as unknown as { pendingRevisions: Ref<ChapterRevision[]> }).pendingRevisions = rows
    await mountDesk()
    await wrapper.findAll('[role="tab"]').find(item => item.text().includes('候选'))!.trigger('click')
    await button('全部不用（2）').trigger('click')
    const { dialogs, runDialogAction } = await import('../feedback')
    const dialog = dialogs[dialogs.length - 1]
    expect(dialog.content).toContain('本章 2 条正文修订候选')
    rows.value = [...rows.value, row('r3', 9)]
    await runDialogAction(dialog.id, 'positive'); await flushPromises()
    expect(vi.mocked(state.session.rejectRevision).mock.calls.map(call => call[0])).toEqual(['r1', 'r2'])
    expect(state.session.content.value).toBe(original)
  })
  it('变更包写明采纳前要核对哪些后续章节，采纳后列出实际受影响的章节并可打开', async () => {
    const novels = useNovelStore(), workspace = useReconstructionWorkspaceStore(), novel = state.session.novel.value!
    const [second, third] = ['渡口', '回信'].map(title => novels.addChapter(novel.id, { title, content: title + '的正文。' })!)
    third.contentReviewSignature = 'reviewed'
    const original = state.session.content.value
    const row = { novelId: novel.id, chapterId: currentChapter.id, baseContent: original, source: 'ai' as const, diff: '', reason: '选区候选', createdAt: '', updatedAt: '2026-12-24T00:00:00.000Z' }
    ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = { ...row, id: 'r1', status: 'pending', proposedContent: '晨' + original.slice(1) }
    const history = ref<ChapterRevision[]>([{ ...row, id: 'r0', status: 'rejected', proposedContent: original + '。' }])
    ;(state.session as unknown as { revisionHistory: Ref<ChapterRevision[]> }).revisionHistory = history
    vi.mocked(state.session.acceptRevision).mockImplementation(async () => {
      workspace.impactReportsByNovel[novel.id] = [{ id: 'impact:revision:r1:now', novelId: novel.id, version: 1, createdAt: '', beforeVersion: 'a', afterVersion: 'b',
        changes: [], affected: [], mentions: [], reviewPolicy: 'changed-inputs', reviewChapterIds: [currentChapter.id, second.id] }]
      history.value = [...history.value, { ...row, id: 'r1', status: 'accepted', updatedAt: '2026-12-24T01:00:00.000Z', proposedContent: '晨' + original.slice(1) }]
      return true
    })
    const router = await mountDesk()
    await wrapper.get('#desk-tab-candidate').trigger('click')
    expect(wrapper.get('.revision-card').text()).toContain('采纳后会核对后面已审校的第 3 章')
    await button('采纳入正文').trigger('click'); await flushPromises()
    expect(state.ai.statusText.value).toContain('第 2 章的审校依据跟着变了')
    const open = wrapper.findAll('#desk-panel-candidate button').filter(item => /^第 \d+ 章/.test(item.text()))
    expect(open.map(item => item.text())).toEqual(['第 2 章'])
    await open[0].trigger('click'); await flushPromises()
    expect(router.currentRoute.value.path).toBe(`/write/${novel.id}/${second.id}`)
  })
  it('改后采纳：编辑框预填 AI 生成的片段，改好后按改后的文字采纳', async () => {
    const original = state.session.content.value
    const base = { novelId: state.session.novel.value!.id, chapterId: currentChapter.id, baseContent: original, source: 'ai' as const, status: 'pending' as const,
      diff: '', reason: '选区候选', createdAt: '', updatedAt: '', selection: { mode: 'polish' as const, startOffset: 0, endOffset: 2, contextVersion: 'ctx' } }
    ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = { ...base, id: 'r1', proposedContent: '晨雾' + original.slice(2) }
    await mountDesk()
    await wrapper.get('#desk-tab-candidate').trigger('click')
    await button('改后采纳').trigger('click')
    const box = wrapper.get('textarea[aria-label="修改候选文字后采纳"]')
    expect((box.element as HTMLTextAreaElement).value).toBe('晨雾')
    await box.setValue('薄雾')
    await button('采纳改后的文字').trigger('click'); await flushPromises()
    expect(state.session.acceptRevision).toHaveBeenCalledWith('r1', '薄雾')
    expect(wrapper.find('textarea[aria-label="修改候选文字后采纳"]').exists()).toBe(false)
  })
  it('已有修订候选时仍可对新选区生成候选，不切换案头标签', async () => {
    const original = state.session.content.value
    ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = { id: 'r1', novelId: state.session.novel.value!.id, chapterId: currentChapter.id, baseContent: original,
      proposedContent: '新' + original.slice(1), source: 'ai', status: 'pending', diff: '', reason: '选区候选', createdAt: '', updatedAt: '' }
    await mountDesk()
    wrapper.getComponent(EditorDouble).vm.$emit('selection', { start: 0, end: 3, text: original.slice(0, 3), rect: { left: 100, right: 200, top: 220, bottom: 250 } })
    await flushPromises()
    const polish = wrapper.get('[aria-label="选区 AI 操作"]').findAll('button').find(item => item.text() === '润色')!
    expect(polish.attributes('disabled')).toBeUndefined()
    await polish.trigger('click'); await flushPromises()
    expect(state.ai.generateSelection).toHaveBeenCalledWith('polish', '', { start: 0, end: 3 }, undefined)
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('对话')
  })
  it('选区可按需技能改写：只列本书启用的按需技能，点选后连同技能一起生成候选', async () => {
    const original = state.session.content.value
    await mountDesk()
    const select = async () => {
      wrapper.getComponent(EditorDouble).vm.$emit('selection', { start: 0, end: 3, text: original.slice(0, 3), rect: { left: 100, right: 200, top: 220, bottom: 250 } })
      await flushPromises()
    }
    await select()
    const tools = () => wrapper.get('[aria-label="选区 AI 操作"]')
    await tools().findAll('button').find(item => item.text() === '按技能改写')!.trigger('click')
    const picks = wrapper.get('[aria-label="按技能改写"]').findAll('button')
    expect(picks.map(item => item.text())).toEqual(['场景描写', '开篇定调', '场景转场', '对白打磨', '剧情逻辑核查', '去 AI 腔精修'])
    await picks[0].trigger('click'); await flushPromises()
    expect(state.ai.generateSelection).toHaveBeenCalledWith('rewrite', expect.stringContaining('场景描写'), { start: 0, end: 3 }, ['builtin-scene-detail'])

    useConfigStore().setBookSkill(state.session.novel.value!.id, 'builtin-scene-detail', false)
    for (const id of ['builtin-module-opening', 'builtin-module-transition', 'builtin-module-dialogue-polish', 'builtin-module-plot-logic', 'builtin-module-de-ai']) {
      useConfigStore().setBookSkill(state.session.novel.value!.id, id, false)
    }
    await select()
    expect(tools().findAll('button').some(item => item.text() === '按技能改写')).toBe(false)
  })
  it('选区语气微调只附加临时文学约束，并可重置', async () => {
    await mountDesk()
    const original = state.session.content.value
    const editor = wrapper.getComponent(EditorDouble)
    editor.vm.$emit('selection', { start: 0, end: 3, text: original.slice(0, 3), rect: { left: 100, right: 200, top: 220, bottom: 250 } })
    await flushPromises()
    const tools = () => wrapper.get('[aria-label="选区 AI 操作"]')
    await tools().findAll('button').find(item => item.text().startsWith('语气微调'))!.trigger('click')
    const tone = wrapper.get('[aria-label="语气微调"]')
    await tone.findAll('button').find(item => item.text() === '更自然口语')!.trigger('click')
    expect(tools().text()).toContain('语气微调 · 1')
    await tone.findAll('button').find(item => item.text() === '按微调改写')!.trigger('click')
    await flushPromises()
    expect(state.ai.generateSelection).toHaveBeenCalledWith('rewrite', expect.stringContaining('对白更自然口语'), { start: 0, end: 3 }, undefined)
    editor.vm.$emit('selection', { start: 0, end: 3, text: original.slice(0, 3), rect: { left: 100, right: 200, top: 220, bottom: 250 } })
    await flushPromises()
    await tools().findAll('button').find(item => item.text().startsWith('语气微调'))!.trigger('click')
    await wrapper.get('[aria-label="语气微调"]').findAll('button').find(item => item.text() === '重置')!.trigger('click')
    expect(tools().text()).not.toContain('语气微调 ·')
  })
  it('章标题下直达本章最新选区候选，暂存后仍可核对，处理后回到上一条', async () => {
    const original = state.session.content.value
    const row = (id: string, mode: 'rewrite' | 'polish'): ChapterRevision => ({
      id, chapterId: currentChapter.id, novelId: state.session.novel.value!.id, baseContent: original,
      proposedContent: '新' + original.slice(1), source: 'ai', status: 'pending', diff: '', createdAt: '', updatedAt: '',
      reason: '选区候选：' + mode, selection: { mode, startOffset: 0, endOffset: 1, contextVersion: 'ctx' },
    })
    const rows = ref<ChapterRevision[]>([row('older', 'rewrite')])
    ;(state.session as unknown as { pendingRevisions: Ref<ChapterRevision[]> }).pendingRevisions = rows
    await mountDesk()
    expect(wrapper.get('.revision-link').text()).toBe('查看改写候选')
    vi.mocked(state.ai.generateSelection).mockImplementationOnce(async () => { rows.value.unshift(row('new', 'polish')) })
    wrapper.getComponent(EditorDouble).vm.$emit('selection', { start: 0, end: 1, text: original[0], rect: { left: 100, right: 200, top: 80, bottom: 110 } })
    await flushPromises()
    await button('润色').trigger('click')
    await flushPromises()
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('对话')
    const slip = wrapper.findAll('.margin-slip').find(item => item.text().includes('润色候选'))!
    await slip.findAll('button').find(item => item.text() === '暂存')!.trigger('click')
    await button('查看润色候选').trigger('click')
    await flushPromises()
    const fresh = wrapper.get('[data-candidate="r:new"]')
    expect(document.activeElement).toBe(fresh.element)
    expect(fresh.text()).toContain('已暂存')
    expect(fresh.text()).not.toContain('polish')
    expect(state.session.content.value).toBe(original)
    expect(state.session.acceptRevision).not.toHaveBeenCalled()
    rows.value.shift()
    await flushPromises()
    await button('查看改写候选').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-candidate="r:older"]').element)
    rows.value = []
    await flushPromises()
    expect(wrapper.find('.revision-link').exists()).toBe(false)
  })
  it('选区候选锚点在视口外时自动滚入可视区，窄屏隐藏页边时自动切到候选标签', async () => {
    const original = state.session.content.value
    const makeRevision = (id: string) => ({
      id, novelId: state.session.novel.value!.id, chapterId: currentChapter.id, baseContent: original,
      proposedContent: original + '新增一句。', source: 'ai' as const, status: 'pending' as const,
      diff: '', reason: '选区候选', createdAt: '', updatedAt: '',
      selection: { mode: 'continue' as const, startOffset: original.length, endOffset: original.length, contextVersion: 'ctx' },
    })
    await mountDesk()
    // 1. Desktop width: anchor (top=250) is below viewport (top=0, bottom=200) -> auto reveals range while keeping 对话 tab
    const hostEl = wrapper.get('.editor-host').element as HTMLElement
    vi.spyOn(hostEl, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 200, left: 0, right: 600, width: 600, height: 200, x: 0, y: 0, toJSON: () => ({}),
    })
    vi.mocked(state.ai.generateSelection).mockImplementationOnce(async () => {
      ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = makeRevision('r-offscreen')
    })
    wrapper.getComponent(EditorDouble).vm.$emit('selection', { start: 0, end: 3, text: original.slice(0, 3), rect: { left: 100, right: 200, top: 80, bottom: 110 } })
    await flushPromises()
    await wrapper.get('[aria-label="选区 AI 操作"]').findAll('button').find(item => item.text() === '续写')!.trigger('click')
    await flushPromises()
    expect(revealRange).toHaveBeenCalledWith(original.length, original.length, { focus: false })
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('对话')

    // 2. Narrow viewport: .paper-margins hidden via display:none -> switches desk to 候选 tab
    const marginsEl = wrapper.get('.paper-margins').element as HTMLElement
    marginsEl.style.display = 'none'
    vi.mocked(state.ai.generateSelection).mockImplementationOnce(async () => {
      ;(state.session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = makeRevision('r-narrow')
    })
    wrapper.getComponent(EditorDouble).vm.$emit('selection', { start: 0, end: 3, text: original.slice(0, 3), rect: { left: 100, right: 200, top: 80, bottom: 110 } })
    await flushPromises()
    await wrapper.get('[aria-label="选区 AI 操作"]').findAll('button').find(item => item.text() === '续写')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('.desk-tabs button.on').text()).toContain('候选')
  })
  it('定稿核对不接受或驳回任何候选，待处理项阻止直接定稿', async () => {
    ;(state.session.candidates as Ref<CandidateChange[]>).value = [{ id: 'c1', novelId: state.session.novel.value!.id, chapterId: currentChapter.id, type: 'fact', status: 'proposed',
      proposedValue: '{"title":"灯仍亮着"}', evidence: [], createdAt: '', updatedAt: '' } as CandidateChange]
    state.session.workflow.value!.gate.push({ key: 'candidates', label: '故事变化候选', state: 'block', detail: '1 条待决定' })
    await mountDesk()
    await finishStep(3).trigger()
    expect(wrapper.get('[role="dialog"]').text()).toContain('灯仍亮着')
    expect(button('确认定稿').attributes('disabled')).toBeDefined()
    await button('返回写作').trigger('click')
    expect(state.ai.acceptCandidate).not.toHaveBeenCalled()
    expect(state.ai.rejectCandidate).not.toHaveBeenCalled()
    expect(state.ai.finalizeChapter).not.toHaveBeenCalled()
  })
  it('只有确认事务真正成功后才显示定稿印章，失败保留检查面板', async () => {
    vi.mocked(state.ai.finalizeChapter).mockRejectedValueOnce(new Error('来源已变化'))
    await mountDesk()
    await finishStep(3).trigger()
    expect(state.ai.finalizeChapter).not.toHaveBeenCalled()
    await button('确认定稿').trigger('click'); await flushPromises()
    expect(wrapper.find('.chapter-seal').exists()).toBe(false)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.get('.write-toast').text()).toContain('来源已变化')
    vi.mocked(state.ai.finalizeChapter).mockImplementationOnce(async () => { state.session.chapter.value!.status = 'finalized' })
    await button('确认定稿').trigger('click'); await flushPromises()
    expect(wrapper.get('.chapter-seal').text()).toBe('定稿')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })
  it('核对过程中依据变化时禁用提交，不消耗模型请求', async () => {
    await mountDesk()
    await finishStep(3).trigger()
    ;(state.session.reviewSourceVersion as Ref<string>).value = 'new-source'
    await flushPromises()
    expect(button('确认定稿').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[role="dialog"]').text()).toContain('关闭后重新核对')
    expect(state.ai.finalizeChapter).not.toHaveBeenCalled()
  })
  it('写作台支持切换手机阅读宽度预览并持久化设置', async () => {
    localStorage.removeItem('mojian-v3-writing-typography')
    await mountDesk()
    expect(wrapper.get('.paper').classes()).not.toContain('mobile-preview')
    document.querySelector<HTMLButtonElement>('.paper-tools [aria-label="手机预览"]')!.click()
    await flushPromises()
    expect(wrapper.get('.paper').classes()).toContain('mobile-preview')
    expect(wrapper.find('.mobile-preview-bar').exists()).toBe(true)
    expect(JSON.parse(localStorage.getItem('mojian-v3-writing-typography') || '{}').mobilePreview).toBe(true)
    await button('恢复常规稿纸').trigger('click')
    expect(wrapper.get('.paper').classes()).not.toContain('mobile-preview')
  })
})
