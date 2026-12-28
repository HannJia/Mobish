// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { Chapter } from '@/types/novel'
import type { BookTextPlace } from '@/services/bookTextReplace'
import WriteSearchPanel from './WriteSearchPanel.vue'
import { findCacheStats, nthIndex, useFindState } from './writeFind'

const message = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() }))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => message }))

const chapter = (id: string, chapterIndex: number, content: string) => ({ id, chapterIndex, title: `第${chapterIndex + 1}章 雨夜`, content }) as Chapter
// 查找状态是全局的：上一个用例的面板不卸载，会跟着下一个用例一起重查，数出的次数就不准。
enableAutoUnmount(afterEach)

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

  function panel(applyReplace = vi.fn(async () => {}), undoReplace = vi.fn(async () => ({ restored: 2, skipped: 0, places: 0, skippedPlaces: 0 }))) {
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
    ], places: [] })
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

    useFindState('book').lastReplace = { query: '甲', replacement: '丙', count: 3, chapters: [], places: [] }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.find-done').text()).toContain('已把「甲」替换为「丙」，共 3 处。')
    await wrapper.find('.find-done button').trigger('click')
    await flushPromises()
    expect(undoReplace).toHaveBeenCalledOnce()
    expect(message.success).toHaveBeenCalledWith('已撤销替换，恢复了 2 章')
  })

  it('一条资料里有几处就能分几处勾，重新勾上整条时每处都勾上', async () => {
    const text = '宋迟要守住白河渡口，巡河使白河要收渡。'
    const findPlaces = vi.fn((query: string, replacement: string, skip?: (key: string, nth: number) => boolean): BookTextPlace[] => {
      let nth = 0, count = 0
      const after = text.replace(new RegExp(query, 'g'), () => { if (skip?.('conflict', nth++)) return query; count++; return replacement })
      return count ? [{ key: 'conflict', area: 'contract', label: '主要矛盾', before: text, after, count, separable: true, copies: [{ key: 'conflict', before: text, after }] }] : []
    })
    const applyReplace = vi.fn(async () => {})
    const wrapper = mount(WriteSearchPanel, { props: { chapters: [chapter('c1', 0, '乙')], volumeChapterIds: ['c1'], currentChapterId: 'c1', currentContent: '乙', findPlaces, applyReplace } })
    await wrapper.find('input').setValue('白河')
    await wrapper.find('.find-toggle').trigger('click')
    await wrapper.find('input[aria-label="替换为"]').setValue('白砚')
    const whole = () => wrapper.get<HTMLInputElement>('input[aria-label="替换主要矛盾的 2 处"]'), first = () => wrapper.get<HTMLInputElement>('input[aria-label="替换主要矛盾的第 1 处"]')
    await first().setValue(false)
    expect(whole().element.indeterminate).toBe(true)
    expect(wrapper.find('.find-sum').text()).toContain('勾选了 1 处')
    await wrapper.find('.find-act button').trigger('click')
    expect(wrapper.findAll('.rp-para').map(item => item.text())).toEqual(['宋迟要守住白河渡口，巡河使白河白砚要收渡。'])
    await wrapper.findAll('.m-modal-f button')[0].trigger('click')
    await whole().setValue(false)
    expect(first().element.disabled).toBe(true)
    await whole().setValue(true)
    expect(first().element.checked).toBe(true)
    await first().setValue(false)
    await wrapper.find('.find-act button').trigger('click')
    await wrapper.findAll('.m-modal-f button')[1].trigger('click')
    await flushPromises()
    expect(applyReplace).toHaveBeenCalledWith({ query: '白河', replacement: '白砚', plans: [], places: [expect.objectContaining({ count: 1, after: '宋迟要守住白河渡口，巡河使白砚要收渡。' })] })
  })

  it('全书替换把总纲、章纲这些资料一起列出来，默认勾上，可以逐条去掉', async () => {
    const place = (key: string, label: string, before: string): BookTextPlace => {
      const after = before.split('甲').join('丙'), count = before.split('甲').length - 1
      return { key, area: 'outline', label, before, after, count, separable: count > 1, copies: [{ key, before, after }] }
    }
    const findPlaces = vi.fn(() => [place('outline', '总纲', '甲进城，甲救人。'), place('plan:1', '第 1 章章纲 · 目标', '让甲露面')])
    const applyReplace = vi.fn(async () => {}), undoReplace = vi.fn(async () => ({ restored: 0, skipped: 1, places: 1, skippedPlaces: 1 }))
    const wrapper = mount(WriteSearchPanel, { props: { chapters: [chapter('c1', 0, '乙')], volumeChapterIds: ['c1'], currentChapterId: 'c1', currentContent: '乙',
      findPlaces, countKept: () => 2, applyReplace, undoReplace } })
    await wrapper.find('input').setValue('甲')
    expect(wrapper.find('.find-sum').text()).toBe('正文里没有，总纲、章纲、人物等资料里有 3 处，打开「替换」可以一起换')
    await wrapper.find('.find-toggle').trigger('click')
    await wrapper.find('input[aria-label="替换为"]').setValue('丙')
    expect(wrapper.findAll('.find-place b').map(item => item.text())).toEqual(['总纲2 处', '第 1 章章纲 · 目标'])
    await wrapper.find('input[aria-label="替换第 1 章章纲 · 目标的 1 处"]').setValue(false)
    expect(wrapper.find('.find-sum').text()).toContain('勾选了 2 处')
    await wrapper.find('.find-act button').trigger('click')
    expect(wrapper.find('.m-modal').text()).toContain('共 2 处，涉及 1 条资料。')
    expect(wrapper.find('.rp-notes').text()).toContain('已入典的故事变化里还有 2 条写着「甲」')
    expect(wrapper.findAll('.rp-para').map(item => item.text())).toEqual(['甲丙进城，甲丙救人。'])
    await wrapper.findAll('.m-modal-f button')[1].trigger('click')
    await flushPromises()
    expect(applyReplace).toHaveBeenCalledWith({ query: '甲', replacement: '丙', plans: [], places: [expect.objectContaining({ key: 'outline' })] })
    expect(message.success).toHaveBeenCalledWith('已替换 2 处，涉及 1 条资料')

    useFindState('book').lastReplace = { query: '甲', replacement: '丙', count: 2, chapters: [], places: [] }
    await wrapper.vm.$nextTick()
    await wrapper.find('.find-done button').trigger('click')
    await flushPromises()
    expect(message.warning).toHaveBeenCalledWith('已恢复 1 条资料；另有 1 章和 1 条资料在替换后又改过，没有恢复。正文可以在该章「版本历史」里找「全书替换前版本」。')

    await wrapper.findAll('.find-opts .m-seg button')[1].trigger('click')
    expect(wrapper.find('.find-place').exists()).toBe(false)
  })
})


