import { ref } from 'vue'
import type { ProjectDelta, ProjectHistoryMaintenanceResult, ProjectKernelRequest, ProjectKernelResponse, ProjectLibraryState, ProjectSnapshotEntry, ProjectIndexStatus } from '@/types/projectKernel'
import type { Novel, ChapterRevision } from '@/types/novel'
import { createProjectBackup, parseProjectBackup, type ProjectBackup, type ProjectWorkspaceSnapshot } from './projectBackup'
import type { ProjectHistoryRunsPage, ProjectHistoryCapacity, ProjectHistoryCleanupResult, ProjectHistoryRetentionState, ProjectHistoryRetentionPreview, ProjectHistoryRetentionResult } from '@/types/projectHistory'

let library: ProjectLibraryState | null = null
let initialized = false
let hadSnapshotBeforeInit: boolean | null = null
let initializing: Promise<void> | null = null
let pending: Promise<unknown> = Promise.resolve()
let commitsSinceMaintenance = 0
let afterCommit: (() => void) | undefined
export const projectIndexWarnings = ref<Array<{ projectId: string; message: string }>>([])
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))

export function usesProjectKernel(): boolean { return initialized }
export function hasProjectKernelBridge(): boolean { return typeof window !== 'undefined' && typeof window.electronAPI?.projectRequest === 'function' }
export function hadProjectSnapshotBeforeInit(): boolean | null { return initialized ? hadSnapshotBeforeInit : null }

export class ProjectKernelError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'ProjectKernelError' }
}

/** 主进程等不到作品库写锁：多半是另一个墨笔生花窗口正在保存，或上次异常退出留下的锁。 */
export const PROJECT_BUSY_TEXT = '作品库正被另一个墨笔生花占用，这次没有保存。请关闭其他墨笔生花窗口后再保存；如果没有其他窗口仍然出现，请重启电脑后再打开。'

async function invoke<T>(request: ProjectKernelRequest): Promise<T> {
  const bridge = window.electronAPI?.projectRequest
  if (!bridge) throw new ProjectKernelError('PROJECT_UNAVAILABLE', '无法保存到本机项目文件，已暂停保存。请重启软件；如果仍然失败，请先导出项目备份。')
  const result = await bridge(request) as ProjectKernelResponse<T>
  if (!result?.ok) {
    if (result?.error?.code === 'PROJECT_BUSY') throw new ProjectKernelError('PROJECT_BUSY', PROJECT_BUSY_TEXT)
    throw new ProjectKernelError(result?.error?.code || 'PROJECT_UNAVAILABLE', result?.error?.message || '项目存储返回无效响应。')
  }
  return result.value
}

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const task = pending.catch(() => undefined).then(operation)
  pending = task
  return task
}

export function onProjectKernelCommit(callback: () => void): void {
  afterCommit = callback
}

export function takeMaintenanceDue(threshold: number): boolean {
  if (commitsSinceMaintenance < threshold) return false
  commitsSinceMaintenance = 0
  return true
}

function recordProjectCommit(): void {
  commitsSinceMaintenance++
  afterCommit?.()
}

function assertReady(): void {
  if (!initialized || !library?.backup) throw new ProjectKernelError('PROJECT_UNAVAILABLE', '项目存储尚未加载完成。')
}

function recordIndexWarnings(warnings: ProjectLibraryState['indexWarnings']): void {
  if (!warnings?.length) return
  const warned = new Set(warnings.map(row => row.projectId))
  projectIndexWarnings.value = [...projectIndexWarnings.value.filter(row => !warned.has(row.projectId)), ...warnings]
}

