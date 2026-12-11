import type { Router } from 'vue-router'
import type { Chapter } from '@/types/novel'
import type { AgentToolCall } from '@/types/agent'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { runAgentTool, type AgentToolDeps } from '@/services/agentTools'
import { addQuickNote } from '@/services/quickNotes'
import { newChapterDefaults } from '@/services/chapterCreationDefaults'
import { buildAnalysisSourceVersionId, buildChapterAnalysisCandidates } from '@/services/reconstructionCandidates'
import { captureChapterAnalysisBaseline } from '@/services/chapterAnalysisTransactions'

/** 把 Agent 的工具调用接到现有的作品数据和保存流程上。 */
export function createAgentToolDeps(router: Pick<Router, 'currentRoute'>): AgentToolDeps {
  const novels = useNovelStore()
  const workspace = useReconstructionWorkspaceStore()
  return {
    novels: () => novels.novels,
    creationDraft: novelId => workspace.getCreationDraft(novelId),
    openChapterId: () => {
      const route = router.currentRoute.value
      return route.path.startsWith('/write/') && typeof route.params.chapterId === 'string' ? route.params.chapterId : undefined
    },
    async writeChapter({ novelId, chapterId, title, content }) {
      const novel = novels.getNovel(novelId)
      if (!novel) throw new Error('作品已不存在。')
      let chapter: Chapter | null | undefined = chapterId ? novel.chapters.find(item => item.id === chapterId) : undefined
      if (chapterId) {
        // 读到写之间作者可能刚好写了几个字：再核对一次，已有正文就不写。
        if (!chapter || chapter.content.trim()) throw new Error('这一章刚刚有了正文，没有写入。')
        const keepTitle = chapter.title.trim()
        if (!novels.updateChapter(novelId, chapter.id, { content, status: 'writing', ...(title && !keepTitle ? { title } : {}) })) {
          throw new Error('这一章已锁定或不存在，没有写入。')
        }
      } else {
        const ordered = [...novel.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)
        const last = ordered[ordered.length - 1]
        chapter = novels.addChapter(novelId, { volumeIndex: last?.volumeIndex ?? -1,
          ...newChapterDefaults(novel, workspace.getCreationDraft(novelId)), ...(title ? { title } : {}) })
        if (!chapter || !novels.updateChapter(novelId, chapter.id, { content, status: 'writing' })) throw new Error('新章节没有建成。')
      }
      await novels.saveNovelNow(novelId)
      return novels.getNovel(novelId)!.chapters.find(item => item.id === chapter!.id)!
    },
    async addQuickNote(text) {
      const knowledge = useKnowledgeStore()
      addQuickNote(knowledge, text)
      await knowledge.flushPendingSaves()
    },
    async proposeCandidates({ novelId, chapterId, characters, events }) {
      const source = await workspace.prepareChapterAnalysis(novelId)
      const chapter = source.novel.chapters.find(item => item.id === chapterId)
      if (!chapter || !chapter.content.trim()) throw new Error('这一章没有正文，候选没有提交。')
      const sourceVersionId = buildAnalysisSourceVersionId(chapter.content)
      const candidates = buildChapterAnalysisCandidates(source.novel, chapter, sourceVersionId, {
        events: events.map(event => ({ title: event.title, description: event.description, characters: event.characters || [],
          type: event.type, evidence: event.evidence, ...(event.type === '伏笔' ? { status: 'planted' } : {}) })),
        characters: characters.map(character => ({ name: character.name, gender: character.gender, identity: character.identity,
          personality: character.personality, description: character.description, evidence: character.evidence })),
        globalPlans: [], eventCausalityChanges: [], knowledgeChanges: [], relationshipChanges: [],
      }).map(candidate => ({ ...candidate,
        // 和软件自己的章节分析分开编号：同一章再跑分析，不会把 Agent 的候选当成重复。
        id: candidate.id.replace(':analysis:', ':agent:') + ':' + buildAnalysisSourceVersionId(candidate.proposedValue) }))
      const saved = await workspace.saveChapterAnalysis(novelId, {
        chapterId, sourceVersionId, candidates, dataProposals: [],
        baseline: captureChapterAnalysisBaseline(source.novel, chapter, source.canonMutations),
      })
      return saved.candidates
    },
  }
}

/** 桌面版启动后调用一次：接住主进程转来的工具调用。网页版没有 Agent 连接，什么也不做。 */
export function startAgentBridge(router: Pick<Router, 'currentRoute'>): () => void {
  const api = window.electronAPI
  if (!api?.onMcpCall) return () => undefined
  const deps = createAgentToolDeps(router)
  return api.onMcpCall((call: AgentToolCall) => runAgentTool(call, deps))
}
