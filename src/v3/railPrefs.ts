import { reactive, readonly } from 'vue'
import type { IconName } from './icons'

export type RailItemId = 'shelf' | 'write' | 'plan' | 'codex' | 'review' | 'auto' | 'breakdown' | 'style' | 'cloud'
export type RailItemKind = 'global' | 'book' | 'cloud'
export type RailMoveDirection = 'up' | 'down'

export interface RailItemDefinition {
  id: RailItemId
  label: string
  icon: IconName
  description: string
  kind: RailItemKind
  pinned: boolean
}

export interface RailPrefsState {
  items: RailItemDefinition[]
}

export const RAIL_ITEM_DEFINITIONS: readonly RailItemDefinition[] = [
  { id: 'shelf', label: '书架', icon: 'shelf', description: '管理作品、新建与备份', kind: 'global', pinned: true },
  { id: 'write', label: '写作', icon: 'pen', description: '专注章节正文、AI 协作与改稿', kind: 'book', pinned: true },
  { id: 'plan', label: '结构', icon: 'layers', description: '剧情规划、大纲分卷与场景编排', kind: 'book', pinned: true },
  { id: 'codex', label: '典籍', icon: 'book', description: '人物认知、关系网、时间线与图库', kind: 'book', pinned: true },
  { id: 'review', label: '审校', icon: 'stamp', description: '事实核对、文风体检与定稿把关', kind: 'book', pinned: true },
  { id: 'auto', label: '自动', icon: 'bolt', description: '按预算自动起草、审校与检查点确认', kind: 'book', pinned: false },
  { id: 'breakdown', label: '拆书', icon: 'search', description: '精读参考书结构、技法与原文证据', kind: 'global', pinned: false },
  { id: 'style', label: '文风', icon: 'type', description: '提取与管理个人写作风格档案', kind: 'global', pinned: false },
  { id: 'cloud', label: '云同步', icon: 'cloud', description: '多设备同步状态与云端配置', kind: 'cloud', pinned: false },
]

const STORAGE_KEY = 'mojian-v3-rail-prefs'
const definitionById = new Map(RAIL_ITEM_DEFINITIONS.map(item => [item.id, item]))
const defaultItems = () => RAIL_ITEM_DEFINITIONS.map(item => ({ ...item }))

type StoredRailItem = { id?: unknown; pinned?: unknown }
type StoredRailPrefs = { items?: unknown }

function readStoredValue(): unknown {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) as unknown : null
  } catch {
    return null
  }
}

function normalizeItems(value: unknown): RailItemDefinition[] {
  const defaults = defaultItems()
  const source = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as StoredRailPrefs).items)
      ? (value as StoredRailPrefs).items
      : []
  const seen = new Set<RailItemId>()
  const result: RailItemDefinition[] = []
  for (const entry of source as StoredRailItem[]) {
    const id = typeof entry?.id === 'string' && definitionById.has(entry.id as RailItemId)
      ? entry.id as RailItemId
      : null
    if (!id || seen.has(id)) continue
    const definition = definitionById.get(id)!
    seen.add(id)
    result.push({
      ...definition,
      pinned: id === 'shelf' ? true : typeof entry.pinned === 'boolean' ? entry.pinned : definition.pinned,
    })
  }
  for (const definition of defaults) {
    if (!seen.has(definition.id)) result.push(definition)
  }
  const shelf = result.find(item => item.id === 'shelf')
  if (shelf) shelf.pinned = true
  return result
}

const state = reactive<RailPrefsState>({ items: normalizeItems(readStoredValue()) })
export const railPrefs = readonly(state)

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      items: state.items.map(item => ({ id: item.id, pinned: item.pinned })),
    }))
  } catch {
    /* 浏览器存储不可用时保留当前内存配置 */
  }
}

export function setRailItemPinned(id: RailItemId, pinned: boolean) {
  const item = state.items.find(entry => entry.id === id)
  if (!item || id === 'shelf') return
  item.pinned = pinned
  persist()
}

export function moveRailItem(id: RailItemId, direction: RailMoveDirection) {
  const index = state.items.findIndex(item => item.id === id)
  if (index < 0) return
  const next = direction === 'up' ? index - 1 : index + 1
  if (next < 0 || next >= state.items.length) return
  const [item] = state.items.splice(index, 1)
  state.items.splice(next, 0, item)
  persist()
}

export function resetRailPrefs() {
  state.items.splice(0, state.items.length, ...defaultItems())
  persist()
}

export function visibleRailItems(cloudAvailable: boolean): { pinned: RailItemDefinition[]; overflow: RailItemDefinition[] } {
  const items = state.items.filter(item => cloudAvailable || item.id !== 'cloud')
  return {
    pinned: items.filter(item => item.pinned),
    overflow: items.filter(item => !item.pinned),
  }
}
