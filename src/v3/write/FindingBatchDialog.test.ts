// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ReviewFinding } from '@/types/reconstruction'
import FindingBatchBar from './FindingBatchBar.vue'
import FindingBatchDialog from './FindingBatchDialog.vue'
import type { FindingBatch, FindingBatchItem } from './findingBatch'

const content = '林澈推门进来。灯还亮着。\n他没有拆信。雨停了。'

function finding(id: string, quotedText = '', patch: Partial<ReviewFinding> = {}): ReviewFinding {
  return { id, type: 'continuity', severity: 'warning', title: '标题' + id, explanation: '说明' + id, chapterId: 'c1', quotedText,
    evidence: [], blocksFinalization: false, status: 'open', ...patch }
}
function item(id: string, before: string, text: string, patch: Partial<FindingBatchItem> = {}): FindingBatchItem {
  return { id, findingIds: [id], baseContent: content, start: content.indexOf(before), before, suggested: text, text, checked: true, ...patch }
}
function batch(patch: Partial<FindingBatch> = {}): FindingBatch {
  return { status: 'done', startedAt: Date.now(), phase: 'writing', total: 2, completed: 2, unwritten: [], items: [], skipped: [], error: '', stopped: false, controller: new AbortController(), ...patch }
}

let wrapper: ReturnType<typeof mount>
afterEach(() => { wrapper?.unmount(); document.body.innerHTML = '' })
function open(value: FindingBatch, props: Record<string, unknown> = {}) {
  wrapper = mount(FindingBatchDialog, { attachTo: document.body, props: { batch: value, content, manual: [], left: 0, busy: false, locked: false,
    findings: [finding('a', '灯还亮着。'), finding('b', '他没有拆信。')], ...props } })
  return wrapper
}
const button = (text: string) => wrapper.findAll('button').find(node => node.text().includes(text))!

describe('一起修改清单', () => {
  it('每处列出批注、原文和改后的文字，按勾选数采纳', async () => {
    open(batch({ items: [item('a', '灯还亮着。', '灯已经灭了。'), item('b', '他没有拆信。', '他拆开了信。', { checked: false })] }))
    const rows = wrapper.findAll('.fb-item')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('标题a')
    expect(rows[0].text()).toContain('说明a')
    expect(rows[0].get('.fb-before').text()).toBe('灯还亮着。')
    expect(rows[0].get('.fb-after').text()).toContain('灯已经灭了。')
    await button('采纳勾选的 1 处').trigger('click')
    expect(wrapper.emitted('accept')).toHaveLength(1)
    await rows[1].get('input[type="checkbox"]').setValue(true)
    expect(wrapper.emitted('check')).toEqual([['b', true]])
  })

  it('两边只显示会互相替换的整句，不带前后文', () => {
    open(batch({ items: [item('a', '灯还亮着。', '灯已经灭了。')] }))
    expect(wrapper.get('.fb-before').text()).toBe('灯还亮着。')
    expect(wrapper.get('.fb-after').text()).toBe('改第 1 处的文字：灯已经灭了。')
  })

  it('点一下改后的文字就能直接改，改过的可以恢复 AI 写的', async () => {
    open(batch({ items: [item('a', '灯还亮着。', '灯已经灭了。', { text: '灯早就灭了。' })] }))
    await wrapper.get('.fb-after').trigger('click')
    const area = wrapper.get('textarea')
    expect((area.element as HTMLTextAreaElement).value).toBe('灯早就灭了。')
    await area.setValue('灯灭了很久。')
    expect(wrapper.emitted('edit')).toEqual([['a', '灯灭了很久。']])
    await area.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.emitted('close')).toBeUndefined()
    await button('恢复 AI 写的').trigger('click')
    expect(wrapper.emitted('edit')!.slice(-1)[0]).toEqual(['a', '灯已经灭了。'])
  })

  it('原句改过、批注处理过或改回原文的不能勾选，也不计入采纳数', () => {
    open(batch({ items: [item('a', '灯还亮着。', '灯已经灭了。'), item('b', '他没有拆信。', '他拆开了信。'), item('c', '雨停了。', '雨停了。')] }),
      { content: content.replace('灯还亮着', '灯忽然灭了'), findings: [finding('a', '灯还亮着。'), finding('b', '他没有拆信。', { status: 'intentional' }), finding('c', '雨停了。')] })
    expect(wrapper.findAll('.fb-item input').every(node => node.attributes('disabled') !== undefined)).toBe(true)
    expect(wrapper.text()).toContain('原文已经改过，这一处不能采纳')
    expect(wrapper.text()).toContain('这条批注已经处理过')
    expect(wrapper.text()).toContain('和原文一样，不会改')
    expect(button('采纳勾选的 0 处').attributes('disabled')).toBeDefined()
  })

  it('不能自动改的批注单独列出原因，已经在清单里的不重复列', () => {
    const chapter = finding('m')
    open(batch({ items: [item('a', '灯还亮着。', '灯已经灭了。')], skipped: [{ findingIds: ['b'], before: '', reason: 'AI 没有改：批注不成立', retry: false }] }),
      { findings: [finding('a', '灯还亮着。'), finding('b', '他没有拆信。'), chapter],
        manual: [{ finding: chapter, reason: '说的是整章，没有指到具体句子' }, { finding: finding('a'), reason: '原句已经改过，重审后再看' }] })
    const rest = wrapper.get('.fb-rest').findAll('li').map(node => node.text())
    expect(rest).toHaveLength(2)
    expect(rest[0]).toContain('AI 没有改：批注不成立')
    expect(rest[1]).toContain('说的是整章，没有指到具体句子')
  })

  it('还在写的时候可以看、可以改字，写完或停止后才能采纳', () => {
    open(batch({ status: 'running', completed: 1, items: [item('a', '灯还亮着。', '灯已经灭了。')] }))
    expect(wrapper.text()).toContain('1 / 2 处有结果了')
    expect(button('采纳勾选的 1 处').attributes('disabled')).toBeDefined()
    expect(button('停止')).toBeTruthy()
  })

  it('写的过程中不列 AI 没改的，写完才列', async () => {
    const skipped = [{ findingIds: ['b'], before: '', reason: 'AI 没有改：和原文一样', retry: false }]
    open(batch({ status: 'running', completed: 1, skipped }))
    expect(wrapper.find('.fb-rest').exists()).toBe(false)
    await wrapper.setProps({ batch: batch({ skipped }) })
    expect(wrapper.get('.fb-rest').text()).toContain('AI 没有改：和原文一样')
  })
})

