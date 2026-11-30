import { emptyStyleLearning, isStyleScene, type StyleLearningState } from '@/types/styleLearning'

const KEY = 'mojian-style-learning-v1'
let readOnly = false

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const isStrings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string')
const isCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const optionalScene = (value: unknown) => value === undefined || isStyleScene(value)
const hasStrings = (value: Record<string, unknown>, ...keys: string[]) => keys.every(key => typeof value[key] === 'string')

function isStyleLearningState(value: unknown): value is StyleLearningState {
  return isRecord(value) && value.version === 1
    && isCount(value.effectiveChars) && isCount(value.totalEditCount)
    && (value.profileUpdatedAt === undefined || typeof value.profileUpdatedAt === 'string')
    && (value.extractMode === 'reminder' || value.extractMode === 'manual')
    && isStrings(value.seenSourceIds)
    && Array.isArray(value.samples) && value.samples.every(sample => isRecord(sample)
      && hasStrings(sample, 'id', 'novelId', 'text', 'sourceId', 'createdAt')
      && ['authored', 'imported', 'acceptedEdit', 'rejected', 'rerolled'].some(kind => kind === sample.kind)
      && (sample.chapterId === undefined || typeof sample.chapterId === 'string')
      && (sample.aiText === undefined || typeof sample.aiText === 'string') && optionalScene(sample.scene))
    && Array.isArray(value.profile) && value.profile.every(entry => isRecord(entry)
      && hasStrings(entry, 'id', 'instruction', 'updatedAt') && optionalScene(entry.scene)
      && (entry.status === 'pending' || entry.status === 'confirmed')
      && typeof entry.editedByAuthor === 'boolean' && isStrings(entry.evidenceIds))
    && Array.isArray(value.replacements) && value.replacements.every(entry => isRecord(entry)
      && hasStrings(entry, 'id', 'from', 'to', 'updatedAt')
      && ['collecting', 'pending', 'confirmed', 'disabled'].some(status => status === entry.status)
      && isCount(entry.count) && isStrings(entry.sentences) && isStrings(entry.evidenceIds))
}

export function loadStyleLearning(): StyleLearningState {
  const raw = localStorage.getItem(KEY)
  if (raw === null) return emptyStyleLearning()
  try {
    const value: unknown = JSON.parse(raw)
    if (isStyleLearningState(value)) return value
  } catch { /* Keep the unreadable data available for recovery. */ }
  readOnly = true
  return emptyStyleLearning()
}

export function saveStyleLearning(state: StyleLearningState): boolean {
  if (readOnly) return false
  const json = JSON.stringify(state)
  try {
    localStorage.setItem(KEY, json)
    return true
  } catch {
    return false
  }
}
