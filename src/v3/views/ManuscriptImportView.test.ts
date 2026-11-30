// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import ManuscriptImportView from './ManuscriptImportView.vue'
import CreationModePicker from '@/v3/create/CreationModePicker.vue'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'

vi.mock('@/v3/feedback', async original => ({ ...await original<object>(),
  useMessage: () => ({ success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() }) }))
vi.mock('@/services/knowledgeImport', async original => ({ ...await original<object>(),
  readKnowledgeFile: vi.fn(async (file: File) => file.text()) }))

const manuscript = ['前言一段。', '第1卷 起航', '第1章 初见', '潮水上涨。', '', '第二段。', '第2章 出海', '风吹皱了水面。'].join('\n')
let wrapper: VueWrapper | undefined
let router: Router

beforeEach(async () => {
  setActivePinia(createPinia())
  router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/import', component: ManuscriptImportView },
    { path: '/write/:novelId/:chapterId', component: { template: '<div />' } },
  ] })
  await router.push('/import?mode=ai')
})
afterEach(() => { wrapper?.unmount(); wrapper = undefined; vi.restoreAllMocks() })

async function mountView() {
  wrapper = mount(ManuscriptImportView, { global: { plugins: [router], stubs: { Teleport: true, V3Icon: true } } })
  await flushPromises()
  return wrapper
}

async function chooseFile(view: VueWrapper) {
  const input = view.get('input[type="file"]')
  Object.defineProperty(input.element, 'files', { value: [new File([manuscript], '渡海.txt', { type: 'text/plain' })], configurable: true })
  await input.trigger('change')
  await flushPromises()
}

describe('ManuscriptImportView', () => {
  it('未勾选授权时不能选文件；勾选后读取、分章并可合并、改标题', async () => {
    const view = await mountView()
    expect(view.get('input[type="file"]').attributes('disabled')).toBeDefined()
    await view.findAll('.mi-check input')[0].setValue(true)
    await chooseFile(view)
    expect(view.findAll('.mi-item').map(item => item.get('strong').text())).toEqual(['第1章 初见', '第2章 出海'])
    expect(view.get('.mi-body').element).toHaveProperty('value', '潮水上涨。\n\n第二段。')
    expect(view.text()).toContain('5 字会作为作品简介保存')
    await view.get('.mi-chapter-head input').setValue('第一章 改名')
    expect(view.findAll('.mi-item')[0].get('strong').text()).toBe('第一章 改名')
    await view.findAll('button').find(button => button.text() === '与下一章合并')!.trigger('click')
    expect(view.findAll('.mi-item')).toHaveLength(1)
    expect(view.get('.mi-body').element).toHaveProperty('value', expect.stringContaining('风吹皱了水面。'))
  })

  it('在光标处拆章，导入后进入下一章写作台', async () => {
    const workspace = useReconstructionWorkspaceStore()
    const persist = vi.spyOn(workspace, 'persistInitialCreation').mockResolvedValue()
    const view = await mountView()
    await view.findAll('.mi-check input')[0].setValue(true)
    await chooseFile(view)
    const body = view.get('.mi-body').element as HTMLTextAreaElement
    body.setSelectionRange(body.value.indexOf('第二段'), body.value.indexOf('第二段'))
    await view.get('.mi-split input').setValue('插入的新章')
    await view.findAll('button').find(button => button.text() === '在光标处拆成两章')!.trigger('click')
    expect(view.findAll('.mi-item strong').map(item => item.text())).toEqual(['第1章 初见', '插入的新章', '第2章 出海'])
    expect(view.get('input[maxlength="100"]').element).toHaveProperty('value', '渡海')
    const chapterTitle = view.get<HTMLInputElement>('.mi-chapter-head input')
    chapterTitle.element.value = '  新章重命名  '
    await chapterTitle.trigger('input')

    await view.findAll('button').find(button => button.text() === '导入并开始写下一章')!.trigger('click')
    await flushPromises()
    expect(persist).toHaveBeenCalledOnce()
    const [novel] = persist.mock.calls[0]
    expect(novel).toMatchObject({ title: '渡海', status: 'writing', writingMode: 'ai', synopsis: '前言一段。' })
    expect(novel.chapters.map(chapter => [chapter.title, chapter.status])).toEqual([
      ['第1章 初见', 'completed'], ['新章重命名', 'completed'], ['第2章 出海', 'completed'], ['第4章', 'draft'],
    ])
    expect(useNovelStore().getNovel(novel.id)).toBeDefined()
    expect(router.currentRoute.value.path).toBe(`/write/${novel.id}/${novel.chapters[3].id}`)
  })
})

describe('CreationModePicker 导入入口', () => {
  it('选择「导入已有作品续写」不改变创建方式，点继续发出 import', async () => {
    const picker = mount(CreationModePicker, { props: { writingMode: 'manual', setupMethod: null }, global: { stubs: { V3Icon: true } } })
    const option = picker.findAll('.origin-choice label').find(label => label.text().includes('导入已有作品续写'))!
    await option.get('input').setValue(true)
    expect(picker.emitted('update:setupMethod')).toBeUndefined()
    expect(picker.get('#start-creation-btn').text()).toBe('选择作品文件 →')
    await picker.get('#start-creation-btn').trigger('click')
    expect(picker.emitted('import')).toHaveLength(1)
    expect(picker.emitted('start')).toBeUndefined()
    picker.unmount()
  })
})
