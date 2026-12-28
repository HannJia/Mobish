import type { DataPanelAutomationRule, DataPanelChange, DataPanelField, DataPanelItem, DataPanelItemDraft, DataPanelRuleStep, DataPanelVersion, EquipmentState, Novel } from '@/types/novel'
import { calculateDataPanelFields, findDataPanelField, ruleDelta } from './dataPanel'
import { equipmentSnapshot } from './dataPanelEquipment'
import { captureDataPanelReferenceItem, dataPanelAcceptedSource, lastDataPanelWrite, recordDataPanelReference } from './dataPanelReference'
import { automationFieldInputsCurrent, dataPanelProposalSourceIsCurrent, dataPanelProposalTarget, dataPanelTimeCursorIsCurrent,
  dataProposalReferenceVersion, initializeDataPanelTimeBaselines, isEmptyDataPanelRole, usesStoryTime } from './dataPanelProposalSource'
import { captureStoryTimePoint, mergeStoryTimePointSources, type StoryTimePointSource } from './storyTime'

type ResolvedOwner = { id?: string; createName?: string }
type ResolvedChange = DataPanelChange & { updatedAt?: string }

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function dataPanelSnapshot(item: DataPanelItem): string {
  return JSON.stringify({
    category: item.category,
    name: item.name,
    fields: item.fields,
    relatedKeywords: item.relatedKeywords,
    characterId: item.characterId,
    ownerItemId: item.ownerItemId,
    equipmentState: item.equipmentState,
    lastMentionChapterIndex: item.lastMentionChapterIndex,
  })
}

function appendSnapshot(item: DataPanelItem, snapshot: string, label: string, now: string, nextId: () => string): void {
  const previous = item.versions || []
  if (previous[previous.length - 1]?.snapshot === snapshot) return
  const version: DataPanelVersion = { id: nextId(), label, savedAt: now, snapshot }
  item.versions = [...previous, version].slice(-20)
}

function resolveOwner(items: DataPanelItem[], name: string): ResolvedOwner | null {
  const trimmed = name.trim()
  if (!trimmed) return {}
  const candidates = items.filter(item => item.category === '角色' && item.name === trimmed)
  if (candidates.length > 1) return null
  if (candidates.length === 1) return { id: candidates[0].id }
  return { createName: trimmed }
}

function createOwner(name: string, now: string, nextId: () => string): DataPanelItem {
  const owner: DataPanelItem = {
    id: nextId(), category: '角色', name, fields: [], relatedKeywords: [name],
    createdAt: now, updatedAt: now,
  }
  calculateDataPanelFields(owner)
  return owner
}

function proposalTime(novel: Novel, change: DataPanelChange): StoryTimePointSource | undefined {
  const source = change.sourceBinding
  const chapter = source && source.kind !== 'author' ? novel.chapters.find(row => row.id === source.chapterId && row.chapterIndex === change.chapterIndex)
    : novel.chapters.find(row => row.chapterIndex === change.chapterIndex)
  return chapter ? captureStoryTimePoint(novel, chapter.id) : undefined
}

function freshRuleProgress(item: DataPanelItem): void {
  for (const field of item.fields) for (const rule of field.automationRules || []) {
    delete rule.lastSourceValue; delete rule.storyTimeCursor; delete rule.storyTimeCursorPending; delete rule.lastEvaluatedChapterIndex
    delete rule.pendingChapterIndex; delete rule.appliedCount
  }
}

export function settleAutomationSteps(novel: Novel, rules: DataPanelAutomationRule[], chapterIndex: number,
  steps: DataPanelRuleStep[], end?: StoryTimePointSource): void {
  const updates = steps.map(entry => {
    const rule = rules.find(rule => rule.id === entry.ruleId)!
    const nextValue = rule.trigger === 'elapsed_days' && rule.lastSourceValue !== undefined
      ? rule.lastSourceValue + entry.steps * Math.max(1, rule.interval) : undefined
    const appliedCount = (rule.appliedCount || 0) + entry.steps
    if (nextValue !== undefined && !Number.isFinite(nextValue) || !Number.isSafeInteger(appliedCount)) throw new Error('规则结算数值超出有效范围。')
    return { rule, nextValue, appliedCount }
  })
  for (const { rule, nextValue, appliedCount } of updates) {
    rule.lastEvaluatedChapterIndex = chapterIndex
    rule.appliedCount = appliedCount
    if (nextValue !== undefined) rule.lastSourceValue = nextValue
    if (usesStoryTime(rule)) {
      rule.storyTimeCursor = { value: nextValue!, sources: mergeStoryTimePointSources(novel, rule.storyTimeCursor!.sources, end!) }
    }
    delete rule.pendingChapterIndex
  }
}