function checkedLibrary(value: ProjectLibraryState, allowEmpty = false): ProjectLibraryState {
  if (!value || !value.sync || !Array.isArray(value.sync.conflicts)
    || (value.sync.state !== null && (typeof value.sync.state !== 'object' || Array.isArray(value.sync.state)))
    || (value.backup === null
      ? !allowEmpty || value.revision !== null
      : typeof value.revision !== 'string' || !value.revision)) {
    throw new ProjectKernelError('PROJECT_CORRUPT', '项目存储返回的数据不完整，已停止应用。')
  }
  if (value.backup !== null) parseProjectBackup(JSON.stringify(value.backup))
  recordIndexWarnings(value.indexWarnings)
  // Cache diagnostics must not become part of the authoritative library state
  // or its next CAS draft. Keep a warning until an explicit inspection/repair.
  return clone({ revision: value.revision, backup: value.backup, sync: value.sync })
}

/** Open the native V3 project library; a new library starts empty. */
export async function initializeProjectKernel(): Promise<void> {
  if (initialized || !hasProjectKernelBridge()) return
  if (!initializing) initializing = (async () => {
    let current = checkedLibrary(await invoke<ProjectLibraryState>({ method: 'read' }), true)
    hadSnapshotBeforeInit = current.backup !== null
    if (!current.backup) {
      const backup = createProjectBackup({ novels: [], knowledgeBases: [], chapterRevisions: [], inspirationSessions: [], reconstructionWorkspaces: [] })
      current = await invoke<ProjectLibraryState>({ method: 'commit', baseRevision: current.revision, backup, sync: { state: null, conflicts: [] } })
      recordProjectCommit()
    }
    library = checkedLibrary(current)
    initialized = true
  })().finally(() => { initializing = null })
  await initializing
}

export async function readProjectLibrary(refresh = false): Promise<ProjectLibraryState> {
  return serialize(async () => {
    assertReady()
    if (refresh) {
      const current = await invoke<ProjectLibraryState>({ method: 'read' })
      library = checkedLibrary(current)
    }
    return clone(library!)
  })
}

/** 同步状态和冲突记录不在作品数据（backup）里，readKernelSelection 取不到；只复制这一小块，不复制整个作品库。返回副本，改它不影响缓存。 */
export async function readKernelSync(): Promise<ProjectLibraryState['sync']> {
  return serialize(async () => {
    assertReady()
    return clone(library!.sync)
  })
}

const same = (before: unknown, after: unknown) => JSON.stringify(before) === JSON.stringify(after)
type CommitReceipt = Pick<ProjectLibraryState, 'indexWarnings'> & { revision: string }

function sameProjectOrder(before: ProjectBackup, after: ProjectBackup): boolean {
  const ids = after.novels.map(novel => novel.id)
  const nextIds = new Set(ids)
  const previousIds = new Set(before.novels.map(novel => novel.id))
  const added = ids.filter(id => !previousIds.has(id))
  const mergedOrder = (previous: string[]) => [...previous.filter(id => nextIds.has(id)), ...added]
  return same(mergedOrder(before.novels.map(novel => novel.id)), ids)
    && same(mergedOrder(before.reconstructionWorkspaces.map(row => row.novelId)), after.reconstructionWorkspaces.map(row => row.novelId))
}

function groupRevisions(revisions: ChapterRevision[]): Map<string, ChapterRevision[]> {
  const groups = new Map<string, ChapterRevision[]>()
  for (const revision of revisions) {
    const group = groups.get(revision.novelId)
    if (group) group.push(revision)
    else groups.set(revision.novelId, [revision])
  }
  return groups
}

