// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { ChapterPlan, Novel } from '@/types/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useNovelStore } from '@/stores/novel'
import { useConfigStore, type ModelConfig } from '@/stores/config'
import type { ChapterOutlineCandidate } from '@/types/reconstruction'
import ChapterOutlinePanel from './ChapterOutlinePanel.vue'
import { generateStageOutlineCandidates } from './outlineGeneration'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }))
const success = toast.success
vi.mock('@/v3/feedback', async importOriginal => ({ ...await importOriginal<object>(), useMessage: () => toast }))

const plan = (number: number, ending: string): ChapterPlan => ({ id: 'plan-' + number, horizon: 'near', title: '细纲' + number, objective: '', summary: '',
  beats: [], targetChapterStart: number - 1, targetChapterEnd: number - 1, relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'user',
  createdAt: '', updatedAt: 'u' + number,
  outline: { plot: `第${number}章剧情。`, keyEvents: ['甲'], endingState: ending, castCharacterIds: [], mustHappen: [], withheldReveals: [] } })
function book(): Novel {
  return { id: 'book', chapters: [{ id: 'c2', chapterIndex: 1, title: '雨夜', wordCount: 1200, content: '正文' }],
    characters: [{ id: 'p1', name: '林澈' }, { id: 'p2', name: '沈砚' }],
    chapterPlans: [plan(1, '他把信藏进袖子。'), plan(2, '他决定连夜出城。'), plan(3, '城门洞开。')] } as unknown as Novel
}

