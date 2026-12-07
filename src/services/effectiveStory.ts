import type { Novel } from '@/types/novel'
import { projectCanonicalEntities } from './entityProvenance'
import { projectDataPanelReferences } from './dataPanelReference'
import { projectStoryTime, projectStoryTimeTimeline } from './storyTime'

interface ProjectionEntry {
  key: readonly unknown[]
  entities?: ReturnType<typeof projectCanonicalEntities>
  dataPanels?: ReturnType<typeof projectDataPanelReferences>
}

export interface ProjectionScope {
  byBoundary: Map<number | undefined, ProjectionEntry[]>
}

let activeProjectionScope: ProjectionScope | undefined

export function createProjectionScope(): ProjectionScope {
  return { byBoundary: new Map() }
}

export function getActiveProjectionScope(): ProjectionScope | undefined {
  return activeProjectionScope
}

export function withProjectionScope<T>(scope: ProjectionScope, run: () => T): T {
  const previous = activeProjectionScope
  activeProjectionScope = scope
  try { return run() }
  finally { activeProjectionScope = previous }
}

function scopedEntry(source: Novel, beforeChapterIndex?: number): ProjectionEntry | undefined {
  if (!activeProjectionScope) return undefined
  // The key covers characters, eventLog, storyArcs, dataPanels, chapters, storyClock and id.
  const key = [source.characters, source.eventLog, source.storyArcs, source.dataPanels, source.chapters, source.storyClock, source.id]
  const byBoundary = activeProjectionScope.byBoundary
  const entries = byBoundary.get(beforeChapterIndex) ?? []
  const cached = entries.find(entry => entry.key.every((value, index) => value === key[index]))
  if (cached) return cached
  const entry: ProjectionEntry = { key }
  entries.push(entry)
  byBoundary.set(beforeChapterIndex, entries)
  return entry
}

/** 实体投影（人物、事件、情节线）。在投影 scope 内按来源和章节边界只算一次；结果只读。 */
export function canonicalEntities(source: Novel, beforeChapterIndex?: number) {
  const entry = scopedEntry(source, beforeChapterIndex)
  if (!entry) return projectCanonicalEntities(source, beforeChapterIndex)
  return entry.entities ??= projectCanonicalEntities(source, beforeChapterIndex)
}

function getStoryProjection(source: Novel, beforeChapterIndex?: number) {
  const entry = scopedEntry(source, beforeChapterIndex)
  if (!entry) return { entities: projectCanonicalEntities(source, beforeChapterIndex), dataPanels: projectDataPanelReferences(source, beforeChapterIndex) }
  entry.entities ??= projectCanonicalEntities(source, beforeChapterIndex)
  entry.dataPanels ??= projectDataPanelReferences(source, beforeChapterIndex)
  return { entities: entry.entities, dataPanels: entry.dataPanels }
}

const projectionOrigins = new WeakMap<Novel, Novel>()
export function sourceNovel(novel: Novel): Novel {
  const origin = projectionOrigins.get(novel)
  return origin ? { ...novel, characters: origin.characters, eventLog: origin.eventLog, storyArcs: origin.storyArcs, dataPanels: origin.dataPanels } : novel
}

/** Read-only story view. Scoped callers share the projected collections and their entries. */
export function withCurrentStoryEntities(novel: Novel, beforeChapterIndex?: number): Novel {
  const source = sourceNovel(novel)
  const { entities, dataPanels } = getStoryProjection(source, beforeChapterIndex)
  const result = { ...novel, characters: entities.characters, eventLog: entities.events, storyArcs: entities.arcs,
    dataPanels: dataPanels.items }
  projectionOrigins.set(result, source)
  return result
}

export function formatEntitySourceWarnings(novel: Novel, beforeChapterIndex?: number): string {
  const { entities, dataPanels } = getStoryProjection(sourceNovel(novel), beforeChapterIndex)
  const issues = entities.issues, dataIssues = dataPanels.issues
  if (!issues.length && !dataIssues.length) return ''
  const labels = [...new Set([...issues.map(issue => issue.label + '：' + issue.reason), ...dataIssues])].slice(0, 12)
  return '【需要作者核对的设定来源】以下资料的相关字段已排除，不能推断旧值仍成立：\n' + labels.map(label => '- ' + label).join('\n')
}

/** Time is projected by chapter boundary just like entities and data panels. */
export function effectiveStoryTime(novel: Novel, chapterId: string) {
  const chapter = novel.chapters.find(item => item.id === chapterId)
  return chapter ? projectStoryTime(novel, chapter) : { known: false, reason: '章节不存在。' }
}

export function effectivePriorStoryTimes(novel: Novel, beforeChapterIndex: number) {
  return projectStoryTimeTimeline(novel, beforeChapterIndex)
}
