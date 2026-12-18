import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useInspirationSessionsStore } from '@/stores/inspirationSessions'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useConfigStore } from '@/stores/config'
import { loadProjectChapterRevisions } from './db/chapterRevisions'
import { loadReconstructionWorkspace } from './db/reconstruction'
import { createProjectBackup, parseProjectBackup, type ProjectBackup } from './projectBackup'
import { flushEditorDrafts } from './appLifecycle'
import { usesProjectKernel, readProjectLibrary } from './projectKernelClient'

/**
 * 把还没存盘的修改都存好。关窗、安装更新、备份恢复、历史版本和云同步之前都调这一个，保存顺序只在这里定：
 * 编辑器里的草稿 → 知识库 → 作品 → 灵感会话、拆书工作区（includeConfig 时连同设置）一起。
 * 灵感会话已经加载过时 initialize 直接返回；没加载过（备份恢复等可能早于加载）先加载，免得把空列表当成全部。
 */
export async function flushProjectState(options: { includeConfig?: boolean } = {}): Promise<void> {
  await flushEditorDrafts()
  const novels = useNovelStore()
  const inspiration = useInspirationSessionsStore()
  await inspiration.initialize()
  await useKnowledgeStore().flushPendingSaves()
  await novels.flushPendingSaves()
  await Promise.all([inspiration.flushPendingSaves(),
    useReconstructionWorkspaceStore().flushPendingSaves(novels.novels.map(novel => novel.id)),
    ...(options.includeConfig ? [useConfigStore().flushPendingSaves()] : [])])
}

/** Capture after flushing, including workspaces never opened in this session. */
export async function captureProjectSnapshot(): Promise<ProjectBackup> {
  if (usesProjectKernel()) return (await readProjectLibrary(true)).backup!
  const novels = useNovelStore()
  const [chapterRevisions, reconstructionWorkspaces] = await Promise.all([
    loadProjectChapterRevisions(),
    Promise.all(novels.novels.map(async novel => {
      const snapshot = await loadReconstructionWorkspace(novel.id)
      return { ...snapshot, novelId: novel.id, chapterReviews: snapshot.chapterReviews || [], aiRuns: snapshot.aiRuns || [] }
    })),
  ])
  return parseProjectBackup(JSON.stringify(createProjectBackup({
    novels: novels.novels, knowledgeBases: useKnowledgeStore().knowledgeBases,
    chapterRevisions, inspirationSessions: useInspirationSessionsStore().sessions, reconstructionWorkspaces,
  })))
}

/** Publish all aggregates together, only after successful durable replacement. */
export function adoptProjectSnapshot(project: ProjectBackup): void {
  useNovelStore().adoptImportedNovels(project.novels)
  useKnowledgeStore().adoptImportedKnowledgeBases(project.knowledgeBases)
  useInspirationSessionsStore().adopt(project.inspirationSessions)
  useReconstructionWorkspaceStore().adoptProjectWorkspaces(project.reconstructionWorkspaces)
}
