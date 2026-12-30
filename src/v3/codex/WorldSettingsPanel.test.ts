// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import WorldSettingsPanel from './WorldSettingsPanel.vue'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { windowCloseContext } from '@/services/windowClose'
import { characterStateFixture } from '@/test/characterStateFixture'
import { createCreationDraftFromNovel } from '@/services/reconstructionCreation'
import type { KBEntry } from '@/types/knowledge'

const { guards, dialogs } = vi.hoisted(() => ({
  guards: {} as { leave?: () => unknown; update?: (to: { path: string }, from: { path: string }) => unknown },
  dialogs: [] as Array<{ onPositiveClick: () => void; onNegativeClick: () => void }>,
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/codex/a', fullPath: '/codex/a?tab=world', params: {}, query: {} }),
  onBeforeRouteLeave: (guard: typeof guards.leave) => { guards.leave = guard },
  onBeforeRouteUpdate: (guard: typeof guards.update) => { guards.update = guard },
}))
vi.mock('@/v3/feedback', () => ({
  useMessage: () => ({ success: vi.fn(), error: vi.fn() }),
  useDialog: () => ({ warning: (options: typeof dialogs[number]) => { dialogs.push(options) } }),
}))

let pinia: ReturnType<typeof createPinia>, wrapper: ReturnType<typeof mount> | undefined
beforeEach(() => { pinia = createPinia(); setActivePinia(pinia); dialogs.length = 0 })
afterEach(() => { wrapper?.unmount(); wrapper = undefined; disposePinia(pinia) })

function open(withContract = true) {
  const created = characterStateFixture(), novel = useNovelStore().getNovel(created.novel.id)!
  novel.settings.worldBuilding.worldType = '架空港城'
  novel.settings.worldBuilding.specialRules = '灵力只能白天恢复\n死人不能复活'
  const draft = withContract ? createCreationDraftFromNovel(novel, '2026-12-01T00:00:00.000Z') : undefined
  if (draft) draft.contract.worldRules = ['灵力只能白天恢复']
  wrapper = mount(WorldSettingsPanel, { props: { novel, draft }, global: { plugins: [pinia], stubs: { RouterLink: RouterLinkStub } } })
  return novel
}
const field = (label: string) => wrapper!.findAll('.m-field').find(item => item.find('label').text() === label)!.get('textarea')
const button = (label: string) => wrapper!.findAll('button').find(item => item.text() === label)!

it('按现有设定填好表单，改了才能保存', async () => {
  const novel = open()
  expect((field('世界类型').element as HTMLTextAreaElement).value).toBe('架空港城')
  expect(wrapper!.get('.world-save').text()).toContain('没有未保存的修改')
  expect(button('保存').attributes('disabled')).toBeDefined()
  const save = vi.spyOn(useNovelStore(), 'saveWorldSettings').mockResolvedValue(true)
  await field('社会结构').setValue('船帮管港')
  expect(windowCloseContext('/codex/a')?.dirty).toBe(true)
  await button('保存').trigger('click')
  await flushPromises()
  const [id, form, expected] = save.mock.calls[0]
  expect([id, form.socialStructure, expected.socialStructure]).toEqual([novel.id, '船帮管港', novel.settings.worldBuilding.socialStructure])
})

it('保存失败时留住输入并说明原因', async () => {
  open()
  vi.spyOn(useNovelStore(), 'saveWorldSettings').mockRejectedValue(new Error('这些设定在别处改过，这次没有保存。'))
  await field('社会结构').setValue('船帮管港')
  await button('保存').trigger('click')
  await flushPromises()
  expect(wrapper!.get('[role="alert"]').text()).toContain('别处改过')
  expect((field('社会结构').element as HTMLTextAreaElement).value).toBe('船帮管港')
})

it('不在契约里的旧规则单独列出，点一下加进世界规则', async () => {
  open()
  expect(wrapper!.get('.world-extra').text()).toContain('死人不能复活')
  await button('加进世界规则').trigger('click')
  expect((field('世界规则').element as HTMLTextAreaElement).value).toBe('灵力只能白天恢复\n死人不能复活')
  expect(wrapper!.find('.world-extra').exists()).toBe(false)
})

it('没有契约的书不显示存不下的禁区', () => {
  open(false)
  expect(wrapper!.text()).not.toContain('不能出现的内容')
  expect((field('世界规则').element as HTMLTextAreaElement).value).toBe('灵力只能白天恢复\n死人不能复活')
})

it('没保存就离开要先问，只换页签不问', async () => {
  open()
  expect(guards.leave!()).toBe(true)
  await field('社会结构').setValue('船帮管港')
  expect(guards.update!({ path: '/codex/a' }, { path: '/codex/a' })).toBe(true)
  const stay = guards.leave!(); dialogs[0].onNegativeClick()
  expect(await stay).toBe(false)
  const leave = guards.update!({ path: '/codex/b' }, { path: '/codex/a' }); dialogs[1].onPositiveClick()
  expect(await leave).toBe(true)
})

it('只列本书挂载的世界观、势力、地点条目，点开看原文', async () => {
  const knowledge = useKnowledgeStore()
  const entry = (id: string, category: string, title: string): KBEntry => ({ id, category, title, content: title + '的来历', summary: '', tags: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...(id === 'b' ? { visibility: { mode: 'never' as const } } : {}) })
  const base = (id: string, entries: KBEntry[]) => ({ id, name: id, description: '', entries, createdAt: '2026-12-01T00:00:00.000Z' })
  knowledge.knowledgeBases = [base('mounted', [entry('a', '地点', '潮汐塔'), entry('b', '势力', '盐商会'), entry('c', '人物', '林舟')]), base('other', [entry('d', '地点', '北境')])]
  open().knowledgeBaseIds = ['mounted']
  await flushPromises()
  const rows = wrapper!.findAll('.world-entries button')
  expect(rows.map(row => row.get('b').text())).toEqual(['盐商会', '潮汐塔'])
  expect(rows[0].text()).toContain('不发给 AI')
  await rows[1].trigger('click')
  expect(wrapper!.get('.world-entry-text').text()).toBe('潮汐塔的来历')
  expect(wrapper!.findAllComponents(RouterLinkStub).some(link => {
    const to = link.props('to') as { query?: Record<string, string> }
    return to.query?.base === 'mounted' && to.query.entry === 'a'
  })).toBe(true)
})
