// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useConfigStore } from '@/stores/config'
import { useNovelStore } from '@/stores/novel'
import { useStyleArchiveStore } from '@/stores/styleArchive'
import { callAI } from '@/services/ai'
import { measureStyle } from '@/services/styleArchive'
import StyleArchiveView from './StyleArchiveView.vue'

const text = '第一章 雾起\n风从河面吹来。\n她把灯放下，没有说话。\n远处有人喊了一声。\n船靠岸了。'
const job = { id: 'job-1', title: '参考书拆解', createdAt: '2026-12-01T00:00:00.000Z', source: { title: '参考书.txt', version: 'v1', origin: { kind: 'file' } } }
vi.mock('@/services/bookBreakdownDb', () => ({
  loadBreakdownJobs: vi.fn(async () => [job]),
  loadBreakdownSource: vi.fn(async () => ({ title: '参考书', version: 'v1', origin: { kind: 'file' }, text,
    sections: [{ key: 's1', title: '第一章 雾起', volume: '', blocks: [{ start: 7, end: text.length, paragraph: 1 }] }] })),
  saveBreakdownJob: vi.fn(), deleteBreakdownJob: vi.fn(),
}))
vi.mock('@/services/ai', async original => ({ ...await original<object>(), callAI: vi.fn() }))

async function mountView() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/style', component: StyleArchiveView }, { path: '/write/:novelId/:chapterId?', component: { template: '<div />' } }] })
  await router.push('/style')
  const wrapper = mount(StyleArchiveView, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  return wrapper
}
const button = (label: string) => [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label) as HTMLButtonElement