// 只结算提案绑定的步数。
function settleBoundAutomation(novel: Novel, item: DataPanelItem, change: DataPanelChange): void {
  const source = change.sourceBinding
  if (source?.kind !== 'automation') return
  const field = findDataPanelField(item, change.fieldId, change.fieldName)!
  settleAutomationSteps(novel, field.automationRules!, change.chapterIndex, source.ruleSteps, source.time?.end)
}

function settleChapterAutomation(novel: Novel, item: DataPanelItem, field: DataPanelField, change: DataPanelChange, now: string) {
  const source = change.sourceBinding
  if (source?.kind !== 'chapter' || field.formula || field.autoCalculate) return
  const rules = field.automationRules?.filter(rule => rule.enabled)
  if (!rules?.length) return
  const { chapterIndex } = change
  // 要在改值前结算已绑定的步数，否则旧值变化会让仍有效的推算失效。
  for (const other of novel.dataPanelChanges) {
    if (other.status === 'pending' && other.sourceBinding?.kind === 'automation' && other.itemId === item.id
      && other.fieldId === field.id && other.chapterIndex <= chapterIndex) rejectDataPanelProposal(novel, other.id, now)
  }
  for (const rule of rules) {
    if (rule.pendingChapterIndex !== undefined && rule.pendingChapterIndex <= chapterIndex) delete rule.pendingChapterIndex
  }
  if (!automationFieldInputsCurrent(novel, chapterIndex, item.id, field.id)) return

  // 预留可能只到前一章，按原规则补算到本章，保留不足一个间隔的天数。
  const chapter = novel.chapters.find(row => row.id === source.chapterId)!
  const end = captureStoryTimePoint(novel, chapter.id)
  initializeDataPanelTimeBaselines(novel, [{ ...item, fields: [{ ...field, automationRules: rules }] }],
    captureStoryTimePoint(novel, chapter.id, 'start'), false, end)
  const steps = rules.flatMap(rule => {
    if (usesStoryTime(rule) && !dataPanelTimeCursorIsCurrent(novel, rule, chapterIndex)) return []
    const result = ruleDelta(rule, item, chapterIndex, chapter.content, end?.day)
    return result ? [{ ruleId: rule.id, steps: result.steps }] : []
  })
  settleAutomationSteps(novel, rules, chapterIndex, steps, end)
}

function markResolved(change: DataPanelChange, status: 'accepted' | 'rejected', now: string): void {
  const resolved = change as ResolvedChange
  resolved.status = status
  resolved.updatedAt = now
}

export type DataPanelProposalBlock =
  | { kind: 'earlier'; change: DataPanelChange }
  | { kind: 'later'; chapterIndex: number }
  | { kind: 'value'; current: string }
  | { kind: 'exists' }
  | { kind: 'source' }

type CheckedProposal =
  | { block: DataPanelProposalBlock }
  | { kind: 'create'; draft: DataPanelItemDraft; existing?: DataPanelItem; owner: ResolvedOwner }
  | { kind: 'equipment'; item: DataPanelItem; state: EquipmentState; owner: ResolvedOwner }
  | { kind: 'field'; item: DataPanelItem; field: DataPanelField }
  | { kind: 'update'; item: DataPanelItem; field: DataPanelField; value: string }