describe('替换预览写明会失效的内容', () => {
  beforeEach(() => { useFindState('other'); useFindState('book') })
  it('列出这些章里还没核对、已经入典的故事变化，没有就不写', async () => {
    const countChanges = vi.fn(() => ({ pending: 21, confirmed: 3 }))
    const wrapper = mount(WriteSearchPanel, { props: { chapters: [chapter('c1', 0, '甲来了'), chapter('c2', 1, '乙')], volumeChapterIds: ['c1'],
      currentChapterId: 'c1', currentContent: '甲来了', countChanges, applyReplace: vi.fn(), undoReplace: vi.fn() } })
    await wrapper.find('input').setValue('甲')
    await wrapper.find('.find-toggle').trigger('click')
    await wrapper.find('input[aria-label="替换为"]').setValue('丙')
    await wrapper.find('.find-act button').trigger('click')
    expect(countChanges).toHaveBeenCalledWith(new Set(['c1']))
    const notes = wrapper.find('.rp-notes').text()
    expect(notes).toContain('这些章还有 21 条故事变化没核对')
    expect(notes).toContain('这些章已入典的 3 条故事变化也按旧正文记着')
    expect(notes).toContain('填过的故事时间不变')
    countChanges.mockReturnValue({ pending: 0, confirmed: 0 })
    await wrapper.findAll('.m-modal-f button')[0].trigger('click')
    await wrapper.find('.find-act button').trigger('click')
    expect(wrapper.find('.rp-notes').text()).not.toContain('这些章')
  })
})

