// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { EditorContent, type Editor } from '@tiptap/vue-3'
import PlainTextEditor from './PlainTextEditor.vue'

let wrapper: ReturnType<typeof mount>
let nextFrame: number
const frames = new Map<number, FrameRequestCallback>()

beforeEach(() => {
  vi.useFakeTimers()
  nextFrame = 0
  frames.clear()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})

afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function openEditor(text = '第一段。\n第二段。') {
  wrapper = mount(PlainTextEditor, { attachTo: document.body, props: { modelValue: text },
    slots: { default: '<section class="chapter-gate"><button>全章审校</button></section>' } })
  await flushPromises()
  await vi.waitFor(() => expect(wrapper.emitted('ready')).toHaveLength(1))
  const editor = wrapper.getComponent(EditorContent).props('editor')!
  // DOM test geometry cannot perform the browser's native selection scrolling.
  // Exercise our scrolling against an explicit viewport, leaving selection mapping real.
  editor.setOptions({ editorProps: { ...editor.options.editorProps, handleScrollToSelection: () => true } })
  const viewport = wrapper.element as HTMLElement
  Object.defineProperties(viewport, { clientHeight: { value: 600 }, scrollHeight: { value: 1800 } })
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 700, height: 600 } as DOMRect)
  vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 510, bottom: 546, left: 100, right: 100 })
  return { editor, viewport, api: wrapper.vm as unknown as InstanceType<typeof PlainTextEditor> }
}

function dispatchComposition(type: 'compositionstart' | 'compositionend') {
  wrapper.get('.pte-doc').element.dispatchEvent(new Event(type, { bubbles: true }))
}

function placeCaretAtEnd(editor: Editor) {
  editor.commands.setTextSelection(editor.state.doc.content.size - 1)
}

async function settleComposition() {
  await vi.advanceTimersByTimeAsync(30)
  await flushPromises()
}

describe('正文与定稿检查共享滚动区域', () => {
  it('定稿检查位于编辑内容之外，不进入正文或历史恢复内容', async () => {
    const { api } = await openEditor()
    expect(wrapper.get('.pte-content').element.nextElementSibling).toBe(wrapper.get('.chapter-gate').element)
    expect(wrapper.get('.pte-doc').element.contains(wrapper.get('.chapter-gate').element)).toBe(false)
    expect(api.getText()).toBe('第一段。\n第二段。')
    api.replaceDocument('恢复的正文。')
    expect(api.getText()).toBe('恢复的正文。')
    expect(wrapper.get('.chapter-gate').text()).toBe('全章审校')
  })

  it('审校定位滚动共享区域，并保留正文偏移选区', async () => {
    const { viewport, api } = await openEditor()
    viewport.scrollTop = 200
    expect(api.revealRange(1, 3, { focus: false })).toBe(true)
    expect(viewport.scrollTop).toBe(310)
    expect(api.getSelectionOffsets()).toEqual({ start: 1, end: 3 })
    expect((wrapper.get('.pte-content').element as HTMLElement).scrollTop).toBe(0)
  })

  it('输入后在共享区域跟随光标，滚动能通知批注与选区工具', async () => {
    const { editor, viewport } = await openEditor()
    vi.spyOn(editor.view, 'hasFocus').mockReturnValue(true)
    viewport.scrollTop = 300
    editor.commands.insertContent('新')
    for (const callback of frames.values()) callback(0)
    expect(viewport.scrollTop).toBe(310)
    expect((wrapper.get('.pte-doc').element as HTMLElement).style.paddingBottom).toBe('200px')
    await wrapper.trigger('scroll')
    expect(wrapper.emitted('scroll')).toHaveLength(1)
    const updates = wrapper.emitted('update:modelValue')!
    expect(updates[updates.length - 1]).toEqual(['新第一段。\n第二段。'])
  })
})

describe('粘贴', () => {
  function paste(data: Record<string, string>) {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => data[type] ?? '', files: [], types: Object.keys(data) } })
    wrapper.get('.pte-doc').element.dispatchEvent(event)
  }

  it('从对话里复制来的续写不带进多余空行', async () => {
    const { editor } = await openEditor('第一段。')
    placeCaretAtEnd(editor)
    paste({ 'text/plain': '\n\n他推开门。\n\n没人应声。' })
    expect(wrapper.emitted('update:modelValue')!.slice(-1)[0]).toEqual(['第一段。\n他推开门。\n没人应声。'])
  })

  it('正文里自己复制的一段保留场景分隔', async () => {
    const { editor } = await openEditor('第一段。')
    placeCaretAtEnd(editor)
    paste({ 'text/plain': '夜。\n\n次日。', 'text/html': '<p data-pm-slice="1 1 []">夜。</p>' })
    expect(wrapper.emitted('update:modelValue')!.slice(-1)[0]).toEqual(['第一段。夜。\n\n次日。'])
  })
})