function checkProposal(novel: Novel, change: DataPanelChange, newValue?: string): CheckedProposal {
  const invalid = { block: { kind: 'source' } } as const
  if (change.status !== 'pending') return invalid
  const items = novel.dataPanels, mutation = change.mutation
  if (mutation?.kind === 'create') {
    const draft = mutation.item
    const matches = items.filter(item => item.name === draft.name && item.category === draft.category)
    const existing = matches[0]
    if (matches.length > 1 || existing && !isEmptyDataPanelRole(existing)) return { block: { kind: 'exists' } }
    if (change.oldValue !== '未记录' || !dataPanelProposalSourceIsCurrent(novel, change)) return invalid
    const owner = resolveOwner(items, existing ? '' : draft.ownerItemName || '')
    return owner ? { kind: 'create', draft, existing, owner } : invalid
  }

  const item = items.find(candidate => candidate.id === change.itemId)
  if (!item) return invalid
  const field = findDataPanelField(item, change.fieldId, change.fieldName)
  const latest = lastDataPanelWrite(item, change, field?.id ?? change.fieldId)
  if (latest > change.chapterIndex) return { block: { kind: 'later', chapterIndex: latest } }
  if (mutation?.kind === 'field' && item.fields.some(field => field.name === mutation.field.name)) return { block: { kind: 'exists' } }
  if (!dataPanelProposalSourceIsCurrent(novel, change)) return invalid
  if (mutation?.kind === 'equipment') {
    if (!['装备', '道具'].includes(item.category)) return invalid
    const current = equipmentSnapshot(item, items)
    if (current !== change.oldValue) return { block: { kind: 'value', current } }
    const owner = resolveOwner(items, mutation.ownerItemName)
    return owner ? { kind: 'equipment', item, state: mutation.state, owner } : invalid
  }
  if (mutation?.kind === 'field') {
    if (change.oldValue !== '未记录') return invalid
    return { kind: 'field', item, field: mutation.field }
  }
  const value = newValue?.trim() || change.newValue
  if (!field || !value.trim()) return invalid
  if (String(field.value) !== String(change.oldValue)) return { block: { kind: 'value', current: field.value } }
  return { kind: 'update', item, field, value }
}

export function dataPanelProposalBlock(novel: Novel, change: DataPanelChange): DataPanelProposalBlock | null {
  const checked = checkProposal(novel, change)
  if (!('block' in checked)) return null
  if (checked.block.kind !== 'value') return checked.block

  // 从缺少的旧值往回找，每条最多走一次，避免来回变化时绕圈。
  const target = dataPanelProposalTarget(change)
  const chain = [change], seen = new Set([change.id])
  for (const next of chain) {
    for (const other of novel.dataPanelChanges) {
      if (other.status !== 'pending' || other.chapterIndex > next.chapterIndex || other.newValue !== next.oldValue
        || seen.has(other.id) || dataPanelProposalTarget(other) !== target) continue
      seen.add(other.id)
      const prior = checkProposal(novel, other)
      if (!('block' in prior)) return { kind: 'earlier', change: other }
      if (prior.block.kind === 'value') chain.push(other)
    }
  }
  return checked.block
}

function relatedProposals(novel: Novel, change: DataPanelChange) {
  const target = dataPanelProposalTarget(change)
  return novel.dataPanelChanges.filter(other => {
    if (other.status !== 'pending' || other.itemId !== change.itemId || other.sourceBinding?.kind === 'automation') return false
    if (dataPanelProposalTarget(other) === target) {
      // 后章写的是绝对值，同章的连续变化仍须逐条衔接。
      if (other.sourceBinding?.kind !== 'chapter' || other.chapterIndex <= change.chapterIndex
        || other.oldValue !== change.oldValue) return false
    } else if (!change.mutation) return false
    return dataPanelProposalSourceIsCurrent(novel, other)
  })
}

