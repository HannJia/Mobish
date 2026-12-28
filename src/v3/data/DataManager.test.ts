// @vitest-environment happy-dom
vi.mock('@/v3/components/BookPage.vue', () => ({ default: { template: '<div><slot /></div>' } }))
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, reactive } from 'vue'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import V3Number from '@/v3/components/form/V3Number.vue'
import V3Select from '@/v3/components/form/V3Select.vue'
import DataPanelWorkspace from '@/v3/data/DataManager.vue'
import DataPanelFieldEditor from '@/components/data-panel/DataPanelFieldEditor.vue'
import type { Chapter, DataPanelItem, Novel } from '@/types/novel'
import { recordStoryTime, type StoryTimeConfirmation } from '@/services/storyTime'

const { store, messages, dialog, proposalBlock } = vi.hoisted(() => ({
  proposalBlock: vi.fn(),
  store: {
    getNovel: vi.fn(), captureDataPanelEditBaseline: vi.fn(), captureDataClockBaseline: vi.fn(),
    addDataPanelItem: vi.fn(), updateDataPanelItem: vi.fn(), restoreDataPanelVersion: vi.fn(),
    deleteDataPanelItem: vi.fn(), applyDataPanelChange: vi.fn(), rejectDataPanelChange: vi.fn(),
    setStoryClock: vi.fn(), confirmChapterStoryTime: vi.fn(), queueAutomaticDataPanelChanges: vi.fn(),
  },
  messages: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
  dialog: { warning: vi.fn() },
}))
vi.mock('@/stores/novel', () => ({ useNovelStore: () => store }))
vi.mock('@/services/dataPanelProposalMutations', () => ({ dataPanelProposalBlock: proposalBlock }))
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { novelId: 'synthetic-book' }, query: { chapterId: 'chapter-1' } }) }))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => messages, useDialog: () => dialog }))
const Modal = defineComponent({ props: ['show', 'title'], template: '<section v-if="show"><slot /><slot name="footer" /></section>' })
const now = '2026-10-31T09:00:00.000Z'
const conflict = '正文来源或当前数据已变化，请重新核对/分析'
const chapter: Chapter = { id: 'chapter-1', volumeIndex: 0, chapterIndex: 0, title: '第一章', content: '正文', summary: '',
  wordCount: 2, status: 'writing', createdAt: now, updatedAt: now }
let wrapper: VueWrapper

function setup() {
  const item: DataPanelItem = { id: 'panel', name: '合成库存', category: '资源', relatedKeywords: [],
    fields: [{ id: 'stock', name: '数量', value: '10', unit: '', note: '' }], createdAt: now, updatedAt: now,
    versions: [{ id: 'version', label: '手动修改前', savedAt: now, snapshot: '{}' }] }
  const book = reactive({ id: 'synthetic-book', chapters: [chapter], dataPanels: [item],
    storyClock: { currentDay: 2, label: '初始日', updatedAt: now },
    dataPanelChanges: [{ id: 'proposal', itemId: item.id, itemName: item.name, fieldId: 'stock', fieldName: '数量',
      oldValue: '10', newValue: '11', chapterIndex: 0, reason: '合成正文', status: 'pending', createdAt: now }],
  })
  store.getNovel.mockReturnValue(book)
  store.captureDataPanelEditBaseline.mockReturnValue('opened-data')
  store.captureDataClockBaseline.mockReturnValue('loaded-clock')
  wrapper = shallowMount(DataPanelWorkspace, { global: { renderStubDefaultSlot: true, stubs: { V3Modal: Modal } } })
  return { book, item }
}
type Change = Novel['dataPanelChanges'][number]
function pending(id: string, values: string, extra: Partial<Change> = {}): Change {
  const [oldValue, newValue] = values.split('→')
  return { id, itemId: 'panel', itemName: '合成库存', fieldId: 'stock', fieldName: '数量', oldValue, newValue, chapterIndex: 0,
    reason: '合成正文', status: 'pending', createdAt: now, ...extra }
}
const entries = () => wrapper.findAll('.timeline-entry p').map(row => row.text())
function button(label: string) {
  const found = wrapper.findAll('button').find(value => value.text() === label)
  expect(found, `button ${label}`).toBeDefined()
  return found!
}
function modal(title: string) { return wrapper.findAllComponents(V3Modal).find(value => value.props('title') === title)! }
function nameInput() { return wrapper.findAllComponents(V3Input).find(value => value.attributes('placeholder') === '数据对象名称')! }
async function click(label: string) { await button(label).trigger('click'); await flushPromises() }
beforeEach(() => { vi.resetAllMocks() })
afterEach(() => { wrapper?.unmount() })

