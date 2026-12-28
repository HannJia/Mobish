// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia, type Pinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import type { ModelConfig } from '@/stores/config'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import * as aiService from '@/services/ai'
import * as repository from '@/services/storyAggregate'
import AdjacentChapterReview from './AdjacentChapterReview.vue'

const model = { id: 'm', name: '审校', apiKey: 'k' } as unknown as ModelConfig
const reply = (findings: unknown[]) => ({ content: JSON.stringify({ findings }) }) as Awaited<ReturnType<typeof aiService.callAI>>
const conflict = { title: '有没有人来过', explanation: '上一章有人进来，本章说没有。', suggestedFix: '', endingQuote: '周启明推门进来。', openingQuote: '昨夜没有人来过。' }

describe('写作台里的衔接检查', () => {
  let pinia: Pinia, wrapper: VueWrapper
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    vi.spyOn(repository, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } })
    vi.spyOn(repository, 'saveStoryAggregate').mockResolvedValue(undefined)
  })
  afterEach(() => { wrapper.unmount(); disposePinia(pinia); vi.restoreAllMocks() })

  function open(tail: string) {
    const novels = useNovelStore(), novel = novels.addNovel({
      genre: 'urban', subGenre: 'suspense', tags: [], targetWordCountMin: 20, targetWordCountMax: 30,
      writingStyle: novels.defaultWritingStyle(), settings: novels.defaultSettings(),
    })
    novels.addChapter(novel.id, { title: '雨夜', content: '雨停了。周启明推门进来。' + tail })
    const second = novels.addChapter(novel.id, { title: '天亮', content: '昨夜没有人来过。' + tail })!
    const third = novels.addChapter(novel.id, { title: '出门', content: '他出了门。' + tail })!
    const render = () => mount(AdjacentChapterReview, { props: { novel, model, chapterId: second.id }, global: { plugins: [pinia], stubs: { RouterLink: true } } })
    return { novel, second, third, render }
  }

  it('查出的问题存进本章批注，切走标签也查完，回来能看到结果', async () => {
    const { novel, second, render } = open('一')
    let answer!: (value: ReturnType<typeof reply>) => void
    const call = vi.spyOn(aiService, 'callAI').mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    wrapper = render()
    expect(wrapper.text()).toContain('拿第 1 章结尾和本章开头对一遍')
    await wrapper.get('button').trigger('click'); await flushPromises()
    expect(wrapper.get('button').text()).toBe('核对中…')
    wrapper.unmount()
    expect(call.mock.calls[0][0].signal!.aborted).toBe(false)
    wrapper = render()
    expect(wrapper.get('button').text()).toBe('核对中…')
    answer(reply([conflict])); await flushPromises()
    expect(wrapper.text()).toContain('查出 1 处对不上，列在下面的批注里。')
    const [finding] = useReconstructionWorkspaceStore().getReviewFindings(novel.id, second.id)
    expect(finding).toMatchObject({ title: '有没有人来过', chapterId: second.id })
    await wrapper.get('.m-link').trigger('click')
    expect(wrapper.emitted('show')).toEqual([[finding]])
    finding.status = 'intentional'; await flushPromises()
    expect(wrapper.text()).toContain('查出的 1 处都处理过了。')
  })

  it('失败原因只写在查的那一章，重新检查后没有问题就写明', async () => {
    const { second, third, render } = open('二')
    const call = vi.spyOn(aiService, 'callAI').mockRejectedValueOnce(new Error('连接超时'))
    wrapper = render()
    await wrapper.get('button').trigger('click'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('连接超时')
    await wrapper.setProps({ chapterId: third.id })
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    await wrapper.setProps({ chapterId: second.id })
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    call.mockResolvedValueOnce(reply([]))
    await wrapper.get('button').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('没有发现对不上的地方。')
  })

  it('正文没存下来就不检查；第一章没有上一章，不显示', async () => {
    const { novel, render } = open('三')
    const call = vi.spyOn(aiService, 'callAI')
    wrapper = render()
    await wrapper.setProps({ saveContent: async () => false })
    await wrapper.get('button').trigger('click'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('正文尚未保存')
    expect(call).not.toHaveBeenCalled()
    await wrapper.setProps({ chapterId: novel.chapters[0].id })
    expect(wrapper.find('section').exists()).toBe(false)
  })
})