function projectDelta(before: ProjectBackup, after: ProjectBackup): ProjectDelta | null {
  const previousNovels = new Map(before.novels.map(novel => [novel.id, novel]))
  const previousWorkspaces = new Map(before.reconstructionWorkspaces.map(row => [row.novelId, row]))
  const workspaces = new Map(after.reconstructionWorkspaces.map(row => [row.novelId, row]))
  const previousRevisions = groupRevisions(before.chapterRevisions)
  const revisions = groupRevisions(after.chapterRevisions)
  const projects: ProjectDelta['projects'] = []
  for (const novel of after.novels) {
    const workspace = workspaces.get(novel.id)!
    const rows = revisions.get(novel.id) || []
    if (!same(previousNovels.get(novel.id), novel) || !same(previousWorkspaces.get(novel.id), workspace)
      || !same(previousRevisions.get(novel.id) || [], rows)) {
      projects.push({ id: novel.id, novel, workspace, revisions: rows })
    }
  }
  const nextIds = new Set(after.novels.map(novel => novel.id))
  const deletedProjectIds = before.novels.filter(novel => !nextIds.has(novel.id)).map(novel => novel.id)
  const knowledgeChanged = !same(before.knowledgeBases, after.knowledgeBases)
  const inspirationChanged = !same(before.inspirationSessions, after.inspirationSessions)
  const revisionOrder = after.chapterRevisions.map(row => row.id)
  if (!projects.length && !deletedProjectIds.length && !knowledgeChanged && !inspirationChanged
    && same(before.chapterRevisions.map(row => row.id), revisionOrder)) return null
  return { projects, deletedProjectIds, revisionOrder,
    ...(knowledgeChanged ? { knowledgeBases: after.knowledgeBases } : {}),
    ...(inspirationChanged ? { inspirationSessions: after.inspirationSessions } : {}),
  }
}

async function commitProjectDelta(current: ProjectLibraryState, backup: ProjectBackup, delta: ProjectDelta): Promise<void> {
  const exportedAt = new Date().toISOString()
  const receipt = await invoke<CommitReceipt>({ method: 'commitDelta', baseRevision: current.revision!, exportedAt, ...delta })
  if (typeof receipt?.revision !== 'string' || !receipt.revision) throw new ProjectKernelError('PROJECT_CORRUPT', '项目保存回执无效。')
  library = { revision: receipt.revision, backup: { ...backup, exportedAt }, sync: current.sync }
  recordIndexWarnings(receipt.indexWarnings)
  recordProjectCommit()
}

/** Serialized compare-and-swap; a rejected write never changes this cache. */
export async function mutateProjectLibrary(change: (draft: ProjectLibraryState & { backup: ProjectBackup }) => void): Promise<void> {
  return serialize(async () => {
    assertReady()
    const current = library!
    const draft = clone(current) as ProjectLibraryState & { backup: ProjectBackup }
    change(draft)
    if (!same(draft.sync, current.sync) || !sameProjectOrder(current.backup!, draft.backup)) {
      draft.backup.exportedAt = new Date().toISOString()
      parseProjectBackup(JSON.stringify(draft.backup))
      const committed = await invoke<ProjectLibraryState>({ method: 'commit', baseRevision: current.revision, backup: draft.backup, sync: draft.sync })
      library = checkedLibrary(committed)
      recordProjectCommit()
      return
    }
    const delta = projectDelta(current.backup!, draft.backup)
    if (delta) await commitProjectDelta(current, draft.backup, delta)
  })
}

export async function mutateProjectWorkspace(novelId: string, change: (workspace: ProjectWorkspaceSnapshot) => void): Promise<void> {
  return serialize(async () => {
    assertReady()
    const current = library!
    const backup = current.backup!
    const index = backup.reconstructionWorkspaces.findIndex(row => row.novelId === novelId)
    if (index < 0) throw new Error('作品尚未保存，不能保存其创作工作区。')
    const draft = clone(backup.reconstructionWorkspaces[index])
    change(draft)
    const workspace = clone(draft)
    const exportedAt = new Date().toISOString()
    const receipt = await invoke<CommitReceipt>({
      method: 'commitWorkspace', baseRevision: current.revision!, workspace, exportedAt,
    })
    if (typeof receipt?.revision !== 'string' || !receipt.revision) throw new ProjectKernelError('PROJECT_CORRUPT', '草稿保存回执无效。')
    const workspaces = backup.reconstructionWorkspaces.slice()
    workspaces[index] = workspace
    library = { ...current, revision: receipt.revision, backup: { ...backup, exportedAt, reconstructionWorkspaces: workspaces } }
    recordIndexWarnings(receipt.indexWarnings)
    recordProjectCommit()
  })
}