describe('一条批注引用几句', () => {
  it('有一处给了改法，其余没改的不列进要你自己处理；全都没改只列一次', () => {
    open(batch({ items: [item('a', '灯还亮着。', '灯灭了。')], skipped: [
      { findingIds: ['a'], before: '', reason: 'AI 没有改：这一处不用改', retry: false },
      { findingIds: ['b'], before: '', reason: 'AI 没有改：理由一', retry: false }, { findingIds: ['b'], before: '', reason: 'AI 没有改：理由二', retry: false }] }))
    expect(wrapper.findAll('.fb-rest li')).toHaveLength(1)
    expect(wrapper.get('.fb-rest').text()).toContain('标题b')
  })
})

describe('一起修改进度条', () => {
  const bar = (value?: FindingBatch, left = 0) => { wrapper = mount(FindingBatchBar, { props: { batch: value, left, fixable: 3, disabled: false } }); return wrapper }

  it('没有清单时说明会改几处，点一下开始', async () => {
    bar()
    expect(wrapper.text()).toContain('批注指到的原文有 3 处')
    await button('一起修改').trigger('click')
    expect(wrapper.emitted('start')).toHaveLength(1)
  })

  it('停在半路时说明原因和还差几处，可以接着写', async () => {
    bar(batch({ total: 5, completed: 3, error: '内容写到一半就到了输出上限。', items: [item('a', '灯还亮着。', '灯灭了。')] }), 3)
    expect(wrapper.text()).toContain('清单里有 1 处改法，还有 3 处要写。停在这里：内容写到一半就到了输出上限。')
    await button('接着写').trigger('click')
    expect(wrapper.emitted('resume')).toHaveLength(1)
  })

  it('正在写时说明在等什么、过了多久', async () => {
    bar(batch({ status: 'running', phase: 'thinking', startedAt: Date.now() - 125_000, completed: 0 }))
    expect(wrapper.text()).toContain('模型在思考，还没动笔')
    expect(wrapper.text()).toContain('0 / 2 处有结果了')
    expect(wrapper.get('.fbb-time').text()).toBe('已过 2 分 05 秒。')
    await wrapper.setProps({ batch: batch({ status: 'running', phase: 'writing', completed: 1 }) })
    expect(wrapper.text()).not.toContain('思考')
  })

  it('全部写完后只剩打开清单', () => {
    bar(batch({ items: [item('a', '灯还亮着。', '灯灭了。')] }))
    expect(wrapper.findAll('button').map(node => node.text())).toEqual(['打开清单'])
  })
})
