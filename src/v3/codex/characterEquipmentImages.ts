import type { DataPanelItem, DataPanelField, Novel, Character, EquipmentState } from '@/types/novel'
import type { ImagePlacement, ImageProjectManifest } from '@/types/image'
import { bindDataPanelProposalSource } from '@/services/dataPanelProposalSource'
import { captureDataPanelReferenceItem, projectDataPanelReferences, recordDataPanelReference } from '@/services/dataPanelReference'

type CharacterWithPanel = Character & { dataPanelId?: string }

export interface CharacterCarriedItem extends DataPanelItem {
  item: DataPanelItem
  image?: ImagePlacement
}

const equipmentCategories = new Set<DataPanelItem['category']>(['装备', '道具'])
const now = () => new Date().toISOString()

function nextId(novel: Novel, prefix: string) {
  const used = new Set((novel.dataPanels || []).map(item => item.id))
  let id = prefix
  let index = 1
  while (used.has(id)) id = `${prefix}-${index++}`
  return id
}

function descriptionField(description: string): DataPanelField[] {
  return description.trim()
    ? [{ id: `description-${Date.now().toString(36)}`, name: '说明', value: description.trim(), type: 'text', note: '', unit: '', autoCalculate: false }]
    : []
}

function panelForCharacter(novel: Novel, character: CharacterWithPanel): DataPanelItem | undefined {
  const explicit = character.dataPanelId && novel.dataPanels?.find(item => item.id === character.dataPanelId)
  if (explicit && explicit.category === '角色' && (!explicit.characterId || explicit.characterId === character.id)) return explicit
  return novel.dataPanels?.find(item => item.category === '角色' && item.characterId === character.id)
}

export function ensureCharacterDataPanel(novel: Novel, character: Character): DataPanelItem {
  const target = character as CharacterWithPanel
  novel.dataPanels ||= []
  const existing = panelForCharacter(novel, target)
  if (existing) {
    target.dataPanelId = existing.id
    if (!existing.characterId) {
      const before = captureDataPanelReferenceItem(existing)
      existing.characterId = character.id
      recordDataPanelReference(existing, before, { kind: 'author' }, now(), crypto.randomUUID())
    }
    return existing
  }
  const timestamp = now()
  const item: DataPanelItem = {
    id: nextId(novel, `character-${character.id}`), category: '角色', name: character.name,
    fields: [], relatedKeywords: [...(character.aliases || [])], characterId: character.id,
    createdAt: timestamp, updatedAt: timestamp,
  }
  novel.dataPanels.push(item)
  target.dataPanelId = item.id
  return item
}

export function ensureEquipmentItemPanel(
  novel: Novel,
  input: { name: string; description?: string; category: '装备' | '道具'; ownerCharacterId?: string | null },
): DataPanelItem {
  novel.dataPanels ||= []
  const name = input.name.trim()
  if (!name) throw new Error('道具或装备名称不能为空')
  const owner = input.ownerCharacterId ? novel.characters.find(character => character.id === input.ownerCharacterId) : undefined
  if (input.ownerCharacterId && !owner) throw new Error('持有人已不存在，请重新选择。')
  const ownerPanel = owner ? ensureCharacterDataPanel(novel, owner) : undefined
  const existing = novel.dataPanels.find(item => equipmentCategories.has(item.category) && item.name === name)
  if (existing) {
    const before = captureDataPanelReferenceItem(existing)
    existing.category = input.category
    if (input.ownerCharacterId !== undefined) existing.ownerItemId = ownerPanel?.id
    existing.equipmentState ||= 'stored'
    if (input.description?.trim()) {
      const field = existing.fields.find(row => row.name === '说明')
      if (field) field.value = input.description.trim()
      else existing.fields.push(...descriptionField(input.description))
    }
    existing.updatedAt = now()
    recordDataPanelReference(existing, before, { kind: 'author' }, existing.updatedAt, crypto.randomUUID())
    return existing
  }
  const timestamp = now()
  const item: DataPanelItem = {
    id: nextId(novel, `equipment-${Date.now().toString(36)}`), category: input.category, name,
    fields: descriptionField(input.description || ''), relatedKeywords: [], ownerItemId: ownerPanel?.id,
    equipmentState: 'stored', createdAt: timestamp, updatedAt: timestamp,
  }
  novel.dataPanels.push(item)
  return item
}

export function transferEquipmentOwner(novel: Novel, itemPanelId: string, nextCharacterId: string | null | undefined,
  edit?: { name: string; chapterId?: string; quote?: string }): DataPanelItem | undefined {
  const item = novel.dataPanels?.find(row => row.id === itemPanelId)
  if (!item || !equipmentCategories.has(item.category)) return undefined
  const next = nextCharacterId ? novel.characters.find(character => character.id === nextCharacterId) : undefined
  if (nextCharacterId && !next) throw new Error('持有人已不存在，请重新选择。')
  const chapter = edit?.chapterId && novel.chapters.find(row => row.id === edit.chapterId)
  if (edit?.chapterId && !chapter) throw new Error('来源章节已不存在。')
  const binding = chapter && bindDataPanelProposalSource(novel, chapter, {
    itemId: item.id, itemName: item.name, fieldId: 'ownerItemId', fieldName: '持有人',
    oldValue: item.ownerItemId || '', newValue: nextCharacterId || '', reason: edit?.quote || '', chapterIndex: chapter.chapterIndex,
  }, 'chapter')
  const timestamp = now()
  const before = captureDataPanelReferenceItem(item)
  if (nextCharacterId !== undefined) item.ownerItemId = next ? ensureCharacterDataPanel(novel, next).id : undefined
  item.equipmentState ||= 'stored'
  item.updatedAt = timestamp
  recordDataPanelReference(item, before, chapter && binding && binding.kind === 'chapter'
    ? { ...binding, chapterIndex: chapter.chapterIndex } : { kind: 'author' }, timestamp, crypto.randomUUID())
  if (edit?.name.trim() && edit.name.trim() !== item.name) {
    const renamed = captureDataPanelReferenceItem(item)
    item.name = edit.name.trim()
    recordDataPanelReference(item, renamed, { kind: 'author' }, timestamp, crypto.randomUUID())
  }
  return item
}

export function characterCarriedItems(
  novel: Novel,
  character: Character,
  manifest: ImageProjectManifest,
  options: { atChapterIndex?: number; snapshots?: DataPanelItem[] } = {},
): CharacterCarriedItem[] {
  const panelId = panelForCharacter(novel, character)?.id
  if (!panelId) return []
  const panels = options.snapshots || (options.atChapterIndex === undefined ? novel.dataPanels || [] : projectDataPanelReferences(novel, options.atChapterIndex + 1).items)
  const placements = manifest.placements.filter(placement => placement.targetKind === 'item')
  return panels
    .filter(item => equipmentCategories.has(item.category) && item.ownerItemId === panelId && !['consumed', 'lost'].includes(item.equipmentState || 'stored'))
    .map(item => Object.assign({ ...item }, { item, image: placements.find(placement => placement.targetId === item.id) }))
}

export const equipmentStateLabels: Record<EquipmentState, string> = {
  stored: '持有', equipped: '已装备', consumed: '已消耗', lost: '已丢失',
}