type ProjectNovelDraft = { novel: Novel | null; workspace: ProjectWorkspaceSnapshot | null; revisions: ChapterRevision[] }

function projectNovel(backup: ProjectBackup, novelId: string): ProjectNovelDraft {
  return {
    novel: backup.novels.find(row => row.id === novelId) || null,
    workspace: backup.reconstructionWorkspaces.find(row => row.novelId === novelId) || null,
    revisions: backup.chapterRevisions.filter(row => row.novelId === novelId),
  }
}

export async function readKernelSelection<T>(select: (backup: ProjectBackup) => T): Promise<T> {
  return serialize(async () => {
    assertReady()
    return clone(select(library!.backup!))
  })
}

export async function readKernelNovel(novelId: string): Promise<ProjectNovelDraft> {
  return readKernelSelection(backup => projectNovel(backup, novelId))
}

function replaceProjectRow<T>(rows: T[], previous: T | null, next: T | null): T[] {
  if (previous === null) return next === null ? rows : [...rows, next]
  return rows.flatMap(row => row === previous ? (next === null ? [] : [next]) : [row])
}

export async function mutateProjectNovel(novelId: string, change: (draft: ProjectNovelDraft) => void): Promise<void> {
  return writeProjectNovel(novelId, previous => {
    const draft = clone(previous)
    change(draft)
    return same(previous, draft) ? null : draft
  })
}

/** 正文保存替换整份新稿，不需要先复制一份马上要丢弃的旧稿、工作区和全部修订。 */
export async function replaceProjectNovel(novel: Novel, initialWorkspace: ProjectWorkspaceSnapshot): Promise<void> {
  // 排队前固定调用时的版本。同一份 JSON 也用于判重，不再把新稿序列化第二次。
  const text = JSON.stringify(novel)
  const captured = JSON.parse(text) as Novel
  const initial = clone(initialWorkspace)
  return writeProjectNovel(captured.id, previous => {
    const chapters = new Set([...captured.chapters, ...(captured.archivedChapters || [])].map(chapter => chapter.id))
    const revisions = previous.revisions.filter(revision => chapters.has(revision.chapterId))
    if (previous.novel && revisions.length === previous.revisions.length && JSON.stringify(previous.novel) === text) return null
    return { novel: captured, workspace: previous.novel ? previous.workspace : initial, revisions }
  })
}

// Keep this private: prepare may reuse unchanged rows but must never mutate or expose cached data.
function writeProjectNovel(novelId: string, prepare: (previous: ProjectNovelDraft) => ProjectNovelDraft | null): Promise<void> {
  return serialize(async () => {
    assertReady()
    const current = library!
    const backup = current.backup!
    const previous = projectNovel(backup, novelId)
    const draft = prepare(previous)
    if (!draft) return

    const revisions = draft.novel ? draft.revisions : []
    const byId = new Map(revisions.map(row => [row.id, row]))
    const previousIds = new Set(previous.revisions.map(row => row.id))
    const chapterRevisions = backup.chapterRevisions.flatMap(row => {
      if (row.novelId !== novelId) return [row]
      const next = byId.get(row.id)
      return next ? [next] : []
    }).concat(revisions.filter(row => !previousIds.has(row.id)))
    const workspace = draft.novel ? draft.workspace : null
    const nextBackup = { ...backup,
      novels: replaceProjectRow(backup.novels, previous.novel, draft.novel),
      reconstructionWorkspaces: replaceProjectRow(backup.reconstructionWorkspaces, previous.workspace, workspace),
      chapterRevisions,
    }
    await commitProjectDelta(current, nextBackup, {
      projects: draft.novel ? [{ id: novelId, novel: draft.novel, workspace: workspace!, revisions }] : [],
      deletedProjectIds: draft.novel ? [] : [novelId],
      revisionOrder: chapterRevisions.map(row => row.id),
    })
  })
}