export function applyDataPanelProposal(
  novel: Novel,
  changeId: string,
  newValue: string | undefined,
  now: string,
  nextId: () => string,
): boolean {
  const items = novel.dataPanels
  const changes = novel.dataPanelChanges
  if (!items || !changes) return false
  const change = changes.find(item => item.id === changeId)
  if (!change) return false
  const checked = checkProposal(novel, change, newValue)
  if ('block' in checked) return false
  if (checked.kind === 'create') {
    const { draft, existing, owner } = checked

    // Allocate and prepare all new objects before publishing any reference into the draft.
    const additions: DataPanelItem[] = []
    let ownerId = owner.id
    if (owner.createName) {
      const ownerItem = createOwner(owner.createName, now, nextId)
      ownerId = ownerItem.id
      additions.push(ownerItem)
    }
    const created: DataPanelItem = {
      ...(existing ?? { id: nextId(), category: draft.category, name: draft.name, createdAt: now,
        ownerItemId: ownerId, equipmentState: draft.equipmentState }),
      fields: clone(draft.fields),
      relatedKeywords: draft.category === '角色'
        ? [...new Set([...(existing?.relatedKeywords ?? [draft.name]), ...draft.relatedKeywords])] : [...draft.relatedKeywords],
      lastMentionChapterIndex: Math.max(existing?.lastMentionChapterIndex ?? -1, change.chapterIndex), updatedAt: now,
    }
    calculateDataPanelFields(created)
    freshRuleProgress(created)
    initializeDataPanelTimeBaselines(novel, [created], proposalTime(novel, change))
    if (existing) {
      appendSnapshot(created, dataPanelSnapshot(existing), '补充角色前', now, nextId)
      // 持有物的原句失效后，角色自己的原句仍能证明其存在。
      recordDataPanelReference(created, existing, dataPanelAcceptedSource(change), now, nextId(), undefined,
        ['$exists', 'name', 'category', 'relatedKeywords', 'equipmentState'])
      Object.assign(existing, created)
    } else {
      additions.push(created)
      for (const addition of additions) recordDataPanelReference(addition, undefined, dataPanelAcceptedSource(change), now, nextId())
      items.push(...additions)
    }
    change.itemId = created.id
    markResolved(change, 'accepted', now)
    novel.updatedAt = now
    return true
  }

  const { item } = checked
  const beforeReference = captureDataPanelReferenceItem(item)
  const related = relatedProposals(novel, change)
  const snapshot = dataPanelSnapshot(item)
  if (checked.kind === 'equipment') {
    const { owner } = checked
    const ownerItem = owner.createName
      ? createOwner(owner.createName, now, nextId)
      : undefined
    appendSnapshot(item, snapshot, '装备状态变更前', now, nextId)
    if (ownerItem) {
      recordDataPanelReference(ownerItem, undefined, dataPanelAcceptedSource(change), now, nextId())
      items.push(ownerItem)
    }
    item.ownerItemId = ownerItem?.id || owner.id
    item.equipmentState = checked.state
  } else if (checked.kind === 'field') {
    const field = clone(checked.field)
    const newFieldItem = { ...item, fields: [field] }
    freshRuleProgress(newFieldItem)
    initializeDataPanelTimeBaselines(novel, [newFieldItem], proposalTime(novel, change))
    appendSnapshot(item, snapshot, '新增字段前', now, nextId)
    item.fields.push(field)
    calculateDataPanelFields(item)
  } else {
    const { field, value } = checked
    appendSnapshot(item, snapshot, '字段值变更前', now, nextId)
    settleBoundAutomation(novel, item, change)
    settleChapterAutomation(novel, item, field, change, now)
    field.value = value
    change.newValue = value
    calculateDataPanelFields(item)
    if (change.sourceBinding?.kind !== 'automation') {
      const point = proposalTime(novel, change)
      // 作者明确确认了独立的数值，可以顺带恢复失效的计时进度。
      initializeDataPanelTimeBaselines(novel, [{ ...item, fields: [field] }], point, true, point)
    }
  }
  item.lastMentionChapterIndex = Math.max(item.lastMentionChapterIndex ?? -1, change.chapterIndex)
  item.updatedAt = now
  recordDataPanelReference(item, beforeReference, dataPanelAcceptedSource(change), now, nextId(),
    checked.kind === 'update' ? checked.field.id : undefined,
    checked.kind === 'equipment' ? ['ownerItemId', 'equipmentState'] : [])
  for (const other of related) {
    if (dataPanelProposalTarget(other) === dataPanelProposalTarget(change)) {
      other.oldValue = checked.kind === 'equipment' ? equipmentSnapshot(item, items) : checked.field.value
      if (checked.kind === 'field' && other.mutation?.kind === 'field') {
        other.fieldId = checked.field.id
        other.newValue = other.mutation.field.value
        delete other.mutation
      }
    }
    other.sourceBinding!.referenceVersion = dataProposalReferenceVersion(novel, other, 'chapter')
  }
  markResolved(change, 'accepted', now)
  novel.updatedAt = now
  return true
}

/** Reject one pending proposal and settle only its pending automation bookkeeping. */
export function rejectDataPanelProposal(novel: Novel, changeId: string, now: string, settleAutomation = true): boolean {
  const changes = novel.dataPanelChanges
  if (!changes) return false
  const change = changes.find(item => item.id === changeId)
  if (!change || change.status !== 'pending') return false
  const item = novel.dataPanels?.find(candidate => candidate.id === change.itemId)
  if (settleAutomation && change.sourceBinding?.kind === 'automation' && item && !change.mutation
    && dataPanelProposalSourceIsCurrent(novel, change)) settleBoundAutomation(novel, item, change)
  markResolved(change, 'rejected', now)
  novel.updatedAt = now
  return true
}