describe('输入法组合输入边界', () => {
  it('组合中途不向外发出中间态，组合结束后同步已确认文本', async () => {
    const { editor } = await openEditor('正文')
    placeCaretAtEnd(editor)
    dispatchComposition('compositionstart')
    editor.commands.insertContent('y')
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    dispatchComposition('compositionend')
    await settleComposition()
    expect(wrapper.emitted('update:modelValue')).toEqual([['正文y']])
    expect(wrapper.emitted('compositionstart')).toHaveLength(1)
    expect(wrapper.emitted('compositionend')).toHaveLength(1)
  })

  it('即使最后一次 compositionupdate 已经更新 doc，compositionend 仍会同步最终文本', async () => {
    const { editor } = await openEditor('正文')
    placeCaretAtEnd(editor)
    dispatchComposition('compositionstart')
    editor.commands.insertContent('雨')
    editor.commands.insertContent('h')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    dispatchComposition('compositionend')
    await settleComposition()
    expect(wrapper.emitted('update:modelValue')).toEqual([['正文雨h']])
  })

  it('连续快速结束并开始下一轮组合时先同步上一轮且不混入下一轮', async () => {
    const { editor } = await openEditor('正文')
    placeCaretAtEnd(editor)
    dispatchComposition('compositionstart')
    editor.commands.insertContent('雨')
    dispatchComposition('compositionend')
    dispatchComposition('compositionstart')
    editor.commands.insertContent('h')
    dispatchComposition('compositionend')
    await settleComposition()

    expect(wrapper.emitted('update:modelValue')).toEqual([['正文雨'], ['正文雨h']])
    expect(wrapper.emitted('compositionend')).toHaveLength(2)
  })

  it('blur 兜底丢弃中间态并保留此前确认编辑的撤销能力', async () => {
    const { editor, api } = await openEditor('正文')
    placeCaretAtEnd(editor)
    editor.commands.insertContent('已确认')
    dispatchComposition('compositionstart')
    editor.commands.insertContent('yu')
    expect(editor.view.composing).toBe(true)
    expect(api.getText()).toBe('正文已确认yu')
    await wrapper.get('.pte-doc').trigger('blur')
    await vi.advanceTimersByTimeAsync(49)
    expect(wrapper.emitted('compositionend')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)

    expect(editor.view.composing).toBe(false)
    expect(wrapper.emitted('compositionend')).toHaveLength(1)
    expect(api.getText()).toBe('正文已确认')
    expect(wrapper.emitted('update:modelValue')).toEqual([['正文已确认']])
    expect(editor.commands.undo()).toBe(true)
    expect(api.getText()).toBe('正文')
  })

  it('先 blur 后收到 compositionend 时仍提交最终上屏文本', async () => {
    const { editor } = await openEditor('正文')
    placeCaretAtEnd(editor)
    dispatchComposition('compositionstart')
    editor.commands.insertContent('雨')
    expect(editor.view.composing).toBe(true)
    await wrapper.get('.pte-doc').trigger('blur')
    await vi.advanceTimersByTimeAsync(40)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    dispatchComposition('compositionend')
    await settleComposition()

    expect(wrapper.emitted('update:modelValue')).toEqual([['正文雨']])
    expect(wrapper.emitted('compositionend')).toHaveLength(1)
  })

  it('结束事件后的等待期间仍暂缓批注装饰', async () => {
    const { editor } = await openEditor('正文')
    dispatchComposition('compositionstart')
    dispatchComposition('compositionend')
    expect(editor.view.composing).toBe(false)
    const dispatch = vi.spyOn(editor.view, 'dispatch')
    await wrapper.setProps({ marks: [{ id: 'mark', start: 0, end: 1, cls: 'mk-hint' }] })
    expect(dispatch).not.toHaveBeenCalled()
    await settleComposition()
    expect(wrapper.find('[data-mark="mark"]').exists()).toBe(true)
  })

  it('仍在组词时再次收到 compositionstart 不发出中间态', async () => {
    const { editor } = await openEditor('正文')
    placeCaretAtEnd(editor)
    dispatchComposition('compositionstart')
    editor.commands.insertContent('yu')
    expect(editor.view.composing).toBe(true)
    dispatchComposition('compositionstart')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    editor.commands.insertContentAt({ from: 3, to: 5 }, '雨')
    dispatchComposition('compositionend')
    await settleComposition()
    expect(wrapper.emitted('update:modelValue')).toEqual([['正文雨']])
  })

  it('replaceDocument 清除旧文档的失焦兜底，普通输入仍能同步', async () => {
    const { editor, api } = await openEditor('正文')
    placeCaretAtEnd(editor)
    dispatchComposition('compositionstart')
    editor.commands.insertContent('y')
    await wrapper.get('.pte-doc').trigger('blur')
    api.replaceDocument('替换后')
    expect(editor.view.composing).toBe(false)
    expect(wrapper.emitted('compositionend')).toHaveLength(1)
    placeCaretAtEnd(editor)
    editor.commands.insertContent('。')
    await vi.advanceTimersByTimeAsync(60)
    expect(wrapper.emitted('compositionend')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')).toEqual([['替换后。']])
  })

  it('先收到 compositionend 再 blur 时立即同步上屏文字', async () => {
    const { editor } = await openEditor('正文')
    placeCaretAtEnd(editor)
    dispatchComposition('compositionstart')
    editor.commands.insertContent('雨')
    dispatchComposition('compositionend')
    await wrapper.get('.pte-doc').trigger('blur')
    expect(wrapper.emitted('update:modelValue')).toEqual([['正文雨']])
    await settleComposition()
    expect(wrapper.emitted('compositionend')).toHaveLength(1)
  })
})
