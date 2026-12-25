// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, shallowMount } from '@vue/test-utils'
import CreateWizard from '@/v3/create/CreationWizard.vue'
import InspirationChat from '@/components/InspirationChat.vue'
import CreationEntrySource from '@/components/CreationEntrySource.vue'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { addQuickNote } from '@/services/quickNotes'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import type { CreateWizardForm } from '@/types/novel'

const { push, leave, warning, success, route } = vi.hoisted(() => ({ push: vi.fn(), leave: vi.fn(), warning: vi.fn(), success: vi.fn(), route: { query: {} as Record<string, string> } }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }), useRoute: () => route, onBeforeRouteLeave: (guard: () => unknown) => leave.mockImplementation(guard) }))
vi.mock('@/v3/feedback', async importOriginal => ({
  ...await importOriginal<object>(), useMessage: () => ({ success, error: vi.fn() }),
  useDialog: () => ({ warning }),
}))
beforeEach(() => {
  setActivePinia(createPinia())
  push.mockReset()
  leave.mockReset()
  warning.mockReset()
  success.mockReset()
  vi.spyOn(useReconstructionWorkspaceStore(), 'persistInitialCreation').mockResolvedValue()
})
const options = { global: { renderStubDefaultSlot: true, stubs: {
  CreationModePicker: false,
} } }

type WizardWrapper = ReturnType<typeof shallowMount>
async function choose(wrapper: WizardWrapper, writing: 'ai' | 'manual', setup: 'inspiration' | 'custom') {
  await wrapper.get(`input[name="creation-writing-mode"][value="${writing}"]`).setValue(true)
  await wrapper.get(`input[name="creation-setup-method"][value="${setup}"]`).setValue(true)
  await wrapper.get('#start-creation-btn').trigger('click')
}
function proposal(writingMode: 'ai' | 'manual'): CreateWizardForm {
  const store = useNovelStore()
  const settings = store.defaultSettings()
  settings.protagonist.name = '陈安'
  return { genre: 'urban', subGenre: 'business', tags: ['经商'],
    targetWordCountMin: 80, targetWordCountMax: 100, writingMode,
    writingStyle: store.defaultWritingStyle(), settings }
}

