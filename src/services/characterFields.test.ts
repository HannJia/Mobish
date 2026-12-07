import { describe, expect, it } from 'vitest'
import { AVATAR_IMAGE_MAX_LENGTH, assertCharacterFieldSettings, assertCustomFieldValues, characterFieldSettings, characterFieldsAiKey, customFieldLines,
  isAvatarImage, isCharacterFieldVisible, newBookCharacterFields } from './characterFields'
import type { CharacterFieldSettings } from '@/types/novel'

const order = ['aliases', 'identity', 'personality', 'powerLevel', 'faction', 'status', 'description'] as CharacterFieldSettings['order']
const fields = (extra: Partial<CharacterFieldSettings> = {}): CharacterFieldSettings => ({ order: [...order], hidden: [], custom: [], ...extra })

describe('人物资料栏', () => {
  it('shows every field and avatars for a book that never set them', () => {
    expect(characterFieldSettings(undefined)).toEqual(fields())
    expect(characterFieldSettings({})).toEqual(fields())
    expect(isCharacterFieldVisible({}, 'powerLevel')).toBe(true)
    expect(isCharacterFieldVisible({ characterFields: fields({ hidden: ['powerLevel'] }) }, 'powerLevel')).toBe(false)
  })

  it('hides 实力 by default only for genres without a power system', () => {
    expect(newBookCharacterFields('xuanhuan', '')).toBeUndefined()
    expect(newBookCharacterFields('urban', 'urban-cultivation')).toBeUndefined()
    expect(newBookCharacterFields('', '')).toBeUndefined()
    expect(newBookCharacterFields('urban', 'urban-life')).toEqual(fields({ hidden: ['powerLevel'] }))
    expect(newBookCharacterFields('history', '')).toEqual(fields({ hidden: ['powerLevel'] }))
  })

  it('lists filled custom fields in their order and flattens line breaks', () => {
    const settings = { characterFields: fields({ custom: [{ id: 'a', label: '职业', multiline: false }, { id: 'b', label: '口头禅', multiline: true }] }) }
    expect(customFieldLines(settings, { customFields: { b: ' 账不会说谎。\n  人会。 ', a: '书吏', gone: '已删的栏' } })).toEqual(['职业：书吏', '口头禅：账不会说谎。 人会。'])
    expect(customFieldLines(settings, {})).toEqual([])
    expect(customFieldLines({}, { customFields: { a: '书吏' } })).toEqual([])
  })

  it('accepts well-formed settings and rejects broken ones', () => {
    expect(() => assertCharacterFieldSettings(fields({ hidden: ['powerLevel', 'description'], custom: [{ id: 'x', label: '职业', multiline: false }], hideAvatars: true }))).not.toThrow()
    for (const broken of [
      { ...fields(), order: order.slice(1) }, { ...fields(), order: [...order.slice(1), 'aliases', 'aliases'] }, { ...fields(), hidden: ['status'] },
      { ...fields(), hidden: ['powerLevel', 'powerLevel'] }, fields({ custom: [{ id: 'x', label: '一', multiline: false }, { id: 'x', label: '二', multiline: false }] }),
      fields({ custom: [{ id: 'x', label: '  ', multiline: false }] }), { ...fields(), hideAvatars: false }, { ...fields(), extra: 1 },
    ]) expect(() => assertCharacterFieldSettings(broken)).toThrow('人物资料栏设置格式无效')
    expect(() => assertCustomFieldValues({ a: '书吏' })).not.toThrow()
    for (const broken of [{ a: '' }, { a: 3 }, []]) expect(() => assertCustomFieldValues(broken)).toThrow()
  })

  it('accepts small uploaded pictures only', () => {
    expect(isAvatarImage('data:image/webp;base64,AAAA')).toBe(true)
    expect(isAvatarImage('data:image/jpeg;base64,AAAA')).toBe(true)
    expect(isAvatarImage('data:image/gif;base64,AAAA')).toBe(false)
    expect(isAvatarImage('https://example.com/a.webp')).toBe(false)
    expect(isAvatarImage('data:image/webp;base64,' + 'A'.repeat(AVATAR_IMAGE_MAX_LENGTH))).toBe(false)
  })
  it('treats reordering, empty new fields and the avatar switch as invisible to AI', () => {
    const people = [{ customFields: { a: '书吏' } }]
    const base = { characterFields: fields({ custom: [{ id: 'a', label: '职业', multiline: false }] }) }
    const key = characterFieldsAiKey(base, people)
    expect(characterFieldsAiKey({ characterFields: { ...base.characterFields, order: [...order].reverse(), hideAvatars: true,
      custom: [...base.characterFields.custom, { id: 'b', label: '新栏', multiline: true }] } }, people)).toBe(key)
    expect(characterFieldsAiKey({ characterFields: { ...base.characterFields, hidden: ['faction'] } }, people)).not.toBe(key)
    expect(characterFieldsAiKey({ characterFields: { ...base.characterFields, custom: [{ id: 'a', label: '官职', multiline: false }] } }, people)).not.toBe(key)
  })
})
