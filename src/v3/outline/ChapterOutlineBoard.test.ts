// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { ChapterPlan, Novel } from '@/types/novel'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useConfigStore, type ModelConfig } from '@/stores/config'
import type { ChapterOutlineCandidate } from '@/types/reconstruction'
import { dialogs, runDialogAction, useMessage } from '@/v3/feedback'
import type { SuggestedStage } from '@/services/volumeStageSuggestion'
import ChapterOutlineBoard from './ChapterOutlineBoard.vue'
import { stageSuggestion } from './stageSuggestion'

const push = vi.hoisted(() => vi.fn())
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
const suggest = vi.hoisted(() => vi.fn())
vi.mock('@/services/volumeStageSuggestion', () => ({ suggestVolumeStages: suggest }))

const plan = (number: number, ending: string, extra: Partial<ChapterPlan> = {}): ChapterPlan => ({ id: 'plan-' + number, horizon: 'near', title: `第${number}章 标题${number}`,
  objective: '', summary: '', beats: [], targetChapterStart: number - 1, targetChapterEnd: number - 1, relatedArcIds: [], relatedEventIds: [], status: 'planned',
  source: 'user', createdAt: '', updatedAt: 'u' + number,
  outline: { plot: `第${number}章剧情。`, keyEvents: [], endingState: ending, viewpointCharacterId: 'p1', castCharacterIds: [], mustHappen: [], withheldReveals: [] }, ...extra })
/** 第 1 卷的第 1–2 章划成一个阶段，第 3 章未分阶段。 */
function staged(): Novel {
  const novel = book()
  novel.volumes[0].stages = [{ id: 's1', title: '渡口旧账', targetChapterStart: 0, targetChapterEnd: 1, endChange: '他决定留在雾港。' }]
  return novel
}
/** 第 1 卷 1–3 章整段是一个阶段：第 1 章有细纲，第 2 章有候选，第 3 章什么都没有。 */
function arranging(): Novel {
  const novel = book()
  novel.chapterPlans = [plan(1, '他回到雾港。')]
  novel.volumes[0].stages = [{ id: 's1', title: '渡口旧账', targetChapterStart: 0, targetChapterEnd: 2, endChange: '' }]
  return novel
}
const candidate = (id: string, chapterNumber: number, createdAt: string, source: ChapterOutlineCandidate['source'] = 'ai') => ({ id, chapterNumber, createdAt, source,
  title: '候选', baseVersion: '', status: 'pending', outline: { plot: '候选剧情。', keyEvents: [], endingState: '', castCharacterIds: [], mustHappen: [], withheldReveals: [] } }) as ChapterOutlineCandidate
function book(): Novel {
  return { id: 'book', volumes: [{ id: 'v1', volumeIndex: 0, title: '潮生', estimatedChapters: 3 }, { id: 'v2', volumeIndex: 1, title: '城门', estimatedChapters: 2 }],
    chapters: [{ id: 'c1', chapterIndex: 0, title: '第1章 渡口', wordCount: 1500, content: '正文', volumeIndex: 0 }, { id: 'c2', chapterIndex: 1, title: '第2章 账房', wordCount: 900, content: '正文', volumeIndex: 0 }],
    characters: [{ id: 'p1', name: '沈砚' }],
    chapterPlans: [plan(1, '他回到雾港。'), plan(2, '他发现账被改过。'), plan(3, '')],
    storyArcs: [{ id: 'a', title: '旧案线', status: 'active', nodes: [{ id: 'n', title: '账册露头', targetChapter: 1, status: 'pending' }] }],
    eventLog: [{ id: 'e', type: '伏笔', title: '铜钥匙', chapterIndex: 0, targetChapter: 1, status: 'planted' }] } as unknown as Novel
}

