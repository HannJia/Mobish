// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { Chapter } from '@/types/novel'
import WriteSearchPanel from './WriteSearchPanel.vue'
import { nthIndex, useFindState } from './writeFind'

const message = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() }))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => message }))

const chapter = (id: string, chapterIndex: number, content: string) => ({ id, chapterIndex, title: `第${chapterIndex + 1}章 雨夜`, content }) as Chapter

describe('全书查找', () => {
  beforeEach(() => { useFindState('other'); useFindState('book') })

  function panel(currentContent = '甲在门外。\n乙说：甲来了，甲又走了。') {
    return mount(WriteSearchPanel, { props: {
      chapters: [chapter('c1', 0, '旧的正文没有'), chapter('c2', 1, '甲'), chapter('c3', 2, '无关')],
      volumeChapterIds: ['c1', 'c2'], currentChapterId: 'c1', currentContent,
    } })
  }

  it('当前章用编辑器里的文字，按章列出原句并标出第几处', async () => {
    const wrapper = panel()
    await wrapper.find('input').setValue('甲')
    expect(wrapper.find('.find-sum').text()).toBe('找到 4 处，分布在 2 章')
    expect(wrapper.findAll('.find-ch').map(item => item.text())).toEqual(['第 1 章 · 雨夜3 处', '第 2 章 · 雨夜1 处'])
    expect(wrapper.findAll('.find-hit').map(item => item.text())).toEqual(['甲在门外。', '乙说：甲来了，甲又走了。', '乙说：甲来了，甲又走了。', '甲'])
    await wrapper.findAll('.find-hit')[2].trigger('click')
    expect(wrapper.emitted('jump')).toEqual([[{ chapterId: 'c1', query: '甲', nth: 2 }]])
    expect(nthIndex('甲在门外。\n乙说：甲来了，甲又走了。', '甲', 2)).toBe(13)
  })

  it('本卷范围找不到时提示切到全书；折叠一章只收起它的原句', async () => {
    const wrapper = panel()
    await wrapper.find('input').setValue('无关')
    await wrapper.findAll('.m-seg button')[1].trigger('click')
    expect(wrapper.find('.find-empty').text()).toBe('本卷正文里没有「无关」。可以切到「全书」再找。')
    await wrapper.findAll('.m-seg button')[0].trigger('click')
    await wrapper.find('input').setValue('甲')
    await wrapper.find('.find-ch').trigger('click')
    expect(wrapper.findAll('.find-hit').map(item => item.text())).toEqual(['甲'])
  })

  it('查找状态在换章（重新挂载）后保留，换书时清空', async () => {
    await panel().find('input').setValue('甲')
    expect((panel().find('input').element as HTMLInputElement).value).toBe('甲')
    expect(useFindState('another').query).toBe('')
  })
})

describe('全书替换', () => {
  beforeEach(() => { useFindState('other'); useFindState('book'); vi.clearAllMocks() })

  function panel(applyReplace = vi.fn(async () => {}), undoReplace = vi.fn(async () => ({ restored: 2, skipped: 0 }))) {
    const chapters = [chapter('c1', 0, '旧的正文'), { ...chapter('c2', 1, '甲走了。甲又来了。'), status: 'completed' }, { ...chapter('c3', 2, '甲'), status: 'locked' }] as Chapter[]
    const wrapper = mount(WriteSearchPanel, { props: { chapters, volumeChapterIds: [], currentChapterId: 'c1', currentContent: '甲在门外。', applyReplace, undoReplace } })
    return { wrapper, applyReplace, undoReplace }
  }

  it('勾选后先看差异，确认时只交出勾选的位置；已锁定的章不替换', async () => {
    const { wrapper, applyReplace } = panel()
    await wrapper.find('input').setValue('甲')
    await wrapper.find('.find-toggle').trigger('click')
    await wrapper.find('input[aria-label="替换为"]').setValue('丙')
    expect(wrapper.find('.find-sum').text()).toBe('找到 4 处，分布在 3 章，勾选了 3 处')
    const first = wrapper.findAll('.find-hit')[0]
    expect([first.find('del').text(), first.find('ins').text()]).toEqual(['甲', '丙'])
    const hitBoxes = wrapper.findAll<HTMLInputElement>('.find-pick.hit input')
    expect(hitBoxes[3].element.disabled).toBe(true)
    await hitBoxes[2].setValue(false)
    expect(wrapper.find('.find-sum').text()).toBe('找到 4 处，分布在 3 章，勾选了 2 处')
    expect(wrapper.findAll('.find-hit')[2].find('mark').text()).toBe('甲')

    await wrapper.find('.find-act button').trigger('click')
    expect(wrapper.find('.m-modal').text()).toContain('把「甲」替换为「丙」，共 2 处，涉及 2 章。')
    expect(wrapper.find('.rp-notes').text()).toContain('其中 1 章已完成或已定稿：替换后状态不变')
    expect(wrapper.find('.rp-notes').text()).toContain('已锁定的 1 章不替换。')
    expect(wrapper.findAll('.rp-para').map(item => item.text())).toEqual(['甲丙在门外。', '甲丙走了。甲又来了。'])
    await wrapper.findAll('.m-modal-f button')[1].trigger('click')
    await flushPromises()
    expect(applyReplace).toHaveBeenCalledWith({ query: '甲', replacement: '丙', plans: [
      expect.objectContaining({ chapterId: 'c1', before: '甲在门外。', after: '丙在门外。', count: 1 }),
      expect.objectContaining({ chapterId: 'c2', before: '甲走了。甲又来了。', after: '丙走了。甲又来了。', count: 1 }),
    ] })
    expect(message.success).toHaveBeenCalledWith('已替换 2 处，涉及 2 章')
    expect(wrapper.find('.m-modal').exists()).toBe(false)
  })

  it('保存失败时留在预览里说明原因；替换后可以撤销', async () => {
    const { wrapper, undoReplace } = panel(vi.fn(async () => { throw new Error('正文在预览后有变化，请关掉预览重新打开。') }))
    await wrapper.find('input').setValue('甲')
    await wrapper.find('.find-toggle').trigger('click')
    await wrapper.find('.find-act button').trigger('click')
    expect(wrapper.find('.m-modal').text()).toContain('删掉勾选的「甲」，共 3 处，涉及 2 章。')
    await wrapper.findAll('.m-modal-f button')[1].trigger('click')
    await flushPromises()
    expect(wrapper.find('.rp-error').text()).toBe('正文在预览后有变化，请关掉预览重新打开。')

    useFindState('book').lastReplace = { query: '甲', replacement: '丙', count: 3, chapters: [] }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.find-done').text()).toContain('已把「甲」替换为「丙」，共 3 处。')
    await wrapper.find('.find-done button').trigger('click')
    await flushPromises()
    expect(undoReplace).toHaveBeenCalledOnce()
    expect(message.success).toHaveBeenCalledWith('已撤销替换，恢复了 2 章')
  })
})