describe('查找结果按章缓存', () => {
  beforeEach(() => { useFindState('other'); useFindState('book') })
  const sum = (wrapper: ReturnType<typeof mount>) => wrapper.find('.find-sum').text()
  async function scans(step: () => Promise<unknown>) {
    const before = findCacheStats().scans
    await step()
    return findCacheStats().scans - before
  }
  const mountWith = (chapters: Chapter[], currentContent = chapters[0].content) =>
    mount(WriteSearchPanel, { props: { chapters, volumeChapterIds: [], currentChapterId: chapters[0].id, currentContent } })

  it('改当前章只重查这一章，勾选不重查；换查找词后结果跟着变', async () => {
    const wrapper = mountWith([chapter('c1', 0, '甲'), chapter('c2', 1, '甲乙'), chapter('c3', 2, '乙')])
    expect(await scans(() => wrapper.find('input').setValue('甲'))).toBe(3)
    expect(await scans(() => wrapper.setProps({ currentContent: '甲甲' }))).toBe(1)
    expect(sum(wrapper)).toBe('找到 3 处，分布在 2 章')
    await wrapper.find('.find-toggle').trigger('click')
    expect(await scans(() => wrapper.findAll('.find-pick.hit input')[0].setValue(false))).toBe(0)
    expect(sum(wrapper)).toBe('找到 3 处，分布在 2 章，勾选了 2 处')
    await wrapper.find('input').setValue('乙')
    expect(sum(wrapper)).toBe('找到 2 处，分布在 2 章，勾选了 2 处')
  })

  it('别的章正文变了（替换、撤销、恢复版本）只重查那一章，结果跟着变', async () => {
    const chapters = [chapter('c1', 0, '无'), chapter('c2', 1, '甲'), chapter('c3', 2, '甲')]
    const wrapper = mountWith(chapters)
    await wrapper.find('input').setValue('甲')
    expect(sum(wrapper)).toBe('找到 2 处，分布在 2 章')
    expect(await scans(() => wrapper.setProps({ chapters: [chapters[0], chapter('c2', 1, '丙'), chapters[2]] }))).toBe(1)
    expect(sum(wrapper)).toBe('找到 1 处，分布在 1 章')
    expect(await scans(() => wrapper.setProps({ chapters }))).toBe(1)
    expect(sum(wrapper)).toBe('找到 2 处，分布在 2 章')
  })

  it('删掉的章不再出现，缓存也清掉；恢复后重新出现', async () => {
    const chapters = [chapter('c1', 0, '无'), chapter('c2', 1, '甲'), chapter('c3', 2, '甲')]
    const wrapper = mountWith(chapters)
    await wrapper.find('input').setValue('甲')
    await wrapper.setProps({ chapters: [chapters[0], chapters[2]] })
    expect(sum(wrapper)).toBe('找到 1 处，分布在 1 章')
    expect(findCacheStats().cached).toBe(2)
    await wrapper.setProps({ chapters })
    expect(sum(wrapper)).toBe('找到 2 处，分布在 2 章')
  })

  it('换书后不用上一本书的结果', async () => {
    const first = mountWith([chapter('c1', 0, '甲'), chapter('c2', 1, '甲'), chapter('c3', 2, '甲')])
    await first.find('input').setValue('甲')
    first.unmount()
    useFindState('second-book')
    const second = mountWith([chapter('c1', 0, '甲')])
    expect(await scans(() => second.find('input').setValue('甲'))).toBe(1)
    expect(sum(second)).toBe('找到 1 处，分布在 1 章')
    expect(findCacheStats().cached).toBe(1)
  })

  it('清空查找词、换书时缓存清空', async () => {
    const wrapper = mountWith([chapter('c1', 0, '甲'), chapter('c2', 1, '甲')])
    await wrapper.find('input').setValue('甲')
    expect(findCacheStats().cached).toBe(2)
    await wrapper.find('input').setValue('')
    expect(findCacheStats().cached).toBe(0)
    await wrapper.find('input').setValue('甲')
    useFindState('another-book')
    expect(findCacheStats().cached).toBe(0)
  })

  it('连续换不同的查找词，缓存不会越来越大', async () => {
    const wrapper = mountWith([chapter('c1', 0, '甲乙丙'), chapter('c2', 1, '丁戊己'), chapter('c3', 2, '庚')])
    for (const query of ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛']) {
      await wrapper.find('input').setValue(query)
      expect(findCacheStats().cached).toBeLessThanOrEqual(3)
    }
  })
})