describe('结构页逐章细纲三栏', () => {
  beforeEach(() => { setActivePinia(createPinia()); push.mockReset(); suggest.mockReset(); dialogs.splice(0); stageSuggestion.current = undefined })

  it('左栏按预计章数排出各卷，中间栏列本卷每章的标题、落点和标记', () => {
    const workspace = useReconstructionWorkspaceStore()
    vi.spyOn(workspace, 'getChapterOutlineCandidates').mockReturnValue([{ id: 'x', chapterNumber: 3, status: 'pending' }] as never)
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: book(), chapterNumber: 2 } })
    const volumes = wrapper.findAll('.ob-vrow')
    // 左栏序号在印章里，卷名不再重复「第 N 卷」；中间栏标题带序号
    expect(volumes.map(item => item.find('.ob-vt').text())).toEqual(['潮生第 1–3 章', '城门第 4–5 章'])
    expect(volumes.map(item => item.find('.ob-seal').text())).toEqual(['一', '二'])
    expect(wrapper.get('.ob-chapters h2').text()).toBe('第 1 卷 · 潮生 · 章节')
    expect(volumes[0].classes()).toContain('sel')
    expect(volumes[0].text()).toContain('正在写')
    expect(volumes[0].text()).toContain('细纲 3 章')
    const rows = wrapper.findAll('.ob-ch')
    expect(rows).toHaveLength(3)
    expect(rows[1].text()).toContain('沈砚视角')
    expect(rows[1].find('.c b').text()).toBe('标题2')
    expect(rows[1].find('.end').text()).toBe('→ 他发现账被改过。')
    expect(rows[1].find('.m').text()).toBe('已写 900 字线 1伏笔 1')
    expect(rows[1].attributes('aria-selected')).toBe('true')
    expect(rows[2].text()).toContain('细纲还没写章末落点')
    expect(rows[2].find('.m').text()).toBe('待写候选 1')
    expect(wrapper.get('.ob-detail h3').text()).toBe('第 2 章 · 标题2')
  })

  it('点卷选到该卷第一章，单击章行选中，双击打开正文', async () => {
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: book(), chapterNumber: 2 } })
    await wrapper.findAll('.ob-vrow')[1].trigger('click')
    expect(wrapper.emitted('select')![0]).toEqual([4])
    await wrapper.findAll('.ob-ch')[0].trigger('click')
    expect(wrapper.emitted('select')![1]).toEqual([1])
    await wrapper.findAll('.ob-ch')[0].trigger('dblclick')
    expect(push).toHaveBeenCalledWith('/write/book/c1')
    await wrapper.findAll('button').find(item => item.text() === '打开正文')!.trigger('click')
    expect(push).toHaveBeenLastCalledWith('/write/book/c2')
  })

  it('下一章还没建正文时可以开始写，用细纲标题建章后打开', async () => {
    const novels = useNovelStore()
    const add = vi.spyOn(novels, 'addChapter').mockReturnValue({ id: 'c3' } as never)
    vi.spyOn(novels, 'saveNovelNow').mockResolvedValue(undefined as never)
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: book(), chapterNumber: 3 } })
    await wrapper.findAll('button').find(item => item.text() === '开始写这一章')!.trigger('click')
    await flushPromises()
    expect(add).toHaveBeenCalledWith('book', { volumeIndex: 0, title: '第3章 标题3' })
    expect(push).toHaveBeenCalledWith('/write/book/c3')
  })

  it('再往后的章只看细纲，提示写到这一章前再开始写', () => {
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: book(), chapterNumber: 5 } })
    expect(wrapper.findAll('.ob-ch')).toHaveLength(2)
    expect(wrapper.text()).not.toContain('开始写这一章')
    expect(wrapper.get('.ob-note').text()).toBe('正文写到第 2 章，写到这一章前再开始写正文。')
  })

  it('这一卷还没划阶段时整卷是一组，可以从这里划分阶段', () => {
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: book(), chapterNumber: 2 } })
    expect(wrapper.find('.ob-stage-bar').exists()).toBe(false)
    expect(wrapper.get('.ob-gap-head').text()).toBe('这一卷还没划阶段第 1–3 章划分阶段AI 建议阶段')
    expect(wrapper.findAll('.ob-gap .ob-ch')).toHaveLength(3)
    expect(wrapper.find('.ob-where').exists()).toBe(false)
  })

  it('有阶段的卷按阶段分组：选中章所在的阶段展开，其余章归到未分阶段，左栏和右栏写出阶段', async () => {
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: staged(), chapterNumber: 2 } })
    expect(wrapper.findAll('.ob-vrow')[0].find('.ob-vc').text()).toBe('细纲 3 章 · 1 个阶段')
    expect(wrapper.get('.ob-stage-bar').text()).toBe('1 个阶段 · 另有 1 章未分阶段加一个阶段')
    const stage = wrapper.get('.ob-stage')
    // 第 1–2 章都写完了，下一章是第 3 章，这个阶段不算「正在写」
    expect(stage.classes()).not.toContain('cur')
    expect(stage.get('h3').text()).toBe('渡口旧账第 1–2 章 · 细纲 2/2')
    expect(stage.get('.end').text()).toBe('阶段结束时他决定留在雾港。')
    expect(stage.findAll('.ob-ch').map(row => row.attributes('data-chapter-number'))).toEqual(['1', '2'])
    expect(wrapper.get('.ob-gap-head').text()).toBe('未分阶段第 3–3 章划成阶段AI 建议阶段')
    expect(wrapper.findAll('.ob-gap .ob-ch').map(row => row.attributes('data-chapter-number'))).toEqual(['3'])
    expect(wrapper.get('.ob-where').text()).toBe('阶段「渡口旧账」第 1–2 章 阶段结束时：他决定留在雾港。')

    const toggle = stage.get('.ob-stage-toggle')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(stage.findAll('.ob-ch')).toHaveLength(0)
    await toggle.trigger('click')
    expect(stage.findAll('.ob-ch')).toHaveLength(2)

    await wrapper.setProps({ chapterNumber: 3 })
    expect(wrapper.get('.ob-where').text()).toBe('本章未分阶段')
  })

  it('从未分阶段的章划出新阶段：范围预填这一段，保存整卷的阶段', async () => {
    const novels = useNovelStore()
    const save = vi.spyOn(novels, 'saveVolumeStages').mockResolvedValue(true)
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: staged(), chapterNumber: 3 } })
    await wrapper.get('.ob-gap-head button').trigger('click')
    const modal = wrapper.get('.m-modal')
    expect(modal.get('h3').text()).toBe('新建阶段')
    expect(modal.findAll('input.m-number').map(input => (input.element as HTMLInputElement).value)).toEqual(['3', '3'])
    const saveButton = modal.findAll('.m-modal-f button').find(button => button.text() === '保存')!
    expect(saveButton.attributes('disabled')).toBeDefined()
    await modal.get('input.m-input').setValue('城门夜雨')
    await modal.get('textarea').setValue('  他拿到钥匙。 ')
    await saveButton.trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('book', 'v1', [expect.objectContaining({ id: 's1' }),
      { id: expect.any(String), title: '城门夜雨', targetChapterStart: 2, targetChapterEnd: 2, endChange: '他拿到钥匙。' }])
    expect(wrapper.find('.m-modal').exists()).toBe(false)
  })

  it('和已有阶段重叠时点名冲突的阶段，不去保存；改了内容后错误消失', async () => {
    const novels = useNovelStore()
    const save = vi.spyOn(novels, 'saveVolumeStages')
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: staged(), chapterNumber: 3 } })
    await wrapper.get('.ob-gap-head button').trigger('click')
    const modal = wrapper.get('.m-modal')
    await modal.get('input.m-input').setValue('城门夜雨')
    const from = modal.findAll('input.m-number')[0]
    ;(from.element as HTMLInputElement).value = '2'
    await from.trigger('change')
    await modal.findAll('.m-modal-f button').find(button => button.text() === '保存')!.trigger('click')
    expect(modal.get('.stage-error').text()).toBe('和阶段「渡口旧账」（第 1–2 章）重叠，请调整起止章。')
    expect(save).not.toHaveBeenCalled()
    ;(from.element as HTMLInputElement).value = '3'
    await from.trigger('change')
    expect(modal.get('.stage-error').text()).toBe('')
  })

  it('保存失败时错误写在弹窗里，弹窗不关', async () => {
    const novels = useNovelStore()
    vi.spyOn(novels, 'saveVolumeStages').mockRejectedValue(new Error('分卷规划已经变化，请刷新后再保存。'))
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: staged(), chapterNumber: 2 } })
    await wrapper.get('[aria-label="编辑阶段「渡口旧账」"]').trigger('click')
    const modal = wrapper.get('.m-modal')
    expect(modal.get('h3').text()).toBe('编辑阶段')
    await modal.findAll('.m-modal-f button').find(button => button.text() === '保存')!.trigger('click')
    await flushPromises()
    expect(modal.get('.stage-error').text()).toBe('分卷规划已经变化，请刷新后再保存。')
    expect(wrapper.find('.m-modal').exists()).toBe(true)
  })

  it('删除阶段先确认，只去掉分组', async () => {
    const novels = useNovelStore()
    const save = vi.spyOn(novels, 'saveVolumeStages').mockResolvedValue(true)
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: staged(), chapterNumber: 2 } })
    await wrapper.get('[aria-label="编辑阶段「渡口旧账」"]').trigger('click')
    await wrapper.findAll('.m-modal-f button').find(button => button.text() === '删除阶段')!.trigger('click')
    expect(save).not.toHaveBeenCalled()
    expect(dialogs[0]).toMatchObject({ title: '删除阶段「渡口旧账」？', positiveText: '删除阶段' })
    await runDialogAction(dialogs[0].id, 'positive')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('book', 'v1', [])
    expect(wrapper.find('.m-modal').exists()).toBe(false)
  })

  it('AI 排本阶段：只排没有细纲也没有候选的章，排的时候写进度、可以停止，排完提示采纳后才生效', async () => {
    const model = { id: 'outline-model' } as ModelConfig
    vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue(model)
    const workspace = useReconstructionWorkspaceStore()
    vi.spyOn(workspace, 'getChapterOutlineCandidates').mockReturnValue([candidate('c2', 2, '1')])
    let saved!: () => void, finish!: () => void
    const generate = vi.spyOn(workspace, 'generateChapterOutlineCandidates').mockImplementation((_id, _numbers, _model, _signal, onSaved) =>
      new Promise(resolve => { saved = () => onSaved!({} as ChapterOutlineCandidate); finish = () => resolve([]) }))
    const success = vi.spyOn(useMessage(), 'success')
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: arranging(), chapterNumber: 1 } })
    const button = () => wrapper.get('.ob-stage-acts .m-btn')
    expect(button().text()).toBe('AI 补齐本阶段')
    await button().trigger('click')
    expect(generate).toHaveBeenCalledWith('book', [3], model, expect.any(AbortSignal), expect.any(Function))
    expect(button().text()).toBe('AI 正在排第 1/1 章…')
    expect(button().attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('.ob-stage-acts button').some(item => item.text() === '停止')).toBe(true)
    // 右栏本章不在这次排的范围里，AI 按钮照常可用
    expect(wrapper.findAll('.ob-detail button').find(item => item.text().startsWith('AI'))!.text()).toBe('AI 按正文整理')
    saved()
    finish()
    await flushPromises()
    expect(success).toHaveBeenCalledWith('AI 排了 1 章细纲，已有的章不动，采纳后才用于起草')
    expect(button().text()).toBe('AI 补齐本阶段')
  })

  it('本阶段每章都有细纲或候选时，AI 排本阶段不可点并说明原因', () => {
    const workspace = useReconstructionWorkspaceStore()
    vi.spyOn(workspace, 'getChapterOutlineCandidates').mockReturnValue([candidate('c2', 2, '1'), candidate('c3', 3, '1')])
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: arranging(), chapterNumber: 1 } })
    const button = wrapper.get('.ob-stage-acts .m-btn')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('title')).toBe('本阶段每章都有细纲或候选了')
  })

  it('本阶段的候选可以全部采纳（每章取最新一份）或全部不用，左栏写待采纳几章', async () => {
    const workspace = useReconstructionWorkspaceStore()
    vi.spyOn(workspace, 'getChapterOutlineCandidates').mockReturnValue([
      candidate('old', 2, '1', 'breakdown'), candidate('new', 2, '2'), candidate('c3', 3, '1'), candidate('other', 4, '1')])
    const adopt = vi.spyOn(workspace, 'adoptChapterOutlineCandidates').mockResolvedValue([])
    const discard = vi.spyOn(workspace, 'discardChapterOutlineCandidates').mockResolvedValue(undefined)
    const wrapper = mount(ChapterOutlineBoard, { props: { novel: arranging(), chapterNumber: 1 } })
    expect(wrapper.findAll('.ob-vrow').map(row => row.find('.ob-vc').text())).toEqual(['细纲 1 章 · 1 个阶段 · 待采纳 2', '细纲 0 章 · 待采纳 1'])
    const bar = wrapper.get('.ob-sugbar')
    expect(bar.text()).toContain('本阶段有 2 章细纲候选，采纳后才用于起草')
    await bar.findAll('button').find(item => item.text() === '全部采纳')!.trigger('click')
    await flushPromises()
    expect(adopt).toHaveBeenCalledWith('book', ['new', 'c3'])
    await bar.findAll('button').find(item => item.text() === '全部不用')!.trigger('click')
    await flushPromises()
    expect(discard).toHaveBeenCalledWith('book', ['old', 'new', 'c3'])
  })

  describe('AI 建议阶段', () => {
    const suggested = (): SuggestedStage[] => [
      { title: '渡口', targetChapterStart: 0, targetChapterEnd: 0, endChange: '他回到雾港。', reason: '第 1 章人到了雾港。' },
      { title: '账房', targetChapterStart: 1, targetChapterEnd: 1, endChange: '账被改过。', reason: '' },
      { title: '夜雨', targetChapterStart: 2, targetChapterEnd: 2, endChange: '他拿到钥匙。', reason: '钥匙到手。' },
    ]
    /** AI 的回复由测试决定什么时候到；停止时按真实请求的样子以 AbortError 结束。 */
    function pendingSuggestion() {
      const reply = { resolve: (_stages: SuggestedStage[]) => {}, reject: (_error: Error) => {} }
      suggest.mockImplementation((_novel, _volumeId, _gap, _model, signal: AbortSignal) => new Promise((resolve, reject) => {
        reply.resolve = resolve
        reply.reject = reject
        signal.addEventListener('abort', () => reject(new DOMException('已停止', 'AbortError')))
      }))
      return reply
    }
    const model = { id: 'outline-model' } as ModelConfig
    const button = (wrapper: ReturnType<typeof mount>, text: string) => wrapper.findAll('button').find(item => item.text() === text)!
    const ask = (wrapper: ReturnType<typeof mount>) => wrapper.get('.ob-gap-acts .m-btn:nth-child(2)')

    it('在这一组里预览建议，可以去掉一段，采用后和已有阶段一起保存', async () => {
      vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue(model)
      const save = vi.spyOn(useNovelStore(), 'saveVolumeStages').mockResolvedValue(true)
      const success = vi.spyOn(useMessage(), 'success')
      const reply = pendingSuggestion()
      const novel = book()
      const wrapper = mount(ChapterOutlineBoard, { props: { novel, chapterNumber: 3 } })
      await ask(wrapper).trigger('click')
      expect(suggest).toHaveBeenCalledWith(novel, 'v1', { start: 0, end: 2 }, model, expect.any(AbortSignal))
      expect(ask(wrapper).text()).toBe('AI 正在建议…')
      expect(ask(wrapper).attributes('disabled')).toBeDefined()
      expect(button(wrapper, '停止').exists()).toBe(true)

      reply.resolve(suggested())
      await flushPromises()
      const gap = wrapper.get('.ob-gap')
      expect(gap.classes()).toContain('suggesting')
      expect(gap.get('.ob-sug-bar').text()).toContain('AI 建议把第 1–3 章分成 3 个阶段，采用后才划分')
      // 预览时这一组原来的说明和章行先收起
      expect(gap.find('.ob-gap-tip').exists()).toBe(false)
      expect(gap.findAll('.ob-ch')).toHaveLength(0)
      const cards = () => gap.findAll('.ob-sug-stage')
      expect(cards().map(card => card.text())).toEqual([
        '渡口第 1–1 章 · 1 章阶段结束时他回到雾港。为什么这样分第 1 章人到了雾港。',
        '账房第 2–2 章 · 1 章阶段结束时账被改过。',
        '夜雨第 3–3 章 · 1 章阶段结束时他拿到钥匙。为什么这样分钥匙到手。',
      ])
      expect(ask(wrapper).attributes('disabled')).toBeDefined()

      await gap.get('[aria-label="不要「账房」这个阶段"]').trigger('click')
      expect(cards()).toHaveLength(2)
      expect(gap.get('.ob-sug-bar').text()).toContain('分成 2 个阶段')
      await button(wrapper, '采用').trigger('click')
      await flushPromises()
      expect(save).toHaveBeenCalledWith('book', 'v1', [
        { id: expect.any(String), title: '渡口', targetChapterStart: 0, targetChapterEnd: 0, endChange: '他回到雾港。' },
        { id: expect.any(String), title: '夜雨', targetChapterStart: 2, targetChapterEnd: 2, endChange: '他拿到钥匙。' },
      ])
      expect(success).toHaveBeenCalledWith('已划分 2 个阶段，可以逐个展开排细纲')
      expect(stageSuggestion.current).toBeUndefined()
    })

    it('采用时接在已有阶段后面一起保存，选中的章所在的新阶段展开', async () => {
      vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue(model)
      const save = vi.spyOn(useNovelStore(), 'saveVolumeStages').mockResolvedValue(true)
      suggest.mockResolvedValue([suggested()[2]])
      const novel = staged()
      const wrapper = mount(ChapterOutlineBoard, { props: { novel, chapterNumber: 3 } })
      await ask(wrapper).trigger('click')
      await flushPromises()
      expect(suggest).toHaveBeenCalledWith(novel, 'v1', { start: 2, end: 2 }, model, expect.any(AbortSignal))
      await button(wrapper, '采用').trigger('click')
      await flushPromises()
      const [, , stages] = save.mock.calls[0]
      expect(stages.map(stage => stage.title)).toEqual(['渡口旧账', '夜雨'])
      // 保存后作品里有了这个阶段，选中的第 3 章在里面，直接展开
      novel.volumes[0].stages = stages
      await wrapper.setProps({ novel: { ...novel } })
      const added = wrapper.findAll('.ob-stage')[1]
      expect(added.get('.ob-stage-toggle').attributes('aria-expanded')).toBe('true')
    })

    it('可以停止或不用；出错时提示，换了卷建议就丢掉', async () => {
      vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue(model)
      const error = vi.spyOn(useMessage(), 'error')
      let reply = pendingSuggestion()
      const wrapper = mount(ChapterOutlineBoard, { props: { novel: book(), chapterNumber: 1 } })
      await ask(wrapper).trigger('click')
      await button(wrapper, '停止').trigger('click')
      await flushPromises()
      expect(ask(wrapper).text()).toBe('AI 建议阶段')
      expect(ask(wrapper).attributes('disabled')).toBeUndefined()
      expect(error).not.toHaveBeenCalled()

      await ask(wrapper).trigger('click')
      reply.reject(new Error('AI 没给出可用的阶段划分，请重试。'))
      await flushPromises()
      expect(error).toHaveBeenCalledWith('AI 没给出可用的阶段划分，请重试。')
      expect(ask(wrapper).text()).toBe('AI 建议阶段')

      reply = pendingSuggestion()
      await ask(wrapper).trigger('click')
      reply.resolve(suggested())
      await flushPromises()
      await button(wrapper, '不用').trigger('click')
      expect(wrapper.find('.ob-sug').exists()).toBe(false)
      expect(wrapper.findAll('.ob-gap .ob-ch')).toHaveLength(3)

      await ask(wrapper).trigger('click')
      reply.resolve(suggested())
      await flushPromises()
      expect(wrapper.find('.ob-sug').exists()).toBe(true)
      await wrapper.setProps({ chapterNumber: 4 })
      expect(stageSuggestion.current).toBeUndefined()
      await wrapper.setProps({ chapterNumber: 1 })
      expect(wrapper.find('.ob-sug').exists()).toBe(false)
    })

    it('没配大纲模型时提示去设置，不去问 AI', async () => {
      vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue(undefined as never)
      const warning = vi.spyOn(useMessage(), 'warning')
      const wrapper = mount(ChapterOutlineBoard, { props: { novel: book(), chapterNumber: 1 } })
      await ask(wrapper).trigger('click')
      expect(warning).toHaveBeenCalledWith('请先在设置中配置大纲模型')
      expect(suggest).not.toHaveBeenCalled()
    })
  })
})
