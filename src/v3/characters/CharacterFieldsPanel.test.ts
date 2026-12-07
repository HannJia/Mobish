// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import CharacterFieldsPanel from './CharacterFieldsPanel.vue'
import { useNovelStore } from '@/stores/novel'
import type { Character, CharacterFieldSettings } from '@/types/novel'

const { dialog, notify } = vi.hoisted(() => ({ dialog: { warning: vi.fn() }, notify: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => notify, useDialog: () => dialog }))

const order: CharacterFieldSettings['order'] = ['aliases', 'identity', 'personality', 'powerLevel', 'faction', 'status', 'description']
beforeEach(() => { setActivePinia(createPinia()); vi.clearAllMocks() })

function setup(fields?: CharacterFieldSettings) {
  const store = useNovelStore()
  const book = store.addNovel({ genre: 'xuanhuan', subGenre: '', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
    writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() })
  if (fields) book.settings.characterFields = fields
  // 面板只读人物上填没填过自定义栏，直接放一个人物进去
  if (fields?.custom.length) book.characters.push({ id: 'shen', name: '沈砚', customFields: { [fields.custom[0].id]: '账不会说谎。' } } as unknown as Character)
  const save = vi.spyOn(store, 'setCharacterFields').mockResolvedValue(true)
  const wrapper = mount(CharacterFieldsPanel, { props: { novel: store.getNovel(book.id)! } })
  return { wrapper, save, saved: () => save.mock.calls[save.mock.calls.length - 1][1] }
}

describe('人物资料栏面板', () => {
  it('lists the seven built-in fields, hides one, moves one and keeps 状态 visible', async () => {
    const { wrapper, saved } = setup()
    expect(wrapper.findAll('.fields-rows li .n').map(item => item.text())).toEqual(['别称', '身份', '性格', '实力', '阵营', '状态', '描述'])
    expect(wrapper.find('[aria-label="隐藏「状态」"]').exists()).toBe(false)
    await wrapper.get('[aria-label="隐藏「实力」"]').trigger('click')
    expect(saved()).toEqual({ order, hidden: ['powerLevel'], custom: [] })
    await flushPromises()
    await wrapper.get('[aria-label="上移「身份」"]').trigger('click')
    expect(saved().order.slice(0, 2)).toEqual(['identity', 'aliases'])
    expect(wrapper.get('[aria-label="上移「别称」"]').attributes('disabled')).toBeDefined()
  })

  it('turns avatars off, adds a field and renames it, refusing an empty name', async () => {
    const { wrapper, saved } = setup()
    await wrapper.get('[aria-label="本书人物显示头像"]').trigger('click')
    expect(saved().hideAvatars).toBe(true)
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text().includes('加一栏'))!.trigger('click')
    expect(saved().custom).toEqual([{ id: expect.stringMatching(/^field-/), label: '新栏', multiline: false }])
  })

  it('renames and deletes custom fields, asking first when characters filled them', async () => {
    const fields = { order, hidden: [], custom: [{ id: 'catch', label: '口头禅', multiline: false }] }
    const { wrapper, save, saved } = setup(fields)
    const input = wrapper.get('.fields-rows li.custom input')
    await input.setValue('  ')
    await input.trigger('blur')
    expect(notify.warning).toHaveBeenCalledWith('栏名不能为空')
    expect(save).not.toHaveBeenCalled()
    expect((input.element as HTMLInputElement).value).toBe('口头禅')
    await input.setValue(' 台词 ')
    expect(save).not.toHaveBeenCalled()
    await input.trigger('blur')
    expect(saved().custom[0].label).toBe('台词')
    await flushPromises()
    await wrapper.get('[aria-label="删掉「口头禅」栏"]').trigger('click')
    expect(dialog.warning).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('已有 1 个人物填了这一栏') }))
    expect(save).toHaveBeenCalledTimes(1)
    dialog.warning.mock.calls[0][0].onPositiveClick()
    expect(saved().custom).toEqual([])
  })

  it('commits a name on Enter after composition by blurring the input', async () => {
    const fields = { order, hidden: [], custom: [{ id: 'job', label: '新栏', multiline: false }] }
    const { wrapper, save } = setup(fields)
    const input = wrapper.get('input[aria-label="栏名"]')
    const blur = vi.spyOn(input.element as HTMLInputElement, 'blur')
    await input.setValue('职业')
    await input.trigger('keydown.enter', { isComposing: true })
    expect(blur).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    await input.trigger('keydown.enter')
    expect(blur).toHaveBeenCalledOnce()
  })
})