export async function listProjectSnapshots(): Promise<ProjectSnapshotEntry[]> { return invoke({ method: 'history' }) }
export async function readKernelHistoryRuns(projectId: string, baseRevision: string | null, cursor: number): Promise<ProjectHistoryRunsPage> {
  return invoke({ method: 'historyRuns', projectId, baseRevision, cursor })
}
export async function readKernelHistoryRetention(): Promise<ProjectHistoryRetentionState> { return invoke({ method: 'historyRetention' }) }
export async function previewKernelHistoryRetention(policy: ProjectHistoryRetentionPreview['policy'], pinnedRevisions: string[]): Promise<ProjectHistoryRetentionPreview> {
  return invoke({ method: 'previewHistoryRetention', policy: clone(policy), pinnedRevisions: [...pinnedRevisions] })
}
export async function confirmKernelHistoryRetention(token: string, baseRevision: string | null): Promise<ProjectHistoryRetentionResult> {
  return serialize(async () => {
    assertReady()
    const result = await invoke<ProjectHistoryRetentionResult>({ method: 'confirmHistoryRetention', token, baseRevision })
    const current = checkedLibrary(await invoke<ProjectLibraryState>({ method: 'read' }))
    library = current
    return result
  })
}
/** prune=false 时只把旧的提交标记打包（不删任何版本），作者关闭自动清理时也照常执行。 */
export async function maintainKernelHistory(prune: boolean): Promise<ProjectHistoryMaintenanceResult> {
  return serialize(async () => {
    assertReady()
    const result = await invoke<ProjectHistoryMaintenanceResult>({ method: 'maintainHistory', baseRevision: library!.revision, prune })
    library = { ...library!, revision: result.revision }
    return result
  })
}
export async function previewKernelHistoryCapacity(): Promise<ProjectHistoryCapacity> { return invoke({ method: 'historyCapacity' }) }
export async function cleanupKernelHistory(token: string, baseRevision: string | null): Promise<ProjectHistoryCleanupResult> {
  return invoke({ method: 'cleanupHistory', token, baseRevision })
}
export async function readHistoricalProject(revision: string): Promise<ProjectBackup> {
  return parseProjectBackup(JSON.stringify(await invoke({ method: 'readSnapshot', revision })))
}
export async function createKernelHistoryPoint(novelId: string): Promise<void> {
  return serialize(async () => {
    assertReady()
    library = checkedLibrary(await invoke({ method: 'checkpoint', baseRevision: library!.revision, novelId }))
  })
}
export async function restoreKernelNovel(baseRevision: string, revision: string, novelId: string, scope: import('@/types/projectHistory').ProjectHistoryScope): Promise<ProjectBackup> {
  return serialize(async () => {
    assertReady()
    const committed = checkedLibrary(await invoke<ProjectLibraryState>({ method: 'restoreNovel', baseRevision, revision, novelId, scope }))
    library = committed
    return clone(committed.backup!)
  })
}
export async function restoreProjectSnapshot(revision: string): Promise<ProjectBackup> {
  return serialize(async () => {
    assertReady()
    const restored = await invoke<ProjectLibraryState>({ method: 'restore', baseRevision: library!.revision, revision })
    library = checkedLibrary(restored)
    return clone(restored.backup!)
  })
}

export async function getProjectLocation(projectId: string): Promise<string> { return invoke({ method: 'location', projectId }) }
export async function inspectProjectIndex(projectId: string): Promise<ProjectIndexStatus> {
  const status = await invoke<ProjectIndexStatus>({ method: 'indexStatus', projectId })
  if (status.state === 'ready') projectIndexWarnings.value = projectIndexWarnings.value.filter(row => row.projectId !== projectId)
  return status
}
export async function rebuildProjectIndex(projectId: string): Promise<ProjectIndexStatus> {
  const status = await invoke<ProjectIndexStatus>({ method: 'rebuildIndex', projectId })
  projectIndexWarnings.value = projectIndexWarnings.value.filter(row => row.projectId !== projectId)
  return status
}
