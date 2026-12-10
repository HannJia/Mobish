// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { Chapter } from '@/types/novel'
import WriteSearchPanel from './WriteSearchPanel.vue'
import { nthIndex, useFindState } from './writeFind'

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
