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
import { buildChapterReviewSourceVersion } from '@/services/chapterReviewIdentity'
import { createChapterSourceBinding } from '@/services/derivedSources'
import { revisionSegments } from '@/services/styleLearning'
import type { useChapterSession } from './useChapterSession'
import type { useChapterAi } from './useChapterAi'
import type { FindingBatch, FindingBatchItem } from './findingBatch'
import type { ChapterWorkflow } from '../selectors/chapterWorkflow'
import type { CandidateChange, ReviewFinding } from '@/types/reconstruction'
import type { Chapter, ChapterRevision } from '@/types/novel'
import WriteView from './WriteView.vue'
import { useMessage } from '../feedback'
import { chapterCompletionRuns, type ChapterCompletionRun } from './chapterCompletionRuns'
import { chapterReviewRunKey } from './chapterReviewRuns'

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
    reviewCurrent: true, storyOutdated: false,
    coverage: { completed: 2, total: 2, covered: content.value.length, chars: content.value.length }, blockers: [], openFindings: [], pendingCandidates: [],
    gate: [{ key: 'review', label: '全章审校', state: 'ok', detail: '当前正文已审校通过' }], primary: 'finalize' })
  state.session = { novel: ref(novel), chapter: ref(currentChapter), title: ref(currentChapter.title), content,
    loading: ref(false), loadError: ref(''), saveError: ref(''), saving: ref(false), stale: ref(false),
    saved: computed(() => content.value === currentChapter.content),
    stableContent: computed(() => content.value),
    contentVersion: computed(() => buildAnalysisSourceVersionId(content.value)), contextVersion: ref('ctx'), reviewSourceVersion: ref('review-source'),
    reviewSignature: ref('signature'), findings: ref([]), candidates: ref([]), latestReview: ref(undefined),
    storyTime: ref({ known: true, startDay: 0, endDay: 1, elapsedDays: 1 }), storyTimeWaiting: ref(undefined), workflow, drafts: ref([]), pendingRevision: ref(undefined), hasPlan: ref(false),
    saveNow: vi.fn().mockResolvedValue(true), saveTitle: vi.fn(), beginComposition: vi.fn(), endComposition: vi.fn(), restoreDraft: vi.fn(), discardDraft: vi.fn(), restoreVersion: vi.fn(),
    refreshRevision: vi.fn(), acceptRevision: vi.fn().mockResolvedValue(true), rejectRevision: vi.fn().mockResolvedValue(true), markChanged: vi.fn(),
  } as unknown as ReturnType<typeof useChapterSession>
  state.ai = { reviewBusy: ref(false), selectionBusy: ref(false), completeBusy: ref(false), statusText: ref(''), error: ref(''),
    reviewReport: ref(''), reviewCoverage: ref(undefined), reviewRun: ref(undefined), lastSelection: ref(null), backgroundTasks: ref([]), currentMarks: ref([]),
    endingIssue: ref(undefined), completionRun: computed(() => chapterCompletionRuns.get(chapterReviewRunKey(novel.id, currentChapter.id))), stopCompletion: vi.fn(),
    generateSelection: vi.fn(), reviewChapter: vi.fn(), completeChapter: vi.fn(), finalizeChapter: vi.fn(),
    acceptCandidate: vi.fn(), rejectCandidate: vi.fn(), deferCandidate: vi.fn(), resolveFinding: vi.fn(), reopenFinding: vi.fn(),
    findingBatch: ref(undefined), generateFindingBatch: vi.fn(), stopFindingBatch: vi.fn(), discardFindingBatch: vi.fn(), acceptFindingBatch: vi.fn(),
  } as unknown as ReturnType<typeof useChapterAi>
})
afterEach(() => { wrapper?.unmount(); chapterCompletionRuns.clear(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = '' })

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
    ;(state.ai.reviewBusy as Ref<boolean>).value = true
    await flushPromises()
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('审校')
    ;(state.ai.reviewBusy as Ref<boolean>).value = false
    await flushPromises()
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('审校')
    await button('对话').trigger('click')
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('对话')
    await finishStep(1).trigger()
    expect(wrapper.get('.desk-tabs button.on').text()).toBe('审校')
    expect(state.ai.reviewChapter).toHaveBeenCalledOnce()
  })

  it('定过稿又改了正文，下一步是重新审校，不催着处理定稿时留下的意见', async () => {
    const workflow = state.session.workflow as Ref<ChapterWorkflow>
    workflow.value = { ...workflow.value, status: 'drafting', reviewCurrent: false, primary: 'complete' }
    ;(state.session.storyTime as Ref<unknown>).value = { known: false, recordId: 'time-1' }
    ;(state.session.findings as Ref<unknown[]>).value = [{ id: 'f1', chapterId: currentChapter.id, status: 'open', severity: 'suggestion', category: '', explanation: '用词可以更准', evidence: [], quotedText: '' }]
    ;(state.session.latestReview as Ref<unknown>).value = { id: 'r1', status: 'approved', findings: [], candidateChanges: [] }
    await mountDesk()
    document.querySelector<HTMLButtonElement>('#v3-tools .finish-btn')!.click()
    await flushPromises()
    expect(document.querySelector('#v3-tools .finish-steps li.cur')!.textContent).toContain('重新审校')
    expect(document.querySelector('#v3-tools .finish-steps')!.textContent).toContain('正文或上一章的时间改过，故事时间要再确认一次')
    ;(state.session.latestReview as Ref<unknown>).value = { id: 'r1', status: 'needs_revision', findings: [], candidateChanges: [] }
    await flushPromises()
    expect(document.querySelector('#v3-tools .finish-steps li.cur b')!.textContent).toBe('处理审校意见')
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
    for (const flag of [state.session.saving, state.ai.selectionBusy, state.ai.reviewBusy] as Ref<boolean>[]) {
      flag.value = true; await flushPromises()
      expect(editor()).toBe(false)
      expect(titleInput()).toBe(false)
      flag.value = false
    }
    const completeBusy = state.ai.completeBusy as Ref<boolean>
    completeBusy.value = true; await flushPromises()
    expect(editor()).toBe(true)
    expect(titleInput()).toBe(true)
    completeBusy.value = false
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
  it('审校还没做完时可以点目录换到别的章', async () => {
    const novels = useNovelStore()
    const second = novels.addChapter(novels.novels[0].id, { title: '旧河', content: '第二章正文。' })!
    const router = await mountDesk({ tab: 'review' })
    let finish = () => {}
    vi.mocked(state.ai.reviewChapter).mockImplementation(() => {
      ;(state.ai.reviewBusy as Ref<boolean>).value = true
      return new Promise<string | undefined>(resolve => { finish = () => resolve(undefined) })
    })
    await wrapper.get('.review-summary button').trigger('click')
    await flushPromises()
    expect(wrapper.get('[aria-label="新建章节"]').attributes('disabled')).toBeUndefined()
    await wrapper.findAll('.tree-item')[1].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.params.chapterId).toBe(second.id)
    finish()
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
  it('采纳修改后各类型仍列出待处理的旧批注，筛选计数与列表一致，提示按整章统计', async () => {
    const before = '林澈推开开门。\n灯还亮着。\n他没拆信。\n灯还亮着。\n窗外下着雨雨。'
    currentChapter.content = before
    state.session.content.value = before
    const base: ReviewFinding = { id: 'fix', chapterId: currentChapter.id, type: 'style', severity: 'warning', title: '重复字',
      explanation: '', evidence: [], status: 'open', blocksFinalization: false, sourceVersionId: state.session.contentVersion.value }
    const findings = state.session.findings as Ref<ReviewFinding[]>
    findings.value = [
      { ...base, quotedText: '推开开', replacementText: '推开' },
      { ...base, id: 'carried', quotedText: '雨雨', replacementText: '雨' },
      { ...base, id: 'clue', type: 'foreshadowing', title: '核对伏笔', status: 'deferred', quotedText: '他没拆信。', startOffset: 14, endOffset: 19 },
      { ...base, id: 'repeat', type: 'plot', title: '灯光', severity: 'blocker', blocksFinalization: true, quotedText: '灯还亮着。', startOffset: 8, endOffset: 13 },
      { ...base, id: 'gone', type: 'character', title: '动作', severity: 'suggestion', quotedText: '林澈推开开门。' },
      { ...base, id: 'stale', type: 'foreshadowing', status: 'stale' },
    ]
    state.session.acceptReviewReplacement = vi.fn(async () => {
      currentChapter.content = before.replace('推开开', '推开')
      state.session.content.value = currentChapter.content
      state.session.workflow.value!.reviewCurrent = false
      findings.value[0].status = 'accepted'
      findings.value[1].sourceVersionId = state.session.contentVersion.value
      findings.value[1].carriedReviewVersion = state.session.reviewSourceVersion.value
      return true
    })
    await mountDesk({ tab: 'review' })
    const filter = (label: string) => wrapper.findAll('.review-filters button').find(item => item.text().startsWith(label))!
    await filter('警告').trigger('click')
    await wrapper.get('[data-finding="fix"] .pri').trigger('click')
    await button('采纳入正文').trigger('click'); await flushPromises()
    expect(state.ai.statusText.value).toBe('已采纳。还有 2 条批注可继续处理，2 条需要重审。定稿前请重审本章。')
    expect(filter('警告').classes()).toContain('on')
    expect(wrapper.get('[data-finding="carried"]').findAll('button').map(item => item.text())).toEqual(['采纳修改'])
    const expected = { 警告: ['carried', 'clue'], 阻塞: ['repeat'], 建议: ['gone'], 伏笔: ['clue'],
      待处理: ['carried', 'clue', 'repeat', 'gone'], 全部: ['fix', 'carried', 'clue', 'repeat', 'gone', 'stale'] }
    for (const [label, ids] of Object.entries(expected)) {
      expect(filter(label).get('.m-num').text()).toBe(String(ids.length))
      await filter(label).trigger('click')
      expect(wrapper.findAll('.finding').map(item => item.attributes('data-finding'))).toEqual(ids)
    }
    const clue = wrapper.get('[data-finding="clue"]')
    expect(clue.findAll('button').map(item => item.text())).toEqual(['修改候选', '重审本章'])
    expect(clue.findAll('.pri').map(item => item.text())).toEqual(['修改候选'])
    expect(clue.get('.stale-actions small').text()).toBe('正文改过了，先看看这条还成不成立，再生成修改候选。')
    await clue.get('.pri').trigger('click'); await flushPromises()
    expect(state.ai.generateSelection).toHaveBeenCalledWith('rewrite', '核对伏笔', { start: 13, end: 18 }, undefined)
  })
  it('必改问题要写明理由才能保留为有意设计，不提供「已处理」；其他批注可以不写理由', async () => {
    const base: ReviewFinding = { id: 'must', chapterId: currentChapter.id, type: 'plot', severity: 'blocker', title: '前后矛盾', explanation: '',
      evidence: [], status: 'open', blocksFinalization: true, sourceVersionId: state.session.contentVersion.value }
    ;(state.session.findings as Ref<ReviewFinding[]>).value = [base, { ...base, id: 'tip', severity: 'suggestion', title: '节奏', blocksFinalization: false }]
    await mountDesk({ tab: 'review' })
    const act = (id: string, label: string) => wrapper.get(`[data-finding="${id}"]`).findAll('button').find(item => item.text() === label)
    expect(act('must', '已处理')).toBeUndefined()
    expect(act('tip', '已处理')).toBeDefined()
    await act('tip', '有意设计')!.trigger('click')
    await button('确认保留').trigger('click'); await flushPromises()
    expect(state.ai.resolveFinding).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'tip' }), 'intentional', '')
    await act('must', '有意设计')!.trigger('click')
    expect(button('确认保留').attributes('disabled')).toBeDefined()
    await wrapper.get('.m-modal textarea').setValue(' 他在说谎 ')
    await button('确认保留').trigger('click'); await flushPromises()
    expect(state.ai.resolveFinding).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'must' }), 'intentional', '他在说谎')
    expect(wrapper.find('.m-modal').exists()).toBe(false)
  })
  it('保留为有意设计的批注写出理由，可以改回待处理', async () => {
    const kept: ReviewFinding = { id: 'kept', chapterId: currentChapter.id, type: 'plot', severity: 'blocker', title: '年份不对', explanation: '',
      evidence: [], status: 'intentional', authorNote: '他在说谎', blocksFinalization: true, sourceVersionId: state.session.contentVersion.value }
    ;(state.session.findings as Ref<ReviewFinding[]>).value = [kept]
    await mountDesk({ tab: 'review' })
    expect(wrapper.get('[data-finding="kept"]').text()).toContain('有意设计：他在说谎')
    await button('不保留了').trigger('click'); await flushPromises()
    expect(state.ai.reopenFinding).toHaveBeenCalledWith(expect.objectContaining({ id: 'kept' }))
  })
  it('核对窗口里就能填故事时间，填完接着核对；页脚只写还差的事', async () => {
    const time = state.session.storyTime as unknown as Ref<{ known: boolean; startDay?: number; endDay?: number; reason?: string }>
    time.value = { known: false, reason: '' }
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [
      { key: 'time', label: '故事时间', state: 'todo', detail: '完成前需确认本章经过的天数' },
      { key: 'summary', label: '章节总结', state: 'todo', detail: '完成本章时生成' }] })
    await mountDesk()
    await finishStep(3).trigger()
    const dialog = wrapper.get('.completion-overlay')
    expect(dialog.get('footer .l').text()).toBe('还差：填写故事时间')
    expect(button('确认完成本章').attributes('disabled')).toBeDefined()
    expect(dialog.findAll('.gate-row button').map(node => node.text())).toEqual(['去填'])
    const gate = state.session.workflow.value!.gate
    gate.push({ key: 'review', label: '全章审校', state: 'block', detail: '' }); await flushPromises()
    expect(dialog.get('footer .l').text()).toBe('还差：填写故事时间、处理审校意见')
    Object.assign(gate[2], { state: 'todo', detail: '完成本章时自动审校' })
    await dialog.get('.gate-row button').trigger('click')
    time.value = { known: true, startDay: 1, endDay: 1 }
    ;(state.session.reviewSourceVersion as Ref<string>).value = 'after-time'
    await flushPromises()
    expect(dialog.get('footer .l').text()).toBe('可以完成本章了，会先自动审校')
    expect(dialog.get('.gate-detail').text()).toContain('会先自动审校一遍')
    expect(dialog.find('.gate-stats .bad').exists()).toBe(false)
    gate.pop(); await flushPromises()
    expect(dialog.get('footer .l').text()).toBe('可以完成本章了')
  })
  it('填完故事时间后审校依据跟着变，不要求关掉窗口重新核对', async () => {
    const time = state.session.storyTime as unknown as Ref<{ known: boolean; reason?: string }>
    time.value = { known: false, reason: '' }
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [{ key: 'time', label: '故事时间', state: 'todo', detail: '' }] })
    await mountDesk()
    await finishStep(3).trigger()
    await wrapper.get('.gate-row button').trigger('click')
    const panel = wrapper.get('.completion-overlay').findComponent({ name: 'ChapterTimePanel' })
    time.value = { known: true }
    ;(state.session.reviewSourceVersion as Ref<string>).value = 'after-time'
    // 时间先存好、再通知窗口，中间窗口会重画一次。
    await flushPromises()
    panel.vm.$emit('saved'); await flushPromises()
    expect(wrapper.get('.completion-overlay').text()).not.toContain('关闭后重新核对')
    expect(button('确认完成本章').attributes('disabled')).toBeUndefined()
    // 完成本章时软件自己写总结、更新依据，不算作者改动，不催着重新核对。
    let stop!: (cause: Error) => void
    const key = chapterReviewRunKey(state.session.novel.value!.id, currentChapter.id), completeBusy = state.ai.completeBusy as Ref<boolean>
    vi.mocked(state.ai.completeChapter).mockImplementationOnce(() => {
      chapterCompletionRuns.set(key, { novelId: state.session.novel.value!.id, chapterId: currentChapter.id, status: 'running',
        steps: ['summary', 'review', 'save'], step: 'summary', startedAt: Date.now(), stepStartedAt: Date.now(), error: '', pending: 0, carried: 0 })
      completeBusy.value = true
      return new Promise((_, reject) => { stop = reject })
    })
    await button('确认完成本章').trigger('click')
    ;(state.session.reviewSourceVersion as Ref<string>).value = 'after-summary'
    await flushPromises()
    expect(wrapper.get('.completion-overlay').text()).not.toContain('关闭后重新核对')
    // 重审查出问题停下来时也一样，留在窗口里就能接着处理。
    Object.assign(chapterCompletionRuns.get(key)!, { status: 'failed', error: '还有 1 条必改问题' } satisfies Partial<ChapterCompletionRun>)
    completeBusy.value = false
    stop(new Error('还有 1 条必改问题')); await flushPromises()
    expect(wrapper.get('.completion-overlay .ending-issue').text()).toBe('还有 1 条必改问题')
    expect(wrapper.get('.completion-overlay').text()).not.toContain('关闭后重新核对')
    expect(button('确认完成本章').attributes('disabled')).toBeUndefined()
  })
  it('结尾检查没通过时在核对窗口里写明原因，作者可以照样完成', async () => {
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [] })
    await mountDesk()
    await finishStep(3).trigger()
    const complete = vi.mocked(state.ai.completeChapter), issue = state.ai.endingIssue as unknown as Ref<unknown>
    complete.mockImplementationOnce(async () => {
      issue.value = { openAction: '陆三爷站在门口', reason: '两个人还没有说话就停了。', suggestion: '', revisionId: '' }
      throw new Error('结尾检查没有通过：两个人还没有说话就停了。')
    })
    await button('确认完成本章').trigger('click'); await flushPromises()
    const panel = wrapper.get('.completion-overlay .ending-issue')
    expect(panel.text()).toContain('两个人还没有说话就停了。')
    expect(panel.text()).toContain('陆三爷站在门口')
    expect(panel.text()).not.toContain('可以这样收')
    expect(wrapper.get('.completion-overlay footer .l').text()).toBe('可以返回改结尾，也可以照样完成')
    complete.mockImplementationOnce(async () => { issue.value = undefined })
    await button('照样完成').trigger('click'); await flushPromises()
    expect(complete.mock.calls).toEqual([[undefined], [{ acceptEnding: true }]])
    expect(wrapper.find('.completion-overlay').exists()).toBe(false)
  })
  it('AI 已经补好结尾时也能照样完成：先放下那份结尾；还有别的修订就要先处理', async () => {
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [] })
    const text = currentChapter.content, row = { novelId: state.session.novel.value!.id, chapterId: currentChapter.id, baseContent: text,
      diff: '', source: 'ai', createdAt: '2026-12-27T00:00:00Z', updatedAt: '2026-12-27T00:00:00Z', status: 'pending' } as const
    const rows = ref<ChapterRevision[]>([{ ...row, id: 'ending', reason: '整章候选：章节结尾补全', proposedContent: text + '\n他拆开了信。' },
      { ...row, id: 'other', reason: '修订', proposedContent: text + '\n雨停了。' }])
    ;(state.session as unknown as { pendingRevisions: Ref<ChapterRevision[]> }).pendingRevisions = rows
    ;(state.ai.endingIssue as unknown as Ref<unknown>).value = { openAction: '', reason: '信还没拆开。', suggestion: '', revisionId: 'ending' }
    const reject = vi.mocked(state.session.rejectRevision).mockImplementation(async id => { rows.value = rows.value.filter(item => item.id !== id); return true })
    await mountDesk()
    await finishStep(3).trigger()
    expect(button('照样完成').attributes('disabled')).toBeDefined()
    expect(wrapper.get('.completion-overlay footer .l').text()).toBe('还差：处理 2 份正文修订')
    rows.value = rows.value.filter(item => item.id === 'ending')
    await flushPromises()
    expect(wrapper.get('.completion-overlay .ending-issue').text()).toContain('补好的那份结尾会放下，正文不变。')
    await button('照样完成').trigger('click'); await flushPromises()
    expect(reject).toHaveBeenCalledExactlyOnceWith('ending')
    expect(state.ai.completeChapter).toHaveBeenCalledExactlyOnceWith({ acceptEnding: true })
  })
  it('完成时写明做到哪一步和用时，可以停止、关掉窗口、换到别的章，做完用提示告诉作者', async () => {
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [] })
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      await mountDesk()
      const key = chapterReviewRunKey(state.session.novel.value!.id, currentChapter.id)
      let done!: () => void
      vi.mocked(state.ai.completeChapter).mockImplementationOnce(() => {
        chapterCompletionRuns.set(key, { novelId: state.session.novel.value!.id, chapterId: currentChapter.id, status: 'running',
          steps: ['summary', 'review', 'changes', 'save'], step: 'changes', startedAt: Date.now() - 95_000, stepStartedAt: Date.now() - 42_000, error: '', pending: 0, carried: 0 })
        ;(state.ai.completeBusy as Ref<boolean>).value = true
        return new Promise<void>(resolve => { done = resolve })
      })
      await finishStep(3).trigger()
      await button('确认完成本章').trigger('click'); await flushPromises()
      const dialog = () => wrapper.get('.completion-overlay')
      expect(dialog().get('h3').text()).toBe('正在完成本章')
      expect(dialog().get('.ccp-total').text()).toContain('已用 1 分 35 秒')
      expect(dialog().findAll('.ccp li b').map(item => item.text())).toEqual(['写本章总结', '全章审校', '提取故事变化', '保存'])
      expect(dialog().get('.ccp li.now').text()).toContain('进行中 · 42 秒')
      expect(dialog().find('.gate-list').exists()).toBe(false)
      expect(document.activeElement).toBe(dialog().get('[role="dialog"]').element)
      await button('停止').trigger('click')
      expect(state.ai.stopCompletion).toHaveBeenCalledOnce()
      await dialog().trigger('keydown', { key: 'Escape' })
      expect(wrapper.find('.completion-overlay').exists()).toBe(false)
      expect(document.querySelector('.finish-btn')!.textContent).toContain('提取故事变化…')
      expect(wrapper.get('.tree-pending').text()).toBe('完成中…')
      expect(wrapper.get('button[aria-label="新建章节"]').attributes('disabled')).toBeUndefined()
      const messages = vi.spyOn(useMessage(), 'success')
      Object.assign(chapterCompletionRuns.get(key)!, { status: 'done', pending: 3 } satisfies Partial<ChapterCompletionRun>)
      ;(state.ai.completeBusy as Ref<boolean>).value = false
      done(); await flushPromises()
      expect(messages).toHaveBeenCalledWith(`第 ${currentChapter.chapterIndex + 1} 章做完了，还有 3 条故事变化等你核对。`)
    } finally { vi.useRealTimers() }
  })
  it('在后台停下的原因，下次打开核对窗口还看得到，看过就收起', async () => {
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [] })
    const run: ChapterCompletionRun = { novelId: state.session.novel.value!.id, chapterId: currentChapter.id, status: 'failed', steps: ['changes', 'save'],
      step: 'changes', startedAt: 1, stepStartedAt: 1, error: '模型没有回复', pending: 0, carried: 0 }
    const key = chapterReviewRunKey(run.novelId, run.chapterId)
    chapterCompletionRuns.set(key, run)
    await mountDesk()
    await finishStep(3).trigger()
    expect(wrapper.get('.completion-overlay .ending-issue').text()).toBe('模型没有回复')
    await button('返回写作').trigger('click')
    expect(chapterCompletionRuns.has(key)).toBe(false)
    chapterCompletionRuns.set(key, { ...run, status: 'stopped', error: '' })
    await finishStep(3).trigger()
    expect(wrapper.get('.completion-stopped').text()).toContain('做完的步骤都存好了')
  })
  it('同一本书另一章还在完成时，核对窗口写明原因，不显示以前的结果', async () => {
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [] })
    const key = chapterReviewRunKey(state.session.novel.value!.id, currentChapter.id)
    chapterCompletionRuns.set(key, { novelId: state.session.novel.value!.id, chapterId: currentChapter.id, status: 'stopped', steps: ['changes', 'save'],
      step: 'changes', startedAt: 1, stepStartedAt: 1, error: '', pending: 0, carried: 0 })
    await mountDesk()
    await finishStep(3).trigger()
    vi.mocked(state.ai.completeChapter).mockRejectedValueOnce(new Error('第 2 章还在完成，等它做完或停下来再完成这一章。'))
    await button('确认完成本章').trigger('click'); await flushPromises()
    expect(wrapper.get('.completion-overlay .ending-issue').text()).toBe('第 2 章还在完成，等它做完或停下来再完成这一章。')
    expect(wrapper.find('.completion-stopped').exists()).toBe(false)
  })
  it('一章在后台做完时，不关掉另一章正开着的核对窗口', async () => {
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [] })
    const novel = state.session.novel.value!, other = useNovelStore().addChapter(novel.id, { title: '天亮' })!
    const key = chapterReviewRunKey(novel.id, currentChapter.id)
    const router = await mountDesk()
    let done!: () => void
    vi.mocked(state.ai.completeChapter).mockImplementationOnce(() => {
      chapterCompletionRuns.set(key, { novelId: novel.id, chapterId: currentChapter.id, status: 'running', steps: ['save'], step: 'save',
        startedAt: Date.now(), stepStartedAt: Date.now(), error: '', pending: 0, carried: 0 })
      return new Promise<void>(resolve => { done = resolve })
    })
    await finishStep(3).trigger()
    await button('确认完成本章').trigger('click'); await flushPromises()
    await wrapper.get('.completion-overlay').trigger('keydown', { key: 'Escape' })
    ;(state.session.chapter as Ref<Chapter>).value = other
    await router.push(`/write/${novel.id}/${other.id}`); await flushPromises()
    await finishStep(3).trigger()
    expect(wrapper.find('.completion-overlay').exists()).toBe(true)
    const messages = vi.spyOn(useMessage(), 'success')
    chapterCompletionRuns.get(key)!.status = 'done'
    done(); await flushPromises()
    expect(messages).toHaveBeenCalledWith(`第 ${currentChapter.chapterIndex + 1} 章已定稿。`)
    expect(wrapper.find('.completion-overlay').exists()).toBe(true)
  })
  it('完成本章因为别的原因停下时，原因写在核对窗口里，重新打开就没有了', async () => {
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [] })
    await mountDesk()
    await finishStep(3).trigger()
    vi.mocked(state.ai.completeChapter).mockImplementationOnce(async () => {
      state.ai.error.value = '章节分析未返回完整结果，请重试。'
      throw new Error(state.ai.error.value)
    })
    await button('确认完成本章').trigger('click'); await flushPromises()
    expect(wrapper.get('.completion-overlay .ending-issue').text()).toBe('章节分析未返回完整结果，请重试。')
    await button('返回写作').trigger('click')
    await finishStep(3).trigger()
    expect(wrapper.find('.completion-overlay .ending-issue').exists()).toBe(false)
  })
  it('标题自带章号时稿纸上方不重复写，故事时间点一下去填', async () => {
    ;(state.session.title as Ref<string>).value = '第一章 雨夜'
    ;(state.session.storyTime as unknown as Ref<{ known: boolean }>).value = { known: false }
    await mountDesk()
    expect(wrapper.find('.paper-kicker').exists()).toBe(false)
    await button('填写故事时间').trigger('click'); await flushPromises()
    expect(wrapper.get('.desk-tabs button.on').text()).toContain('记忆')
  })
  it('前面的章还没重新确认时间时，写明在等哪一章，不催着重填', async () => {
    ;(state.session.storyTime as unknown as Ref<{ known: boolean; recordId: string }>).value = { known: false, recordId: 'time-3' }
    await mountDesk()
    expect(wrapper.get('.time-link').text()).toBe('确认故事时间')
    ;(state.session.storyTimeWaiting as unknown as Ref<{ chapterIndex: number }>).value = { chapterIndex: 0 }
    await flushPromises()
    expect(wrapper.get('.time-link').text()).toBe('等第 1 章的时间')
    expect(wrapper.get('.time-link').classes()).toContain('none')
    expect(wrapper.get('.time-link').attributes('title')).toContain('结束日没变的话，本章会自动接上')
    Object.assign(state.session.workflow.value!, { primary: 'complete', gate: [{ key: 'time', label: '故事时间', state: 'todo', detail: '完成前需确认本章经过的天数' }] })
    await flushPromises(); await finishStep(3).trigger()
    const dialog = wrapper.get('.completion-overlay')
    expect(dialog.get('.gate-row').text()).toBe('故事时间等第 1 章的时间查看')
    expect(dialog.get('footer .l').text()).toBe('还差：确认第 1 章的故事时间')
  })
  it('审校中写明过了多久、可以离开；没完成时留着原因', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      const ai = state.ai as unknown as { reviewBusy: Ref<boolean>; reviewRun: Ref<unknown> }
      ai.reviewBusy.value = true
      ai.reviewRun.value = { status: 'running', startedAt: Date.now() - 80_000, report: '', progress: '', error: '' }
      await mountDesk({ tab: 'review' })
      expect(wrapper.get('.review-summary').text()).toContain('已过 1 分 20 秒。可以离开这一页')
      ai.reviewBusy.value = false
      ai.reviewRun.value = { status: 'failed', startedAt: 0, report: '', progress: '', error: '模型没有回复' }
      await flushPromises()
      expect(wrapper.get('.review-failed').text()).toBe('上次审校没有完成：模型没有回复')
    } finally { vi.useRealTimers() }
  })
  it('一起修改：生成时打开清单，勾选和改字留在清单里，采纳后收起并提示重审', async () => {
    const content = '林澈推门进来。灯还亮着。\n他没有拆信。'
    state.session.content.value = content
    const base: ReviewFinding = { id: 'lamp', chapterId: currentChapter.id, type: 'continuity', severity: 'warning', title: '灯光', explanation: '',
      quotedText: '灯还亮着。', evidence: [], status: 'open', blocksFinalization: false, sourceVersionId: state.session.contentVersion.value }
    const findings = state.session.findings as Ref<ReviewFinding[]>
    findings.value = [base]
    const row = (id: string, before: string, text: string): FindingBatchItem => ({ id, findingIds: [id], baseContent: content, start: content.indexOf(before), before, suggested: text, text, checked: true })
    const batch = state.ai.findingBatch as unknown as Ref<FindingBatch | undefined>
    vi.mocked(state.ai.generateFindingBatch).mockImplementation(async () => {
      batch.value = { status: 'done', startedAt: Date.now(), phase: 'writing', total: 2, completed: 2, unwritten: [], skipped: [], error: '', stopped: false, controller: new AbortController(),
        items: [row('lamp', '灯还亮着。', '灯灭了。'), row('letter', '他没有拆信。', '他拆开了信。')] }
    })
    vi.mocked(state.ai.acceptFindingBatch).mockImplementation(async () => { batch.value = undefined; findings.value = []; return 1 })
    await mountDesk({ tab: 'review' })
    expect(wrapper.find('.review-batch').exists()).toBe(false)
    findings.value = [base, { ...base, id: 'letter', title: '拆信', quotedText: '他没有拆信。' }]
    await flushPromises()
    await button('一起修改').trigger('click'); await flushPromises()
    expect(state.ai.generateFindingBatch).toHaveBeenCalledOnce()
    expect(wrapper.findAll('.fb-item')).toHaveLength(2)
    await wrapper.findAll('.fb-item input')[1].setValue(false)
    expect(batch.value!.items[1].checked).toBe(false)
    await wrapper.get('.fb-after').trigger('click')
    await wrapper.get('.fb-item textarea').setValue('灯早就灭了。')
    expect(batch.value!.items[0].text).toBe('灯早就灭了。')
    await button('先收起').trigger('click')
    expect(wrapper.find('.fb-item').exists()).toBe(false)
    findings.value = findings.value.map(item => ({ ...item, id: item.id + '-重审后' })); await flushPromises()
    expect(wrapper.get('.review-batch').text()).toContain('一起修改')
    findings.value = findings.value.map(item => ({ ...item, id: item.id.replace('-重审后', '') })); await flushPromises()
    await button('打开清单').trigger('click')
    await button('采纳勾选的 1 处').trigger('click'); await flushPromises()
    expect(state.ai.acceptFindingBatch).toHaveBeenCalledOnce()
    expect(wrapper.find('.fb-item').exists()).toBe(false)
    expect(state.ai.statusText.value).toBe('已采纳 1 处修改。定稿前请重审本章。')
  })
  it('一起修改：没能开始时收起清单并说明原因', async () => {
    const content = '林澈推门进来。灯还亮着。\n他没有拆信。'
    state.session.content.value = content
    const base: ReviewFinding = { id: 'lamp', chapterId: currentChapter.id, type: 'continuity', severity: 'warning', title: '灯光', explanation: '',
      quotedText: '灯还亮着。', evidence: [], status: 'open', blocksFinalization: false, sourceVersionId: state.session.contentVersion.value }
    ;(state.session.findings as Ref<ReviewFinding[]>).value = [base, { ...base, id: 'letter', quotedText: '他没有拆信。' }]
    vi.mocked(state.ai.generateFindingBatch).mockRejectedValue(new Error('请先在设置页配置写作模型。'))
    await mountDesk({ tab: 'review' })
    await button('一起修改').trigger('click'); await flushPromises()
    expect(state.ai.error.value).toBe('请先在设置页配置写作模型。')
    expect(wrapper.find('.m-modal').exists()).toBe(false)
  })
  it('只有审校依据变化时旧错字也不能直接采纳，点击修改候选时重新检查引文是否唯一', async () => {
    state.session.content.value = '他推开开门。'
    state.session.workflow.value!.reviewCurrent = false
    ;(state.session.findings as Ref<ReviewFinding[]>).value = [{ id: 'typo', chapterId: currentChapter.id, type: 'style', severity: 'warning',
      title: '重复字', explanation: '', quotedText: '推开开', startOffset: 1, endOffset: 4, evidence: [], status: 'open',
      blocksFinalization: false, sourceVersionId: state.session.contentVersion.value }]
    await mountDesk({ tab: 'review' })
    expect(wrapper.findAll('.finding button').map(item => item.text())).toEqual(['修改候选', '重审本章'])
    expect(wrapper.get('.stale-actions small').text()).toBe('审校依据变了，先看看这条还成不成立，再生成修改候选。')
    const candidate = wrapper.get('.stale-actions .pri')
    state.session.content.value += '他推开开门。'
    await candidate.trigger('click')
    expect(state.ai.generateSelection).not.toHaveBeenCalled()
    expect(wrapper.findAll('.finding button').map(item => item.text())).toEqual(['重审本章'])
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
    expect(wrapper.get('.stale-actions small').text()).toBe('审校依据变了，原句已变或无法确定位置，重审后按当前正文更新。')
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
    expect(wrapper.get('.stale-actions small').text()).toBe('正文改过了，原句已变或无法确定位置，重审后按当前正文更新。')
    expect(wrapper.findAll('.finding button').map(item => item.text())).toEqual(['重审本章'])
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
    expect(state.ai.statusText.value).toBe('已采纳勾选的改动，没勾选的保留原文。定稿前请重审本章。')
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
    expect(state.ai.statusText.value).toBe('已采纳改后的文字。定稿前请重审本章。')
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
  it('点正文里的划线只选中批注、不移动光标，点批注卡片才定位原文', async () => {
    ;(state.session.findings as Ref<ReviewFinding[]>).value = [{ id: 'f1', chapterId: currentChapter.id, type: 'knowledge', severity: 'warning', title: '核对知情', explanation: '尚未拆信。',
      quotedText: '灯还亮着。', startOffset: 1, endOffset: 7, evidence: [], status: 'open', blocksFinalization: false, sourceVersionId: state.session.contentVersion.value }]
    await mountDesk({ tab: 'candidate' })
    revealRange.mockClear()
    wrapper.getComponent(EditorDouble).vm.$emit('mark-click', 'f:f1')
    await flushPromises()
    expect(wrapper.get('.finding').classes()).toContain('on')
    expect(revealRange).not.toHaveBeenCalled()
    await wrapper.get('.finding').trigger('click')
    expect(revealRange).toHaveBeenCalledWith(7, 12, { focus: false })
  })
  it('已有人物的候选写明换掉什么、保留什么，勾选后才把提取到的描述接上', async () => {
    const novel = state.session.novel.value!
    novel.characters = [{ id: 'song', name: '宋迟', aliases: [], identity: '灯楼看守', personality: '', powerLevel: '', faction: '', status: '活跃', firstAppearChapter: 0,
      description: '左耳听不见。', relationships: [], events: [], avatarColor: '' }]
    ;(state.session.candidates as Ref<CandidateChange[]>).value = [{ id: 'c1', novelId: novel.id, chapterId: currentChapter.id, type: 'fact', status: 'proposed',
      proposedValue: JSON.stringify({ kind: 'character', name: '宋迟', gender: 'male', identity: '守灯人', personality: '寡言', description: '拒绝了二十块灵石' }),
      evidence: [{ id: 'e1', sourceType: 'chapter', sourceId: currentChapter.id, quote: '灯还亮着。' }], createdAt: '', updatedAt: '' }]
    await mountDesk({ tab: 'candidate' })
    const card = wrapper.get('[data-candidate="c:c1"]')
    expect(card.text()).toContain('灯楼看守 → 守灯人')
    expect(card.text()).toContain('补上：寡言')
    expect(card.text()).toContain('补上：男')
    expect(card.text()).toContain('保留你写的：左耳听不见。')
    await button('采纳入典').trigger('click')
    expect(vi.mocked(state.ai.acceptCandidate).mock.calls[0][1]).toBeUndefined()
    await wrapper.get('[data-candidate="c:c1"] input[type=checkbox]').setValue(true)
    await button('采纳入典').trigger('click')
    const edited = vi.mocked(state.ai.acceptCandidate).mock.calls[1][1]!
    expect(JSON.parse(edited)).toMatchObject({ identity: '守灯人', description: '左耳听不见。拒绝了二十块灵石' })
  })
  it('关系候选没写类别时，在卡片上选好就能采纳', async () => {
    const novel = state.session.novel.value!
    const proposed = { characterName: '宋迟', targetCharacterName: '钱叔', relation: '借款人', description: '借了三两鲛脂' }
    ;(state.session.candidates as Ref<CandidateChange[]>).value = [{ id: 'c1', novelId: novel.id, chapterId: currentChapter.id, type: 'relationship', status: 'proposed',
      proposedValue: JSON.stringify(proposed), evidence: [{ id: 'e1', sourceType: 'chapter', sourceId: currentChapter.id, quote: '灯还亮着。' }], createdAt: '', updatedAt: '' }]
    await mountDesk({ tab: 'candidate' })
    expect(button('采纳入典').attributes('disabled')).toBeDefined()
    await wrapper.get('.relation-kind select').setValue('trust')
    await button('采纳入典').trigger('click')
    expect(JSON.parse(vi.mocked(state.ai.acceptCandidate).mock.calls[0][1]!)).toEqual({ ...proposed, dimension: 'trust' })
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
  it('定稿的章在前面改过后仍显示已定稿，由作者决定要不要重审', async () => {
    const earlier = useNovelStore().addChapter(state.session.novel.value!.id, { title: '前一章', content: '渡口落雨。' })!
    earlier.chapterIndex = 0
    earlier.updatedAt = '2026-12-02T00:00:00.000Z'
    Object.assign(currentChapter, { chapterIndex: 1, status: 'finalized', contentReviewSignature: '' })
    ;(state.session.latestReview as Ref).value = { chapterId: currentChapter.id, status: 'approved', completedAt: '2026-12-01T00:00:00.000Z', findings: [],
      sourceVersionId: buildAnalysisSourceVersionId(currentChapter.content) + '|context:old' }
    const workflow = state.session.workflow as Ref<ChapterWorkflow>
    workflow.value = { ...workflow.value, status: 'finalized', reviewCurrent: false, coverage: null, primary: null }
    await mountDesk()
    expect(wrapper.get('.finalized-banner').text()).toContain('前面改过，可以重审')
    expect(wrapper.get('.tree-item.on').text()).toContain('可重审')
    expect(document.querySelector('.finish-next')!.textContent).toBe('已定稿')
    await wrapper.get('.finalized-banner button').trigger('click'); await flushPromises()
    expect(state.ai.reviewChapter).toHaveBeenCalledTimes(1)
    workflow.value = { ...workflow.value, reviewCurrent: true }
    await flushPromises()
    expect(wrapper.get('.finalized-banner').text()).not.toContain('可以重审')
  })
  it('因为前面改过退回「写作中」时，说明原因，目录也标出来，可以直接打开「完成本章」', async () => {
    const novels = useNovelStore(), workspace = useReconstructionWorkspaceStore()
    const novel = state.session.novel.value!
    const first = novels.addChapter(novel.id, { title: '旧案', content: '城主还活着。' })!
    first.chapterIndex = 0; first.updatedAt = '2026-01-03'
    currentChapter.chapterIndex = 1; currentChapter.status = 'writing'; currentChapter.updatedAt = '2026-01-01'
    currentChapter.contentReviewSignature = ''
    currentChapter.summary = '林澈没有拆信。'
    currentChapter.summarySource = createChapterSourceBinding(currentChapter, currentChapter.summary, 'author', '2026-01-02')
    const review = { id: 'review', novelId: novel.id, chapterId: currentChapter.id, sourceVersionId: buildChapterReviewSourceVersion(currentChapter.content, '旧资料'),
      status: 'ready_to_finalize' as const, startedAt: '2026-01-02', completedAt: '2026-01-02', findings: [], candidateChanges: [], deterministicChecksPassed: true }
    ;(state.session.latestReview as Ref).value = review
    vi.spyOn(workspace, 'getChapterReviews').mockReturnValue([review])
    vi.spyOn(workspace, 'getImpactReports').mockReturnValue([{ id: 'impact', novelId: novel.id, version: 1, createdAt: '2026-01-03', beforeVersion: 'a', afterVersion: 'b',
      changes: [], affected: [], mentions: [], reviewPolicy: 'changed-inputs', reviewChapterIds: [currentChapter.id] }])
    const workflow = state.session.workflow as Ref<ChapterWorkflow>
    workflow.value = { ...workflow.value, status: 'drafting', reviewCurrent: false }
    await mountDesk()
    const banner = wrapper.get('.reopened-banner')
    expect(banner.text()).toContain('前面第 1 章改过，本章退回写作中，正文没变。再点一次「完成本章」')
    expect(wrapper.text()).toContain('需重审')
    await banner.get('button').trigger('click')
    await flushPromises()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('定稿前核对')

    state.session.content.value += '雨停了。'
    await flushPromises()
    expect(wrapper.find('.reopened-banner').exists()).toBe(false)
  })
  it('定稿后说明后面哪些定稿的章可以重审', async () => {
    const later = useNovelStore().addChapter(state.session.novel.value!.id, { title: '后一章', content: '灯灭了。' })!
    const messages = vi.spyOn(useMessage(), 'info')
    vi.mocked(state.ai.finalizeChapter).mockImplementationOnce(async () => {
      state.session.chapter.value!.status = 'finalized'
      later.status = 'finalized'
    })
    await mountDesk()
    await finishStep(3).trigger()
    await button('确认定稿').trigger('click'); await flushPromises()
    expect(messages).toHaveBeenCalledWith('后面第 2 章定稿不变，前面改过，可以重审。')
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