describe('independent writing and settings choices', () => {
  it.each([
    ['作品名称', 'V3Input', 'placeholder', '在作品契约中继续确认', '修灯人的故事'],
    ['主角', 'V3Input', 'placeholder', '主角姓名', '顾宁'],
    ['故事起点', 'V3Number', 'aria-label', '起始故事日', 0],
    ['起点名称', 'V3Input', 'placeholder', '例如：玄历三年春，抵达当天', '抵达当天'],
  ])('protects unfinished %s on navigation and refresh', async (_label, component, attribute, selector, value) => {
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'manual', 'custom')
    expect(await leave()).toBe(true)
    if (_label === '主角') {
      await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
      await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
      await wrapper.get('#wizard-next-btn').trigger('click')
    }
    const field = wrapper.findAllComponents({ name: String(component) }).find(item => item.attributes(String(attribute)) === selector)!
    field.vm.$emit('update:value', value)
    await flushPromises()
    const navigating = leave()
    expect(warning).toHaveBeenCalledOnce()
    warning.mock.calls[0][0].onNegativeClick()
    expect(await navigating).toBe(false)
    expect(field.props('value')).toBe(value)
    const refresh = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(refresh)
    expect(refresh.defaultPrevented).toBe(true)
    const exiting = leave()
    warning.mock.calls[1][0].onPositiveClick()
    expect(await exiting).toBe(true)
    wrapper.unmount()
    const afterUnmount = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(afterUnmount)
    expect(afterUnmount.defaultPrevented).toBe(false)
  })

  it('protects a selected genre and keeps the editing step when cancelling or confirming the same setup', async () => {
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'manual', 'custom')
    await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
    const navigating = leave()
    warning.mock.calls[0][0].onMaskClick()
    expect(await navigating).toBe(false)
    await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    const change = () => wrapper.findAll('button').find(button => button.text() === '更换搭配')!.trigger('click')
    await change()
    await wrapper.get('input[name="creation-writing-mode"][value="ai"]').setValue(true)
    await wrapper.get('input[name="creation-setup-method"][value="inspiration"]').setValue(true)
    await wrapper.get('#wizard-back-btn').trigger('click')
    expect(wrapper.get('#wizard-page-2').isVisible()).toBe(true)
    expect(wrapper.findComponent(InspirationChat).props('form')).toMatchObject({ writingMode: 'manual', genre: 'urban' })
    expect(push).not.toHaveBeenCalled()
    await change()
    await choose(wrapper, 'ai', 'custom')
    expect(wrapper.get('#wizard-page-2').isVisible()).toBe(true)
    expect(wrapper.findComponent(InspirationChat).props('form').writingMode).toBe('ai')
    wrapper.unmount()
  })

  it('keeps organized settings in discussion and goes directly to the contract step on apply', async () => {
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'manual', 'inspiration')
    const chat = wrapper.findComponent(InspirationChat)
    expect(wrapper.classes()).toContain('discussing-inspiration')
    chat.vm.$emit('draft-change', proposal('ai'))
    await flushPromises()
    expect(chat.props('active')).toBe(true)
    expect(chat.props('form')).toMatchObject({ writingMode: 'manual', settings: { protagonist: { name: '陈安' } } })
    expect(useNovelStore().novels).toHaveLength(0)
    chat.vm.$emit('apply', chat.props('form'), [{ role: 'user', content: '当前讨论' }])
    await flushPromises()
    expect(wrapper.find('.creation-entry-panel').exists()).toBe(false)
    expect(wrapper.find('#wizard-steps').exists()).toBe(false)
    expect(useNovelStore().novels).toHaveLength(1)
    expect(push).toHaveBeenCalledWith('/generate/' + useNovelStore().novels[0].id)
    wrapper.unmount()
  })

  it('preselects inspiration and carries a quick note into a fresh discussion', async () => {
    const note = addQuickNote(useKnowledgeStore(), '雨夜钟楼里，修表人听见了倒走的钟声。')
    route.query = { quickNote: note.id }
    const wrapper = shallowMount(CreateWizard, { ...options, props: { appearance: 'v3' } })
    route.query = {}
    expect((wrapper.get('input[name="creation-setup-method"][value="inspiration"]').element as HTMLInputElement).checked).toBe(true)
    await wrapper.get('#start-creation-btn').trigger('click')
    const chat = wrapper.findComponent(InspirationChat)
    expect(chat.props()).toMatchObject({ active: true, initialIdea: note.content, freshSession: true })
  })

  it('opens the contract directly with title suggestions, story time and full discussion', async () => {
    const store = useNovelStore()
    const wrapper = shallowMount(CreateWizard, { ...options, props: { appearance: 'v3' } })
    expect(wrapper.find('#origin-idea').exists()).toBe(false)
    await wrapper.get('input[name="creation-setup-method"][value="inspiration"]').setValue(true)
    expect(wrapper.find('#origin-idea').exists()).toBe(false)
    expect(wrapper.find('.origin-seed').exists()).toBe(false)
    await wrapper.get('#start-creation-btn').trigger('click')
    expect(store.novels).toHaveLength(0)
    const chat = wrapper.findComponent(InspirationChat)
    expect(chat.props('active')).toBe(true)
    expect(wrapper.find('.creation-entry-panel').exists()).toBe(false)
    const idea = '合成灵感：渡口的守灯人正在等待一封旧信。'
    const discussion = [{ role: 'user', content: idea }, { role: 'assistant', content: '第一幕从旧信送达开始。' }]
    chat.vm.$emit('apply', { ...proposal('manual'), workingTitle: '渡口守灯人', storyTimeOrigin: { day: 0, label: '旧信送达' },
      titleSuggestions: [{ title: '灯下旧信', reason: '突出开篇意象' }] }, discussion)
    await flushPromises()
    expect(wrapper.findComponent(CreationEntrySource).exists()).toBe(false)
    expect(wrapper.find('.creation-entry-panel').exists()).toBe(false)
    expect(store.novels).toHaveLength(1)
    expect(store.novels[0]).toMatchObject({ title: '渡口守灯人', storyClock: { origin: { day: 0, label: '旧信送达' } }, inspirationHistory: discussion })
    expect(useReconstructionWorkspaceStore().getCreationDraft(store.novels[0].id)?.initialInput).toMatchObject({
      method: 'inspiration', idea, includeDiscussion: true, titleSuggestions: [{ title: '灯下旧信', reason: '突出开篇意象' }],
    })
    expect(useReconstructionWorkspaceStore().getCreationDraft(store.novels[0].id)?.approval.contract).toBeUndefined()
    wrapper.unmount()
  })

  it('retries opening the same work from the inspiration conversation after navigation fails', async () => {
    const store = useNovelStore(), persist = vi.mocked(useReconstructionWorkspaceStore().persistInitialCreation)
    push.mockRejectedValueOnce(new Error('模拟导航失败'))
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'manual', 'inspiration')
    const chat = wrapper.getComponent(InspirationChat)
    const history = [{ role: 'user', content: '开篇发生在 1992 年' }]
    const proposalWithOrigin = { ...proposal('manual'), openingTimeSuggestion: '1992 年' }
    chat.vm.$emit('apply', proposalWithOrigin, history)
    await flushPromises()
    expect(chat.props('finishLabel')).toBe('打开已创建的作品')
    expect(store.novels[0].storyClock).toMatchObject({ pendingOriginLabel: '1992 年' })
    const bookId = store.novels[0].id
    chat.vm.$emit('apply', proposalWithOrigin, history)
    await flushPromises()
    expect(persist).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenLastCalledWith('/generate/' + bookId)
    wrapper.unmount()
  })

  it('waits for the structured draft to be saved before opening the next page', async () => {
    const store = useNovelStore()
    let saved!: () => void
    vi.mocked(useReconstructionWorkspaceStore().persistInitialCreation).mockImplementationOnce(() => new Promise<void>(resolve => { saved = resolve }))
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'manual', 'custom')
    await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
    await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    await wrapper.get('#wizard-create-btn').trigger('click')
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
    expect(store.novels).toHaveLength(0)
    expect(useReconstructionWorkspaceStore().creationDraftsByNovel).toEqual({})
    saved()
    await flushPromises()
    expect(push).toHaveBeenCalledWith('/generate/' + store.novels[0].id)
    wrapper.unmount()
  })

  it('keeps a failed creation unpublished and allows a retry', async () => {
    const store = useNovelStore()
    const persist = vi.mocked(useReconstructionWorkspaceStore().persistInitialCreation)
    persist.mockRejectedValueOnce(new Error('测试磁盘失败'))
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'manual', 'custom')
    await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
    await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    await wrapper.get('#wizard-create-btn').trigger('click')
    await flushPromises()
    expect(store.novels).toHaveLength(0)
    expect(push).not.toHaveBeenCalled()
    await wrapper.get('#wizard-create-btn').trigger('click')
    await flushPromises()
    expect(store.novels).toHaveLength(1)
    expect(push).toHaveBeenCalledWith('/generate/' + store.novels[0].id)
    wrapper.unmount()
  })

  it('retries navigation after a saved creation without creating a second book', async () => {
    const store = useNovelStore(), persist = vi.mocked(useReconstructionWorkspaceStore().persistInitialCreation)
    push.mockRejectedValueOnce(new Error('模拟导航失败'))
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'manual', 'custom')
    await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
    await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    await wrapper.get('#wizard-create-btn').trigger('click'); await flushPromises()
    expect(store.novels).toHaveLength(1); expect(persist).toHaveBeenCalledTimes(1)
    const bookId = store.novels[0].id
    expect(wrapper.get('#wizard-create-btn').text()).toBe('打开已创建的作品')
    await wrapper.get('#wizard-create-btn').trigger('click'); await flushPromises()
    expect(store.novels).toHaveLength(1); expect(persist).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenLastCalledWith('/generate/' + bookId)
    wrapper.unmount()
  })
  it('offers two independent single-choice groups and waits for an explicit continue', async () => {
    const wrapper = shallowMount(CreateWizard, options)
    expect(wrapper.findAll('.choice-group legend').map(item => item.text())).toEqual(['正文创作方式', '作品创建起点'])
    expect(wrapper.get('#start-creation-btn').attributes('disabled')).toBeDefined()
    await wrapper.get('input[name="creation-writing-mode"][value="ai"]').setValue(true)
    await wrapper.get('input[name="creation-setup-method"][value="custom"]').setValue(true)
    await wrapper.get('input[name="creation-setup-method"][value="inspiration"]').setValue(true)
    expect(wrapper.findComponent(InspirationChat).props('form').writingMode).toBe('ai')
    expect(wrapper.findComponent(InspirationChat).props('active')).toBe(false)
    expect(wrapper.get('#start-creation-btn').attributes('disabled')).toBeUndefined()
    expect(useNovelStore().novels).toHaveLength(0)
    wrapper.unmount()
  })

  it.each([
    ['ai', 'inspiration'], ['manual', 'inspiration'], ['ai', 'custom'], ['manual', 'custom'],
  ] as const)('creates %s + %s and keeps the chosen writing mode through outline creation', async (writing, setup) => {
    const store = useNovelStore()
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, writing, setup)
    const chat = wrapper.findComponent(InspirationChat)
    expect(chat.props('form').writingMode).toBe(writing)
    expect(chat.props('active')).toBe(setup === 'inspiration')
    if (setup === 'inspiration') {
      // A stale or model-produced mode must never override the author's choice.
      chat.vm.$emit('apply', proposal(writing === 'ai' ? 'manual' : 'ai'), [{ role: 'user', content: '九十年代创业' }])
    } else {
      await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
      await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
      expect(wrapper.findAll('.dim-btn--active')).toHaveLength(0)
      const style = (label: string) => wrapper.findAll('.dim-btn').find(button => button.text() === label)!
      await style('冷静克制').trigger('click')
      await style('快节奏').trigger('click')
      await style('快节奏').trigger('click')
      expect(wrapper.findAll('.dim-btn--active').map(button => button.text())).toEqual(['冷静克制'])
    }
    await flushPromises()
    expect(store.novels).toHaveLength(setup === 'inspiration' ? 1 : 0)
    expect(chat.props('active')).toBe(setup === 'inspiration')
    expect(chat.props('form').writingMode).toBe(writing)
    if (setup === 'custom') {
      await wrapper.get('#wizard-next-btn').trigger('click')
      await wrapper.get('#wizard-next-btn').trigger('click')
      await wrapper.get('#wizard-create-btn').trigger('click')
    }
    await flushPromises()
    expect(store.novels).toHaveLength(1)
    expect(useReconstructionWorkspaceStore().getCreationDraft(store.novels[0].id)?.contract.approval).toBe('draft')
    expect(useReconstructionWorkspaceStore().getCreationDraft(store.novels[0].id)?.approval.contract).toBeUndefined()
    expect(useReconstructionWorkspaceStore().getCreationDraft(store.novels[0].id)?.contract).toMatchObject({
      pointOfView: '', styleDirection: setup === 'custom' ? '冷静克制' : '' })
    expect(store.novels[0].writingMode).toBe(writing)
    if (setup === 'inspiration') {
      expect(store.novels[0].settings.protagonist.name).toBe('陈安')
      expect(store.novels[0].inspirationHistory?.[0].content).toBe('九十年代创业')
    } else expect(store.novels[0].inspirationHistory).toHaveLength(0)
    expect(store.novels[0].chatHistory).toHaveLength(0)
    expect(push).toHaveBeenCalledWith(`/generate/${store.novels[0].id}`)
    wrapper.unmount()
  })

  it('preserves checked settings when switching the combination and ignores inactive results', async () => {
    const store = useNovelStore()
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'ai', 'inspiration')
    const chat = wrapper.findComponent(InspirationChat)
    chat.vm.$emit('draft-change', proposal('ai'))
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '更换搭配')!.trigger('click')
    chat.vm.$emit('apply', { ...proposal('manual'), genre: '不应采纳的旧回复' }, [])
    await choose(wrapper, 'manual', 'custom')
    expect(chat.props('form')).toMatchObject({ genre: 'urban', writingMode: 'manual', settings: { protagonist: { name: '陈安' } } })
    await wrapper.find('#wizard-next-btn').trigger('click')
    await wrapper.find('#wizard-next-btn').trigger('click')
    await wrapper.find('#wizard-create-btn').trigger('click')
    await flushPromises()
    expect(store.novels[0].writingMode).toBe('manual')
    expect(store.novels[0].inspirationHistory).toHaveLength(0)
    expect(store.novels[0].chatHistory).toHaveLength(0)
    wrapper.unmount()
  })

  it('defaults new books to manual mode independently of other books and the setup method', async () => {
    const existing = useNovelStore().addNovel(proposal('ai'))
    const wrapper = shallowMount(CreateWizard, options)
    expect(wrapper.findComponent(InspirationChat).props('form').writingMode).toBe('manual')
    await wrapper.get('input[name="creation-setup-method"][value="custom"]').setValue(true)
    await wrapper.get('#start-creation-btn').trigger('click')
    expect(wrapper.findComponent(InspirationChat).props('form').writingMode).toBe('manual')
    expect(existing.writingMode).toBe('ai')
    wrapper.unmount()
  })

  it('clears title and origin on inspiration session reset and records the session after creation', async () => {
    localStorage.clear()
    const wrapper = shallowMount(CreateWizard, options)
    await choose(wrapper, 'manual', 'inspiration')
    const chat = wrapper.findComponent(InspirationChat)
    chat.vm.$emit('draft-change', { ...proposal('manual'), workingTitle: '半圈青漆', storyTimeOrigin: { day: 1, label: '秋雨' }, format: 'complete' })
    await flushPromises()
    expect(chat.props('form').workingTitle).toBe('半圈青漆')
    expect(chat.props('form').format).toBe('complete')
    chat.vm.$emit('session-reset')
    chat.vm.$emit('session-change', 'session-book-2')
    chat.vm.$emit('draft-change', { ...proposal('manual'), workingTitle: '钟表街七号' })
    await flushPromises()
    expect(chat.props('form').workingTitle).toBe('钟表街七号')
    expect(chat.props('form').format).toBeUndefined()
    chat.vm.$emit('apply', { ...proposal('manual'), workingTitle: '钟表街七号' }, [{ role: 'user', content: '第二本书灵感' }])
    await flushPromises()
    expect(useNovelStore().novels[0].storyClock?.origin).toBeUndefined()
    expect(localStorage.getItem('mojian-last-created-inspiration-session-id')).toBe('session-book-2')
    wrapper.unmount()
  })
})

