// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import KnowledgeImportDialog from './KnowledgeImportDialog.vue'
import { useKnowledgeStore } from '@/stores/knowledge'

beforeEach(() => setActivePinia(createPinia()))
const stubs = { V3Modal: { props: ['show'], template: '<section v-if="show"><slot /><slot name="footer" /></section>' } }

function paste(area: HTMLTextAreaElement, data: Record<string, string>) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => data[type] ?? '' } })
  area.dispatchEvent(event)
  return event
}

describe('pasting into the knowledge import dialog', () => {
  it('turns content copied from a web page into headed text that can be split by heading', async () => {
    const kb = useKnowledgeStore().createKB('资料')
    const w = mount(KnowledgeImportDialog, { props: { show: true, kbId: kb.id }, global: { stubs } })
    const area = w.get('textarea').element as HTMLTextAreaElement
    const event = paste(area, { 'text/html': '<h2>一、设置</h2><p>驿由兵部管理。</p><h2>二、传递</h2><ul><li>急递铺</li></ul><button>分享</button>', 'text/plain': '一、设置 驿由兵部管理。' })
    await w.vm.$nextTick()
    expect(event.defaultPrevented).toBe(true)
    expect(area.value).toBe('## 一、设置\n\n驿由兵部管理。\n\n## 二、传递\n\n- 急递铺')
    expect(w.text()).toContain('已按网页结构整理粘贴的内容')
    await w.findAll('select')[0].setValue('1') // 第二项：按标题拆分
    expect(w.findAll('.split-preview li').map(item => item.text().replace(/\d.*$/, ''))).toEqual(['一、设置', '二、传递'])
  })

  it('leaves plain text pastes to the browser', async () => {
    const kb = useKnowledgeStore().createKB('资料')
    const w = mount(KnowledgeImportDialog, { props: { show: true, kbId: kb.id }, global: { stubs } })
    const event = paste(w.get('textarea').element as HTMLTextAreaElement, { 'text/plain': '只有文字' })
    expect(event.defaultPrevented).toBe(false)
    expect(w.text()).not.toContain('已按网页结构整理')
  })
})