describe('本章细纲面板', () => {
  beforeEach(() => { setActivePinia(createPinia()); Object.values(toast).forEach(fn => fn.mockReset()) })

  it('原纲导入的章节只有目标时，查看和补成细纲都带上该目标', async () => {
    const novel = book()
    const goal = '陈江在旧档案里比对两份乘客名单。'
    novel.chapterPlans = [{ ...plan(3, ''), outline: undefined, title: '回声', objective: goal }]
    const wrapper = mount(ChapterOutlinePanel, { props: { novel, chapterNumber: 3 } })
    expect(wrapper.get('.ol-sec h4').text()).toContain('章节目标')
    expect(wrapper.get('.ol-plot').text()).toBe(goal)
    await wrapper.findAll('button').find(button => button.text().includes('补成细纲'))!.trigger('click')
    expect(wrapper.get('textarea[aria-label="剧情"]').element).toHaveProperty('value', goal)
    expect(novel.chapterPlans[0].outline).toBeUndefined()
    wrapper.unmount()
  })

  it('显示章末落点和前后章，并说明导出不带细纲', () => {
    const wrapper = mount(ChapterOutlinePanel, { props: { novel: book(), chapterNumber: 2 } })
    expect(wrapper.get('h3').text()).toBe('第 2 章 · 细纲2')
    expect(wrapper.get('.ol-end').text()).toBe('他决定连夜出城。')
    expect(wrapper.get('.ol-near').text()).toContain('上一章落点他把信藏进袖子。')
    expect(wrapper.get('.ol-near').text()).toContain('下一章开场第3章剧情。')
    expect(wrapper.text()).toContain('复制、导出小说只取正文，不带细纲')
  })

  it('编辑：回车加事件、空行退格删掉，保存时带上原版本并提示下一章核对开场', async () => {
    const workspace = useReconstructionWorkspaceStore()
    const save = vi.spyOn(workspace, 'saveChapterOutline').mockResolvedValue({} as ChapterPlan)
    const wrapper = mount(ChapterOutlinePanel, { props: { novel: book(), chapterNumber: 2 }, attachTo: document.body })
    await wrapper.findAll('button').find(item => item.text().includes('编辑'))!.trigger('click')
    const first = wrapper.get('[data-kind="keyEvents"] textarea')
    await first.trigger('keydown', { key: 'Enter' })
    expect(wrapper.findAll('[data-kind="keyEvents"] textarea')).toHaveLength(2)
    await wrapper.findAll('[data-kind="keyEvents"] textarea')[1].trigger('keydown', { key: 'Backspace' })
    expect(wrapper.findAll('[data-kind="keyEvents"] textarea')).toHaveLength(1)
    await wrapper.get('textarea[aria-label="章末落点"]').setValue('他留在城里。')
    await wrapper.findAll('.ol-person').find(item => item.text().includes('沈砚'))!.trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('book', { planId: 'plan-2', chapterNumber: 2, title: '细纲2', expectedUpdatedAt: 'u2',
      outline: { plot: '第2章剧情。', keyEvents: ['甲'], endingState: '他留在城里。', viewpointCharacterId: undefined,
        castCharacterIds: ['p2'], mustHappen: [], withheldReveals: [] } })
    expect(success).toHaveBeenCalledWith('已保存。第 3 章的开场依赖本章落点，已提示核对')
    expect(wrapper.find('form').exists()).toBe(false)
    wrapper.unmount()
  })

  it('手写细纲时可以只填名字新建人物，建好直接加进本章出场', async () => {
    const workspace = useReconstructionWorkspaceStore()
    const save = vi.spyOn(workspace, 'saveChapterOutline').mockResolvedValue({} as ChapterPlan)
    const novel = book()
    const add = vi.spyOn(useNovelStore(), 'addCharacter').mockImplementation(async (_id, data) => {
      const person = { id: 'p3', name: data.name } as Novel['characters'][number]
      novel.characters.push(person)
      return person
    })
    const wrapper = mount(ChapterOutlinePanel, { props: { novel, chapterNumber: 2 } })
    await wrapper.findAll('button').find(item => item.text().includes('编辑'))!.trigger('click')
    await wrapper.get('.ol-new').trigger('click')
    const addButton = () => wrapper.findAll('.ol-add button').find(item => item.text() === '加进本章')!
    expect(addButton().attributes('disabled')).toBeDefined()
    await wrapper.get('input[aria-label="新人物姓名"]').setValue('顾行舟')
    await wrapper.get('input[aria-label="新人物身份"]').setValue('镇海司旧吏')
    await addButton().trigger('click')
    await flushPromises()
    expect(add).toHaveBeenCalledWith('book', { name: '顾行舟', identity: '镇海司旧吏', firstAppearChapter: 1 })
    expect(wrapper.find('.ol-add').exists()).toBe(false)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(save.mock.calls[0][1].outline.castCharacterIds).toEqual(['p3'])
  })

  it('候选采纳后才生效；上一章落点改了的提醒可以标为已核对', async () => {
    const workspace = useReconstructionWorkspaceStore()
    vi.spyOn(workspace, 'getChapterOutlineCandidates').mockReturnValue([{ id: 'cand', chapterNumber: 2, title: '新', baseVersion: 'v',
      source: 'ai', status: 'pending', createdAt: '', outline: { plot: '候选剧情。', keyEvents: ['翻墙', '对质'], endingState: '他被拦在城门口。',
        viewpointCharacterId: 'p2', castCharacterIds: ['p2', 'p1'], mustHappen: [], withheldReveals: [] } }])
    vi.spyOn(workspace, 'getOutlineOpeningChecks').mockReturnValue([{ chapterNumber: 2, fromPlanId: 'plan-1', createdAt: '' }])
    const adopt = vi.spyOn(workspace, 'adoptChapterOutlineCandidates').mockResolvedValue([])
    const dismiss = vi.spyOn(workspace, 'dismissOutlineOpeningCheck').mockResolvedValue(undefined)
    const wrapper = mount(ChapterOutlinePanel, { props: { novel: book(), chapterNumber: 2 } })
    expect(wrapper.get('.ol-impact').text()).toContain('第 1 章的章末落点改了现在是「他把信藏进袖子。」')
    await wrapper.findAll('button').find(item => item.text() === '已核对')!.trigger('click')
    expect(dismiss).toHaveBeenCalledWith('book', 2, 'plan-1')
    const cand = wrapper.get('.ol-cand')
    expect(cand.text()).toContain('候选剧情。')
    expect(cand.findAll('.ol-steps li').map(item => item.text())).toEqual(['翻墙', '对质'])
    expect(cand.text()).toContain('他被拦在城门口。')
    expect(cand.text()).toContain('视角：沈砚 · 出场：沈砚、林澈')
    await wrapper.findAll('button').find(item => item.text() === '采纳，替换本章细纲')!.trigger('click')
    await flushPromises()
    expect(adopt).toHaveBeenCalledWith('book', ['cand'])
    expect(success).toHaveBeenCalledWith('已采纳。第 3 章的开场依赖本章落点，已提示核对')
  })

  it('列出本章的情节线与伏笔，可以写进必须发生', async () => {
    const workspace = useReconstructionWorkspaceStore()
    const save = vi.spyOn(workspace, 'saveChapterOutline').mockResolvedValue({} as ChapterPlan)
    const novel = { ...book(), storyArcs: [{ id: 'a', title: '旧案线', status: 'active', nodes: [{ id: 'n', title: '账册露头', targetChapter: 1, status: 'pending' }] }],
      eventLog: [{ id: 'e', type: '伏笔', title: '铜钥匙', chapterIndex: 0, targetChapter: 0, status: 'planted' }] } as unknown as Novel
    const wrapper = mount(ChapterOutlinePanel, { props: { novel, chapterNumber: 2 } })
    const rows = wrapper.findAll('.ol-thread')
    expect(rows.map(row => row.find('.k').text())).toEqual(['情节线 · 本章', '伏笔 · 超期（原计划第 1 章）'])
    await rows[0].get('button').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('book', expect.objectContaining({ planId: 'plan-2', expectedUpdatedAt: 'u2',
      outline: expect.objectContaining({ mustHappen: ['旧案线：账册露头'] }) }))
    await wrapper.get('.ol-threads .m-link').trigger('click')
    expect(wrapper.emitted('board')).toHaveLength(1)
  })

  it('没有细纲时可以手写', async () => {
    const wrapper = mount(ChapterOutlinePanel, { props: { novel: book(), chapterNumber: 9 } })
    expect(wrapper.get('.ol-empty').text()).toContain('第 9 章还没有细纲')
    await wrapper.findAll('button').find(item => item.text().includes('手写细纲'))!.trigger('click')
    expect(wrapper.find('form').exists()).toBe(true)
  })

  it('AI 按钮随本章情况变：有正文按正文整理，有细纲重写，都没有就写本章细纲', () => {
    const label = (chapterNumber: number) => mount(ChapterOutlinePanel, { props: { novel: book(), chapterNumber } })
      .findAll('button').find(item => item.text().startsWith('AI'))!.text()
    expect(label(2)).toBe('AI 按正文整理')
    expect(label(3)).toBe('AI 重写')
    expect(label(9)).toBe('AI 写本章细纲')
  })

  it('AI 写细纲：写的时候按钮显示正在写并能停止，写完提示采纳后才生效', async () => {
    const model = { id: 'outline-model' } as ModelConfig
    vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue(model)
    const workspace = useReconstructionWorkspaceStore()
    let finish!: () => void
    const generate = vi.spyOn(workspace, 'generateChapterOutlineCandidates').mockImplementation(() =>
      new Promise(resolve => { finish = () => resolve([{} as ChapterOutlineCandidate]) }))
    const wrapper = mount(ChapterOutlinePanel, { props: { novel: book(), chapterNumber: 3 } })
    await wrapper.findAll('button').find(item => item.text() === 'AI 重写')!.trigger('click')
    expect(generate).toHaveBeenCalledWith('book', [3], model, expect.any(AbortSignal), expect.any(Function))
    const busy = wrapper.findAll('button').find(item => item.text() === 'AI 正在重写…')!
    expect(busy.attributes('disabled')).toBeDefined()
    expect(busy.attributes('aria-busy')).toBe('true')
    // 换到别的章再回来，仍然显示正在写
    await wrapper.setProps({ chapterNumber: 9 })
    expect(wrapper.findAll('button').some(item => item.text() === '停止')).toBe(false)
    await wrapper.setProps({ chapterNumber: 3 })
    expect(wrapper.findAll('button').some(item => item.text() === '停止')).toBe(true)
    finish()
    await flushPromises()
    expect(success).toHaveBeenCalledWith('第 3 章的细纲候选写好了，采纳后才用于起草')
    expect(wrapper.findAll('button').some(item => item.text() === '停止')).toBe(false)
  })

  it('AI 写细纲：点停止就中断，不留候选；没配大纲模型时先提示去设置', async () => {
    const config = useConfigStore()
    const workspace = useReconstructionWorkspaceStore()
    const generate = vi.spyOn(workspace, 'generateChapterOutlineCandidates').mockImplementation((_id, _numbers, _model, signal) =>
      new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))))
    vi.spyOn(config, 'getModelForTask').mockReturnValue(null)
    const wrapper = mount(ChapterOutlinePanel, { props: { novel: book(), chapterNumber: 9 } })
    await wrapper.findAll('button').find(item => item.text() === 'AI 写本章细纲')!.trigger('click')
    expect(toast.warning).toHaveBeenCalledWith('请先在设置中配置大纲模型')
    expect(generate).not.toHaveBeenCalled()

    vi.spyOn(config, 'getModelForTask').mockReturnValue({ id: 'm' } as ModelConfig)
    await wrapper.findAll('button').find(item => item.text() === 'AI 写本章细纲')!.trigger('click')
    await wrapper.findAll('button').find(item => item.text() === '停止')!.trigger('click')
    await flushPromises()
    expect(toast.info).toHaveBeenCalledWith('已停止，本章细纲没有变')
    expect(toast.error).not.toHaveBeenCalled()
    expect(wrapper.findAll('button').find(item => item.text().startsWith('AI'))!.text()).toBe('AI 写本章细纲')
  })

  it('本章正在随阶段一起排时，AI 按钮写出阶段进度，停止会停下整个阶段', async () => {
    vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue({ id: 'm' } as ModelConfig)
    let signal!: AbortSignal
    vi.spyOn(useReconstructionWorkspaceStore(), 'generateChapterOutlineCandidates').mockImplementation((_id, _numbers, _model, given) =>
      new Promise((_resolve, reject) => { signal = given!; given!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))) }))
    const running = generateStageOutlineCandidates('book', 's1', [3, 4])
    const wrapper = mount(ChapterOutlinePanel, { props: { novel: book(), chapterNumber: 3 } })
    const ai = wrapper.findAll('button').find(item => item.text().startsWith('AI'))!
    expect(ai.text()).toBe('AI 正在排本阶段（1/2）…')
    expect(ai.attributes('disabled')).toBeDefined()
    await wrapper.findAll('button').find(item => item.text() === '停止')!.trigger('click')
    await running
    expect(signal.aborted).toBe(true)
    expect(toast.info).toHaveBeenCalledWith('已停止，本阶段细纲没有变')
  })
})