describe('参考小说设定导入（其他 AI 返回的 JSON）', () => {
  const withModal = { global: { renderStubDefaultSlot: true, stubs: { CreationModePicker: false, V3Modal: false } } }
  async function importJson(wrapper: WizardWrapper, json: string) {
    await wrapper.findAll('button').find(button => button.text() === '粘贴 / 导入设定')!.trigger('click')
    wrapper.findAllComponents({ name: 'V3Input' }).find(item => item.attributes('aria-label') === '参考小说设定 JSON')!.vm.$emit('update:value', json)
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '解析并预览')!.trigger('click')
    await wrapper.findAll('button').find(button => button.text() === '确认导入并填充')!.trigger('click')
    await flushPromises()
  }

  it('模型把中文类名写进 genre / subGenre 时按名称识别，第二步仍能点下一步', async () => {
    const wrapper = shallowMount(CreateWizard, withModal)
    await choose(wrapper, 'manual', 'custom')
    await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
    await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    await importJson(wrapper, '{"genre":"玄幻","subGenre":"东方玄幻","targetWordCountMin":100,"targetWordCountMax":120}')
    expect(wrapper.get('#wizard-next-btn').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('.footer-issue').exists()).toBe(false)
    await wrapper.get('#wizard-next-btn').trigger('click')
    expect(wrapper.find('#wizard-page-3').exists()).toBe(true)
    expect(wrapper.text()).toContain('东方玄幻')
    wrapper.unmount()
  })

  it('目标字数可以不填；只填最小值时说明要补什么，填好后按所填的显示', async () => {
    const wrapper = shallowMount(CreateWizard, withModal)
    await choose(wrapper, 'manual', 'custom')
    await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
    await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
    const next = () => wrapper.get('#wizard-next-btn').attributes('disabled')
    const fill = async (label: string, value: number | null) => {
      wrapper.findAllComponents({ name: 'V3Number' }).find(item => item.attributes('aria-label') === label)!.vm.$emit('update:value', value)
      await flushPromises()
    }
    expect(wrapper.text()).toContain('目标字数尚未填写')
    expect(next()).toBeUndefined()
    await fill('最少字数（万字）', 4)
    expect(next()).toBeDefined()
    expect(wrapper.get('.footer-issue').text()).toContain('补上目标字数的最大值')
    await fill('最多字数（万字）', 5)
    expect(next()).toBeUndefined()
    expect(wrapper.text()).toContain('目标字数4~5 万字')
    await fill('最少字数（万字）', null)
    expect(next()).toBeUndefined()
    expect(wrapper.text()).toContain('目标字数最多 5 万字')
    wrapper.unmount()
  })

  it('认不出的大类和超出 1–999 万字的字数不写进表单，第二步仍能继续', async () => {
    const wrapper = shallowMount(CreateWizard, withModal)
    await choose(wrapper, 'manual', 'custom')
    await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
    await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
    await wrapper.get('#wizard-next-btn').trigger('click')
    await importJson(wrapper, '{"genreLabel":"蒸汽朋克","targetWordCountMin":3000,"targetWordCountMax":3200}')
    expect(wrapper.text()).toContain('目标字数尚未填写')
    expect(wrapper.text()).toContain('商战职场')
    expect(wrapper.get('#wizard-next-btn').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('下一步不可用时在按钮旁说明原因', async () => {
    const wrapper = shallowMount(CreateWizard, withModal)
    await choose(wrapper, 'manual', 'custom')
    expect(wrapper.get('.footer-issue').text()).toBe('请选择小说大类')
    await wrapper.findAll('.genre-btn').find(button => button.text() === '都市')!.trigger('click')
    expect(wrapper.get('#wizard-next-btn').attributes('disabled')).toBeDefined()
    expect(wrapper.get('.footer-issue').text()).toBe('请选择「都市」的子类')
    await wrapper.findAll('.sub-genre-btn').find(button => button.text() === '商战职场')!.trigger('click')
    expect(wrapper.find('.footer-issue').exists()).toBe(false)
    wrapper.unmount()
  })
})