describe('data workspace async persistence', () => {
  it('shows source uncertainty while retaining the saved value and an author confirmation path', async () => {
    const { book } = setup()
    book.dataPanelChanges[0].status = 'accepted'
    const { recordDataPanelReference } = await import('@/services/dataPanelReference')
    const previous = JSON.parse(JSON.stringify(book.dataPanels[0]))
    book.dataPanels[0].fields[0].value = '11'
    recordDataPanelReference(book.dataPanels[0], previous, { kind: 'unverified' }, now, 'unverified-value')
    await nextTick()
    expect(wrapper.get('[role="status"]').text()).toContain('部分数据来源需要核对')
    expect(wrapper.get('[role="status"]').text()).toContain('把那一章重新完成一次，原句没动的会自动接上')
    expect(book.dataPanels[0].fields[0].value).toBe('11')
    await wrapper.get('.data-object-card').trigger('click')
    await click('编辑')
    expect(modal('编辑数据').props('show')).toBe(true)
    expect(store.updateDataPanelItem).not.toHaveBeenCalled()
  })
  it('keeps edited fields and the opened baseline through a pending save, failure, conflict and retry', async () => {
    const { book } = setup()
    await wrapper.get('.data-object-card').trigger('click')
    await click('编辑')
    nameInput().vm.$emit('update:value', '作者保留的库存名称')
    const fields = [{ ...book.dataPanels[0].fields[0], value: '42' }]
    wrapper.getComponent(DataPanelFieldEditor).vm.$emit('update:fields', fields)
    store.captureDataPanelEditBaseline.mockReturnValue('background-data')
    let fail!: (error: Error) => void
    store.updateDataPanelItem.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    await click('保存')
    expect(modal('编辑数据').props('show')).toBe(true)
    expect(button('取消').attributes('disabled')).toBeDefined()
    await button('保存').trigger('click')
    await nextTick()
    expect(store.updateDataPanelItem).toHaveBeenCalledTimes(1)
    expect(messages.success).not.toHaveBeenCalled()
    fail(new Error('数据写盘失败')); await flushPromises()
    expect(messages.error).toHaveBeenCalledWith('数据写盘失败')
    expect(nameInput().props('value')).toBe('作者保留的库存名称')
    expect(wrapper.getComponent(DataPanelFieldEditor).props('fields')).toEqual(fields)
    expect(book.dataPanels[0].name).toBe('合成库存')
    store.updateDataPanelItem.mockResolvedValueOnce(false)
    await click('保存')
    expect(messages.warning).toHaveBeenCalledWith(conflict)
    expect(modal('编辑数据').props('show')).toBe(true)
    store.updateDataPanelItem.mockResolvedValueOnce(true)
    await click('保存')
    expect(modal('编辑数据').props('show')).toBe(false)
    expect(store.captureDataPanelEditBaseline).toHaveBeenCalledTimes(1)
    for (const args of store.updateDataPanelItem.mock.calls) {
      expect(args).toEqual(['synthetic-book', 'panel', expect.objectContaining({ name: '作者保留的库存名称', fields: [{ ...fields[0], automationRules: [] }] }), 'opened-data'])
    }
    expect(messages.success).toHaveBeenCalledTimes(1)
  })

  it('keeps a new object form on a null result and only closes it after successful creation', async () => {
    const { item } = setup()
    await click('新建数据')
    nameInput().vm.$emit('update:value', '新合成对象')
    store.captureDataPanelEditBaseline.mockReturnValue('background-data')
    store.addDataPanelItem.mockResolvedValueOnce(null)
    await click('保存')
    expect(modal('新建数据').props('show')).toBe(true)
    expect(nameInput().props('value')).toBe('新合成对象')
    expect(messages.success).not.toHaveBeenCalled()
    store.addDataPanelItem.mockResolvedValueOnce({ ...item, name: '新合成对象' })
    await click('保存')
    expect(modal('新建数据').props('show')).toBe(false)
    expect(store.addDataPanelItem).toHaveBeenCalledTimes(2)
    for (const args of store.addDataPanelItem.mock.calls) expect(args).toEqual(['synthetic-book', expect.objectContaining({ name: '新合成对象' }), 'opened-data'])
  })

  it('preserves a clock draft and its original baseline across background updates and failed saves', async () => {
    const { book } = setup()
    const day = wrapper.getComponent(V3Number)
    const label = wrapper.findAllComponents(V3Input).find(value => value.attributes('placeholder') === '显示名称（可选）')!
    day.vm.$emit('update:value', 8); label.vm.$emit('update:value', '作者指定日')
    book.storyClock = { currentDay: 20, label: '后台时钟', updatedAt: now }
    store.captureDataClockBaseline.mockReturnValue('background-clock')
    await nextTick()
    expect(day.props('value')).toBe(8); expect(label.props('value')).toBe('作者指定日')
    store.setStoryClock.mockRejectedValueOnce(new Error('时钟写盘失败'))
    await click('确认故事起点')
    expect(messages.error).toHaveBeenCalledWith('时钟写盘失败')
    expect(store.setStoryClock).toHaveBeenLastCalledWith(book.id, 8, '作者指定日', 'loaded-clock')
    store.setStoryClock.mockResolvedValueOnce(null)
    await click('确认故事起点')
    expect(day.props('value')).toBe(8); expect(label.props('value')).toBe('作者指定日')
    expect(messages.success).not.toHaveBeenCalled()
    store.captureDataClockBaseline.mockReturnValue('saved-clock')
    store.setStoryClock.mockResolvedValue({ currentDay: 8, label: '作者指定日', updatedAt: now,
      origin: { id: 'origin', day: 8, label: '作者指定日', confirmedAt: now, source: 'author' } })
    await click('确认故事起点')
    day.vm.$emit('update:value', 9)
    await click('确认故事起点')
    expect(store.setStoryClock).toHaveBeenLastCalledWith(book.id, 9, '作者指定日', 'saved-clock')
    expect(store.queueAutomaticDataPanelChanges).not.toHaveBeenCalled()
  })

  it('retains the selected historical version after failure and sends the opening baseline on retry', async () => {
    setup()
    await wrapper.get('[title="查看历史版本"]').trigger('click')
    store.captureDataPanelEditBaseline.mockReturnValue('changed-data')
    store.restoreDataPanelVersion.mockRejectedValueOnce(new Error('恢复写盘失败')).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await click('恢复此版本')
    expect(messages.error).toHaveBeenCalledWith('恢复写盘失败')
    expect(modal('数据面板版本').props('show')).toBe(true)
    expect(modal('数据面板版本').getComponent(V3Select).props('value')).toBe('version')
    await click('恢复此版本')
    expect(modal('数据面板版本').props('show')).toBe(true)
    await click('恢复此版本')
    expect(modal('数据面板版本').props('show')).toBe(false)
    for (const args of store.restoreDataPanelVersion.mock.calls) expect(args).toEqual(['synthetic-book', 'panel', 'version', 'opened-data'])
  })

  it('retains the selected object after delete failure and uses the confirmation-opening baseline', async () => {
    setup()
    await wrapper.get('.data-object-card').trigger('click')
    await wrapper.get('[title="删除数据"]').trigger('click')
    expect(dialog.warning).toHaveBeenCalledTimes(1)
    const confirm = () => dialog.warning.mock.calls[0][0].onPositiveClick()
    store.captureDataPanelEditBaseline.mockReturnValue('changed-data')
    store.deleteDataPanelItem.mockRejectedValueOnce(new Error('删除写盘失败')).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    confirm(); await flushPromises()
    expect(messages.error).toHaveBeenCalledWith('删除写盘失败')
    expect(wrapper.find('.selected-data-detail').exists()).toBe(true)
    confirm(); await flushPromises()
    expect(messages.success).not.toHaveBeenCalled()
    confirm(); await flushPromises()
    expect(wrapper.find('.selected-data-detail').exists()).toBe(false)
    for (const args of store.deleteDataPanelItem.mock.calls) expect(args).toEqual(['synthetic-book', 'panel', 'opened-data'])
  })

  it.each([['应用', 'applyDataPanelChange'], ['忽略', 'rejectDataPanelChange']] as const)('awaits %s, exposes failures and allows retry', async (label, action) => {
    setup()
    let settle!: (value: boolean) => void
    store[action].mockImplementationOnce(() => new Promise(resolve => { settle = resolve }))
    await click(label)
    expect(messages.success).not.toHaveBeenCalled()
    expect(button(label).attributes('disabled')).toBeDefined()
    settle(false); await flushPromises()
    expect(messages.warning).toHaveBeenCalledWith(conflict)
    store[action].mockRejectedValueOnce(new Error('提案写盘失败'))
    await click(label)
    expect(messages.error).toHaveBeenCalledWith('提案写盘失败')
    store[action].mockResolvedValueOnce(true)
    await click(label)
    expect(messages.success).toHaveBeenCalledTimes(1)
  })

  it('重新确认本章时间后，结束日变了才提示后面的章要重新核对', async () => {
    const { book } = setup()
    const novel = book as unknown as Novel
    const second: Chapter = { ...chapter, id: 'chapter-2', chapterIndex: 1, title: '第二章' }
    novel.storyClock = undefined
    novel.chapters = [chapter, second]
    let sequence = 0
    const confirm = (input: Omit<StoryTimeConfirmation, 'source'>) => {
      recordStoryTime(novel, { ...input, source: 'author' }, now, () => `time-${++sequence}`)
      return novel.storyClock
    }
    confirm({ chapterId: chapter.id, chapterIndex: 0, content: chapter.content, mode: 'absolute', startDay: 0, endDay: 1 })
    confirm({ chapterId: second.id, chapterIndex: 1, content: second.content, mode: 'relative', elapsedDays: 1 })
    store.confirmChapterStoryTime.mockImplementation(async (_id, input) => confirm(input))
    await click('重新读取来源')
    const day = (index: number) => wrapper.findAllComponents(V3Number)[index]
    for (const [start, end, text] of [[0.5, 1, '本章时间已确认'], [0.5, 2, '本章时间已确认。结束日变了，后面接着算的章要重新核对']] as const) {
      day(1).vm.$emit('update:value', start); day(2).vm.$emit('update:value', end)
      await wrapper.get('.m-check input').setValue(true)
      await click('确认本章时间')
      expect(messages.success).toHaveBeenLastCalledWith(text)
    }
    expect(messages.error).not.toHaveBeenCalled()
  })

  it('shows every object with pending changes first, oldest on top', async () => {
    const { book } = setup()
    // 新提取的插在最前，同一批时间相同。
    book.dataPanelChanges = [pending('c', '3 → 2'), pending('b', '6 → 3'), pending('a', '未记录 → 角色', { itemId: 'new:角色:宋迟', itemName: '宋迟' }),
      pending('old', '9 → 6', { status: 'accepted' })]
    wrapper.unmount()
    wrapper = shallowMount(DataPanelWorkspace, { global: { renderStubDefaultSlot: true, stubs: { V3Modal: Modal } } })
    expect(wrapper.find('.selected-data-detail').exists()).toBe(false)
    expect(wrapper.findAll('.change-timeline h4').map(row => row.text())).toEqual(['待确认', '处理过的'])
    expect(entries()).toEqual(['未记录  →  角色', '6  →  3', '3  →  2', '9  →  6'])

    await wrapper.get('.data-object-card').trigger('click')
    expect(entries()).toEqual(['6  →  3', '3  →  2', '9  →  6'])
    expect(wrapper.get('.timeline-hidden').text()).toContain('还有 1 条待确认')
    await click('全部显示')
    expect(entries()).toHaveLength(4)
    expect(wrapper.find('.timeline-hidden').exists()).toBe(false)
  })

  it('keeps the remaining pending changes visible after the first object is created', async () => {
    const { book, item } = setup()
    book.dataPanels = []
    book.dataPanelChanges = [pending('b', '未记录 → 道具', { itemId: 'new:道具:钥匙' }), pending('a', '未记录 → 资源', { itemId: 'new:资源:合成库存' })]
    wrapper.unmount()
    wrapper = shallowMount(DataPanelWorkspace, { global: { renderStubDefaultSlot: true, stubs: { V3Modal: Modal } } })
    book.dataPanelChanges[1].status = 'accepted'; book.dataPanels = [item]
    await nextTick()
    expect(entries()).toHaveLength(2)
    expect(wrapper.find('.timeline-hidden').exists()).toBe(false)
  })

  it('explains what to handle first and disables only the blocked change', async () => {
    const first = pending('a', '6→3'), rows = [pending('f', '未记录→2', { fieldName: '产地' }), pending('e', '7→1'), pending('d', '7→4'), pending('c', '7→9', { chapterIndex: 1 }), pending('b', '3→2'), first]
    proposalBlock.mockImplementation((_novel: Novel, change: Change) => ({ b: { kind: 'earlier', change: first }, c: { kind: 'earlier', change: first },
      d: { kind: 'later', chapterIndex: 1 }, e: { kind: 'value', current: '6' }, f: { kind: 'exists' } } as Record<string, unknown>)[change.id] ?? null)
    const { book } = setup()
    book.dataPanelChanges = rows
    await nextTick()
    const row = (id: number) => wrapper.findAll('.timeline-entry')[id]
    expect(row(0).get('.pri').attributes('disabled')).toBeUndefined()
    expect(row(0).find('.change-block').exists()).toBe(false)
    expect(row(1).get('.change-block').text()).toBe('要按先后来：先处理「6 → 3」，再应用这条。')
    expect(row(2).get('.change-block').text()).toBe('第 2 章已经改过这里，这条更早，只能忽略。')
    expect(row(3).get('.change-block').text()).toContain('现在记的是「6」，和这条的「7」对不上')
    expect(row(4).get('.change-block').text()).toContain('「产地」已经记在数据面板里了')
    expect(row(5).get('.change-block').text()).toBe('要按先后来：先处理第 1 章的「6 → 3」，再应用这条。')
    for (const id of [1, 2, 3, 4, 5]) {
      expect(row(id).get('.pri').attributes('disabled')).toBeDefined()
      expect(row(id).findAll('button')[1].attributes('disabled')).toBeUndefined()
    }
  })

  it('folds a whole-chapter reason until the author opens it', async () => {
    const { book } = setup()
    const reason = '灯油又少了一两。'.repeat(40)
    book.dataPanelChanges = [pending('a', '6 → 5', { reason })]
    await nextTick()
    const text = () => wrapper.get('.timeline-entry small').text()
    expect(text().length).toBeLessThan(140)
    await click('看全部依据')
    expect(text()).toContain(reason)
    await click('收起')
    expect(text().length).toBeLessThan(140)
  })
})