describe('结果很多时只挂载看得见的行', () => {
  beforeEach(() => { useFindState('other'); useFindState('book') })
  // 10 章、每章 60 处：列出 500 条（每章最多 50 条），连章名行和「另有」行超过整列渲染的上限
  const many = () => Array.from({ length: 10 }, (_, index) => chapter(`c${index}`, index, Array.from({ length: 60 }, (_, at) => `第${at}句有甲。`).join('\n')))
  const panel = (applyReplace = vi.fn(async () => {})) => {
    const chapters = many()
    const wrapper = mount(WriteSearchPanel, { attachTo: document.body, props: { chapters, volumeChapterIds: [], currentChapterId: 'c0', currentContent: chapters[0].content!, applyReplace } })
    return { wrapper, chapters, applyReplace }
  }
  async function scrollTo(wrapper: ReturnType<typeof panel>['wrapper'], top: number) {
    const box = wrapper.find('.find-hits')
    box.element.scrollTop = top
    await box.trigger('scroll')
  }
  const chapterRows = (wrapper: ReturnType<typeof panel>['wrapper']) => wrapper.findAll('.find-ch').map(item => item.find('span').text())

  it('逻辑上列出全部，实际只挂载一屏左右；滚到后面挂载后面的行', async () => {
    const { wrapper } = panel()
    await wrapper.find('input').setValue('甲')
    expect(wrapper.find('.find-sum').text()).toBe('找到 600 处，分布在 10 章（每章最多列 50 处）')
    expect(wrapper.find('.find-hits').attributes('data-hits')).toBe('500')
    expect(wrapper.findAll('.find-hit').length).toBeLessThan(60)
    expect(chapterRows(wrapper)).toEqual(['第 1 章 · 雨夜'])
    await scrollTo(wrapper, 30 + 50 * 50 * 5 + 30 * 5)
    expect(chapterRows(wrapper)).toContain('第 6 章 · 雨夜')
    expect(wrapper.findAll('.find-hit').length).toBeLessThan(60)
  })

  it('滚出去再回来，取消的勾选还在，预览按全部结果算', async () => {
    const { wrapper } = panel()
    await wrapper.find('input').setValue('甲')
    await wrapper.find('.find-toggle').trigger('click')
    expect(wrapper.find('.find-hits').attributes('data-hits')).toBe('500')
    await wrapper.findAll('.find-pick.hit input')[1].setValue(false)
    await scrollTo(wrapper, 20_000)
    await scrollTo(wrapper, 0)
    expect((wrapper.findAll('.find-pick.hit input')[1].element as HTMLInputElement).checked).toBe(false)
    expect(wrapper.find('.find-sum').text()).toContain('勾选了 599 处')
    await wrapper.find('.find-act button').trigger('click')
    expect(wrapper.find('.m-modal').text()).toContain('共 599 处，涉及 10 章。')
  })

  it('折叠一章只收起它的行；点最后一章的结果照样跳到那一处', async () => {
    const { wrapper } = panel()
    await wrapper.find('input').setValue('甲')
    await wrapper.find('.find-ch').trigger('click')
    expect(wrapper.find('.find-hits').attributes('data-hits')).toBe('450')
    expect(chapterRows(wrapper).slice(0, 2)).toEqual(['第 1 章 · 雨夜', '第 2 章 · 雨夜'])
    await scrollTo(wrapper, 1_000_000)
    const hits = wrapper.findAll('.find-hit')
    await hits[hits.length - 1].trigger('click')
    expect(wrapper.emitted('jump')).toEqual([[{ chapterId: 'c9', query: '甲', nth: 49 }]])
  })

  it('替换预览只挂载前面几章，确认时仍按全部勾选的位置交出', async () => {
    const chapters = Array.from({ length: 40 }, (_, index) => chapter(`p${index}`, index, '甲甲甲'))
    const applyReplace = vi.fn(async (_request: { plans: Array<{ count: number }> }) => {})
    const wrapper = mount(WriteSearchPanel, { attachTo: document.body, props: { chapters, volumeChapterIds: [], currentChapterId: 'p0', currentContent: '甲甲甲', applyReplace } })
    await wrapper.find('input').setValue('甲')
    await wrapper.find('.find-toggle').trigger('click')
    await wrapper.find('input[aria-label="替换为"]').setValue('丙')
    await wrapper.find('.find-act button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.m-modal').text()).toContain('共 120 处，涉及 40 章。')
    const mounted = wrapper.findAll('.rp-ch').length
    expect(mounted).toBeGreaterThan(0)
    expect(mounted).toBeLessThan(40)
    await wrapper.findAll('.m-modal-f button')[1].trigger('click')
    await flushPromises()
    expect(applyReplace.mock.calls[0][0].plans.map(plan => plan.count)).toEqual(Array(40).fill(3))
  })

  it('聚焦中的行滚出视野也不卸载，前后行一起留着', async () => {
    const { wrapper } = panel()
    await wrapper.find('input').setValue('甲')
    const button = wrapper.findAll('.find-hit')[3].element as HTMLButtonElement
    button.focus()
    await wrapper.find('.find-hits').trigger('focusin')
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await scrollTo(wrapper, 15_000)
    expect(button.isConnected).toBe(true)
    expect(document.activeElement).toBe(button)
    expect(button.closest('.find-slot')!.nextElementSibling).not.toBeNull()
  })
})
