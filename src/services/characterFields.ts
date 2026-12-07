import type { Character, CharacterFieldKey, CharacterFieldSettings } from '../types/novel'

export const CHARACTER_FIELDS: ReadonlyArray<{ key: CharacterFieldKey; label: string }> = [
  { key: 'aliases', label: '别称' }, { key: 'identity', label: '身份' }, { key: 'personality', label: '性格' },
  { key: 'powerLevel', label: '实力' }, { key: 'faction', label: '阵营' }, { key: 'status', label: '状态' }, { key: 'description', label: '描述' },
]
export const CUSTOM_FIELD_LIMIT = 20            // 一本书最多 20 个自定义栏
export const CUSTOM_FIELD_LABEL_MAX = 30        // 栏名最多 30 字
export const CUSTOM_FIELD_VALUE_MAX = 5000      // 每栏内容最多 5000 字
export const AVATAR_IMAGE_MAX_LENGTH = 300 * 1024

const defaultOrder = CHARACTER_FIELDS.map(field => field.key)
const powerGenres = new Set(['xuanhuan', 'xianxia', 'wuxia', 'game', 'scifi', 'multiverse'])
const powerSubGenres = new Set(['urban-supernatural', 'urban-cultivation', 'war-fantasy', 'original-fantasy', 'spiritual-revival', 'system-cheat'])

/** 上传头像：webp、png 或 jpeg 的 base64 data URL */
export function isAvatarImage(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > AVATAR_IMAGE_MAX_LENGTH) return false
  const match = /^data:image\/(?:webp|png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  return !!match && match[1].length % 4 === 0
}

/** 未设置过的作品显示全部内置栏和头像 */
export function characterFieldSettings(settings: { characterFields?: CharacterFieldSettings } | undefined): CharacterFieldSettings {
  return settings?.characterFields ?? { order: [...defaultOrder], hidden: [], custom: [] }
}

export function isCharacterFieldVisible(settings: { characterFields?: CharacterFieldSettings } | undefined, key: CharacterFieldKey): boolean {
  return !settings?.characterFields?.hidden.some(hidden => hidden === key)
}

/** 按设置顺序输出有内容的自定义栏，压平内容中的换行和连续空白 */
export function customFieldLines(settings: { characterFields?: CharacterFieldSettings } | undefined, character: Pick<Character, 'customFields'>): string[] {
  return characterFieldSettings(settings).custom.flatMap(({ id, label }) => {
    const value = character.customFields?.[id]
    return value ? [`${label}：${value.trim().replace(/\s+/g, ' ')}`] : []
  })
}

/** 发给 AI 的人物资料只受这两样影响：隐藏了哪些栏、各人物自定义栏的文本。两份设置算出来相同，就不影响写作、审校和对话。 */
export function characterFieldsAiKey(settings: { characterFields?: CharacterFieldSettings } | undefined, characters: ReadonlyArray<Pick<Character, 'customFields'>>): string {
  return JSON.stringify([[...characterFieldSettings(settings).hidden].sort(), characters.map(character => customFieldLines(settings, character))])
}

/** 新作品仅在对应题材需要时隐藏「实力」 */
export function newBookCharacterFields(genre: string, subGenre: string): CharacterFieldSettings | undefined {
  if (!genre || powerGenres.has(genre) || powerSubGenres.has(subGenre)) return undefined
  return { order: [...defaultOrder], hidden: ['powerLevel'], custom: [] }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function assertCharacterFieldSettings(value: unknown): asserts value is CharacterFieldSettings {
  function fail(): never { throw new Error('人物资料栏设置格式无效。') }
  if (!isRecord(value) || Object.keys(value).some(key => !['order', 'hidden', 'custom', 'hideAvatars'].includes(key))) fail()
  const { order, hidden, custom, hideAvatars } = value
  if (!Array.isArray(order) || order.length !== defaultOrder.length || defaultOrder.some(key => !order.includes(key))) fail()
  if (!Array.isArray(hidden) || new Set(hidden).size !== hidden.length) fail()
  for (const key of hidden) if (key === 'status' || !defaultOrder.includes(key)) fail()
  if (!Array.isArray(custom) || custom.length > CUSTOM_FIELD_LIMIT) fail()
  const ids = new Set<string>()
  for (const field of custom) {
    if (!isRecord(field) || Object.keys(field).some(key => !['id', 'label', 'multiline'].includes(key))) fail()
    const { id, label, multiline } = field
    if (typeof id !== 'string' || !id.length || id.length > 64 || ids.has(id)
      || typeof label !== 'string' || !label.trim() || label.trim().length > CUSTOM_FIELD_LABEL_MAX
      || typeof multiline !== 'boolean') fail()
    ids.add(id)
  }
  if ('hideAvatars' in value && hideAvatars !== true) fail()
}

export function assertCustomFieldValues(value: unknown): asserts value is Record<string, string> {
  function fail(): never { throw new Error('人物自定义资料栏内容格式无效。') }
  if (!isRecord(value)) fail()
  const entries = Object.entries(value)
  if (entries.length > CUSTOM_FIELD_LIMIT || entries.some(([id, text]) => !id.length || id.length > 64
    || typeof text !== 'string' || !text.trim() || text.length > CUSTOM_FIELD_VALUE_MAX)) fail()
}