describe('文风档案二期：拆书选段与出处回看', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = '<div id="v3-crumb"></div>'
    setActivePinia(createPinia())
    useConfigStore().addModel({ name: '大纲', baseUrl: 'https://example.test/v1', apiKey: 'k', modelName: 'm', maxTokens: 8000, temperature: 0.7, topP: 0.9 })
  })

  it('says why extraction is blocked: too few paragraphs, then too much text', async () => {
    await mountView()
    button('新建档案').click()
    await flushPromises()
    const areas = () => [...document.querySelectorAll('textarea')] as HTMLTextAreaElement[]
    const type = async (area: HTMLTextAreaElement, value: string) => { area.value = value; area.dispatchEvent(new Event('input')); await flushPromises() }
    expect(document.body.textContent).not.toContain('至少要有 3 段')
    await type(areas()[0], '风从河面吹来。\n她把灯放下。')
    button('添加段落').click()
    await flushPromises()
    expect(document.body.textContent).toContain('至少要有 3 段素材才能提取。')
    expect(button('提取文风').disabled).toBe(true)
    await type(areas()[1], Array.from({ length: 4 }, () => '风'.repeat(3100)).join('\n'))
    expect(document.body.textContent).toMatch(/发给模型的段落多了 \d+ 字/)
    expect(button('提取文风').disabled).toBe(true)
    await type(areas()[1], '风从河面吹来。\n她把灯放下。\n船靠岸了。')
    expect(document.body.textContent).not.toMatch(/多了 \d+ 字|至少要有 3 段/)
    expect(button('提取文风').disabled).toBe(false)
  })

  it('adds selected paragraphs from a breakdown as reference material and keeps their source on the anchors', async () => {
    const wrapper = await mountView()
    button('新建档案').click()
    await flushPromises()
    button('拆书原文').click()
    await flushPromises()
    const selects = () => [...document.querySelectorAll('select')] as HTMLSelectElement[]
    const choose = async (select: HTMLSelectElement, label: string) => {
      select.value = String([...select.options].findIndex(option => option.textContent === label) - (select.options[0].value === '' ? 1 : 0))
      select.dispatchEvent(new Event('change'))
      await flushPromises()
    }
    await choose(selects()[1], '参考书拆解')
    await choose(selects()[2], '第一章 雾起')
    const boxes = [...document.querySelectorAll('.sample-paragraphs input')] as HTMLInputElement[]
    expect(boxes).toHaveLength(4)
    for (const box of [boxes[0], boxes[1], boxes[3]]) { box.checked = true; box.dispatchEvent(new Event('change')); await flushPromises() }
    button('添加选中段落').click()
    await flushPromises()
    // 文件名当书名时去掉扩展名
    expect(document.body.textContent).toContain('《参考书》第一章 雾起 · 段 1、2、4')
    expect(document.body.textContent).not.toContain('至少要有 3 段')
    expect((selects()[0]).disabled).toBe(true)

    vi.mocked(callAI).mockResolvedValueOnce({ content: JSON.stringify({ name: '冷静白描', description: '短句', writingRules: '动作先行\n少修饰\n短段落',
      sections: { overview: '克制', syntax: '短句', diction: '朴素', rhetoric: '少', rhythm: '快', distance: '近', tone: '冷' },
      anchors: [{ fragment: 1, paragraph: 3, note: '短句收束' }] }), finishReason: 'stop' } as never)
    button('提取文风').click()
    await flushPromises()
    expect(document.body.textContent).toContain('《参考书》第一章 雾起 · 第 4 段')
    expect(document.body.textContent).not.toContain('打开原章回看')
    button('存入文风库').click()
    await flushPromises()
    expect(useStyleArchiveStore().profiles[0]).toMatchObject({ source: 'reference', anchors: [{ origin: '《参考书》第一章 雾起 · 第 4 段', excerpt: '船靠岸了。' }] })
    wrapper.unmount()
  })

  it('从结构精拆存来的旧档案不显示内部编号', async () => {
    localStorage.setItem('mobish.styleArchive.v1', JSON.stringify([{ id: 'p1', name: '节奏与句式参考', description: '', source: 'reference',
      sourceLabel: '结构精拆 · 77b8db26-79c9-4d29-a425-6ae27e623ad2', stats: measureStyle([{ label: '', text: '她把灯放下。' }]),
      sections: { overview: '', syntax: '', diction: '', rhetoric: '', rhythm: '', distance: '', tone: '' }, writingRules: '短句', anchors: [],
      createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z' }]))
    setActivePinia(createPinia())
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('参考作品 · 结构精拆 · 2026')
    button('查看与编辑').click()
    await flushPromises()
    expect(document.body.textContent).not.toContain('77b8db26')
    wrapper.unmount()
  })

  it('links anchors from the author\'s own chapter back to that chapter', async () => {
    const novels = useNovelStore()
    const book = novels.addNovel({ workingTitle: '雾港', genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
      settings: novels.defaultSettings(), writingStyle: novels.defaultWritingStyle() })
    novels.updateTitle(book.id, '雾港')
    const chapter = novels.addChapter(book.id, { title: '雨夜', content: '风从河面吹来。\n她把灯放下。\n远处有人喊。\n船靠岸了。' })!
    useStyleArchiveStore().save({ id: 'p1', name: '本人', description: '', source: 'own', sourceLabel: '本人', stats: measureStyle([{ label: '本人', text: '她把灯放下。' }]),
      sections: { overview: '', syntax: '', diction: '', rhetoric: '', rhythm: '', distance: '', tone: '' }, writingRules: '短句',
      anchors: [{ fragment: 1, paragraph: 2, note: '收束', excerpt: '她把灯放下。', origin: '《雾港》雨夜 · 段 1、2 · 第 2 段', link: { novelId: book.id, chapterId: chapter.id } }],
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' })
    const wrapper = await mountView()
    button('查看与编辑').click()
    await flushPromises()
    expect(document.body.textContent).toContain('《雾港》雨夜 · 段 1、2 · 第 2 段')
    const link = [...document.querySelectorAll('a')].find(item => item.textContent?.includes('打开原章回看'))!
    expect(link.getAttribute('href')).toBe(`/write/${book.id}/${chapter.id}`)
    wrapper.unmount()
  })
})
