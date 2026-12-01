// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { FullImportJob, ImportDraft } from '@/services/manuscriptFullImport'
import FullImportPlanDialog from './FullImportPlanDialog.vue'
import FullImportResultsDialog from './FullImportResultsDialog.vue'

const store = vi.hoisted(() => ({
  estimateFull: vi.fn(), createFull: vi.fn(), startFull: vi.fn(), applyFullDraft: vi.fn(), discardFullDraft: vi.fn(),
}))
const dialog = vi.hoisted(() => ({ warning: vi.fn() }))
const novel = vi.hoisted(() => ({
  id: 'book', outline: '', chapters: [{ id: 'c1', chapterIndex: 0 }, { id: 'c2', chapterIndex: 1 }, { id: 'c5', chapterIndex: 4 }],
  volumes: [{ id: 'v1', title: '第一卷', summary: '旧概要', keyTurningPoints: '', characterChanges: '' }],
  settings: { worldBuilding: { worldType: '', worldScale: '', socialStructure: '', techLevel: '', specialRules: '' },
    powerSystem: { systemName: '', levelHierarchy: '', combatStyleDesc: '', auxiliarySystems: '' },
    coreConflict: { mainConflict: '', mainVillain: '', factionConflicts: '', coreSuspense: '' }, otherSettings: '' },
}))
vi.mock('@/stores/manuscriptImport', () => ({ useManuscriptImportStore: () => store }))
vi.mock('@/stores/novel', () => ({ useNovelStore: () => ({ getNovel: () => novel }) }))
vi.mock('@/v3/feedback', () => ({ useDialog: () => dialog, useMessage: () => ({ success: vi.fn(), error: vi.fn() }) }))

const estimate = { requests: 12, sendChars: 34000, inputTokens: 20000, outputTokens: 8000, minutes: [2, 6],
  originalChapters: 5, summaryChapters: 5, missingSummaries: 1, units: [{ id: 'extract:c1:0' }] }

const RouterLink = { props: ['to'], template: '<a><slot /></a>' }
const mounted: Array<{ unmount: () => void }> = []
afterEach(() => { mounted.splice(0).forEach(wrapper => wrapper.unmount()) })
beforeEach(() => { vi.clearAllMocks(); store.estimateFull.mockReturnValue(estimate) })

describe('FullImportPlanDialog', () => {
  function open() {
    const wrapper = mount(FullImportPlanDialog, { props: { show: true, summaryJobId: 'summary', chapterCount: 5 } })
    mounted.push(wrapper)
    return wrapper
  }

  it('打开即预估，提示会读取原文并给出默认上限', () => {
    const wrapper = open()
    expect(store.estimateFull).toHaveBeenCalledWith('summary', expect.objectContaining({ items: ['characters', 'settings', 'outline', 'foreshadowing'], concurrency: 2 }))
    expect(wrapper.text()).toContain('会读取 5 章的原文，花费较多')
    expect(wrapper.text()).toContain('有 1 章还没有摘要')
    expect((wrapper.find('input[aria-label="Token 上限"]').element as HTMLInputElement).value).toBe('40000')
  })

  it('只勾大纲时说明不发送原文，全部取消时不能开始', async () => {
    const wrapper = open()
    const boxes = wrapper.findAll('.fi-item input')
    for (const index of [0, 1, 3]) await boxes[index].setValue(false)
    expect(wrapper.text()).toContain('只读取章节摘要，不发送原文')
    await boxes[2].setValue(false)
    expect(wrapper.text()).toContain('至少勾选一项')
    expect(wrapper.find('.m-btn.zhu').attributes('disabled')).toBeDefined()
  })

  it('选「最近 N 章」后带上 recentCount，开始时建任务并启动', async () => {
    store.createFull.mockResolvedValue({ id: 'full' })
    const wrapper = open()
    await wrapper.findAll('input[type="radio"]')[1].setValue(true)
    expect(store.estimateFull).toHaveBeenLastCalledWith('summary', expect.objectContaining({ recentCount: 5 }))
    await wrapper.find('.m-btn.zhu').trigger('click')
    await flushPromises()
    expect(store.createFull).toHaveBeenCalledWith('summary', expect.objectContaining({ recentCount: 5, budgetTokens: 40000 }), estimate.units)
    expect(store.startFull).toHaveBeenCalledWith('full')
    expect(wrapper.emitted('update:show')).toEqual([[false]])
  })
})

describe('FullImportResultsDialog', () => {
  const draft = (id: string, target: ImportDraft['target'], proposedValue: string, baseValue = ''): ImportDraft =>
    ({ id, target, baseValue, proposedValue, chapterIds: ['c1', 'c2'], evidence: [], status: 'pending' })
  function open(drafts: ImportDraft[]) {
    const job = { id: 'full', novelId: 'book', publishedCandidateIds: ['a', 'b'], unverified: 3, units: [], drafts } as unknown as FullImportJob
    const wrapper = mount(FullImportResultsDialog, { props: { show: true, job }, global: { stubs: { RouterLink } } })
    mounted.push(wrapper)
    return wrapper
  }

  it('按类别列出草稿，有现值时并排对照', () => {
    const wrapper = open([
      draft('setting:powerSystem.systemName', { kind: 'setting', path: 'powerSystem.systemName' }, '灯术'),
      draft('volume:v1:summary', { kind: 'volume', volumeId: 'v1', field: 'summary' }, '新概要', '旧概要'),
    ])
    expect(wrapper.text()).toContain('2条人物与伏笔候选')
    expect(wrapper.text()).toContain('3条在原文里找不到对应句子')
    expect(wrapper.findAll('.fr-group h3').map(node => node.text())).toEqual(['世界设定', '分卷'])
    expect(wrapper.text()).toContain('体系名称')
    expect(wrapper.text()).toContain('第一卷 · 概要')
    expect(wrapper.text()).toContain('依据 第 1、2 章')
    expect(wrapper.findAll('.fr-text.current').map(node => node.text())).toEqual(['旧概要'])
  })

  it('采纳用编辑后的文字；冲突后改为覆盖采纳', async () => {
    store.applyFullDraft.mockResolvedValueOnce('conflict').mockResolvedValueOnce('applied')
    const wrapper = open([draft('outline', { kind: 'outline' }, '# 总纲')])
    await wrapper.find('textarea').setValue('# 改过的总纲')
    await wrapper.find('.fr-actions .pri').trigger('click')
    await flushPromises()
    expect(store.applyFullDraft).toHaveBeenLastCalledWith('full', 'outline', '# 改过的总纲', false)
    expect(wrapper.text()).toContain('你改过这一项')
    expect(wrapper.find('.fr-actions .pri').text()).toBe('覆盖采纳')
    await wrapper.find('.fr-actions .pri').trigger('click')
    await flushPromises()
    expect(store.applyFullDraft).toHaveBeenLastCalledWith('full', 'outline', '# 改过的总纲', true)
  })

  it('丢弃前先确认', async () => {
    const wrapper = open([draft('outline', { kind: 'outline' }, '# 总纲')])
    await wrapper.find('.fr-actions .danger').trigger('click')
    expect(store.discardFullDraft).not.toHaveBeenCalled()
    dialog.warning.mock.calls[0][0].onPositiveClick()
    expect(store.discardFullDraft).toHaveBeenCalledWith('full', 'outline')
  })
})
