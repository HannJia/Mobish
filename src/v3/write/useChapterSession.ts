import { computed, onBeforeUnmount, onMounted, ref, toRaw, watch, type Ref } from 'vue'
import { useNovelStore } from '@/stores/novel'
import { useOnboardingStore } from '@/stores/onboarding'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useStyleLearningStore } from '@/stores/styleLearning'
import { revisionSegments } from '@/services/styleLearning'
import { useEditorRecovery, type EditorDraftSession } from '@/composables/useEditorRecovery'
import { registerDraftSaver, type DraftFlushToken } from '@/services/appLifecycle'
import { buildReviewContextVersion, buildChapterReviewSignature, buildChapterReviewSourceVersion } from '@/services/reconstructionReviewVersion'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { projectStoryTime } from '@/services/storyTime'
import { deriveChapterWorkflow, type ChapterWorkflow } from '../selectors/chapterWorkflow'
import type { Chapter, ChapterRevision, Novel } from '@/types/novel'
import type { EditorDraft } from '@/types/editorRecovery'

export interface ChapterSessionOptions {
  novelId: Ref<string>
  chapterId: Ref<string>
}

/** Track nested reactive inputs before passing their raw values to review projection. */
function trackReviewInputs(value: unknown, seen: Set<object>): void {
  if (!value || typeof value !== 'object' || seen.has(value)) return
  seen.add(value)
  for (const item of Object.values(value)) trackReviewInputs(item, seen)
}

/**
 * The writing desk owns the short-lived editor state. Formal chapter data still
 * goes through the existing Novel store and workspace transactions.
 */
export function useChapterSession(options: ChapterSessionOptions) {
  const novels = useNovelStore()
  const knowledge = useKnowledgeStore()
  const workspace = useReconstructionWorkspaceStore()
  const recovery = useEditorRecovery()
  const styleLearning = useStyleLearningStore()
  const content = ref('')
  const title = ref('')
  const loading = ref(true)
  const loadError = ref('')
  const saving = ref(false)
  const saveError = ref('')
  const loadedKey = ref('')
  const changed = ref(0)
  const session = ref<EditorDraftSession>()
  /** 本章全部待处理的正文修订候选（新的在前）；pendingRevision 保留为最新一份，供工作流判断。 */
  const pendingRevisions = ref<ChapterRevision[]>([])
  const pendingRevision = computed<ChapterRevision | undefined>(() => pendingRevisions.value[0])
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let stableTimer: ReturnType<typeof setTimeout> | undefined
  let draftTimer: ReturnType<typeof setTimeout> | undefined
  let unregisterDraftSaver: (() => void) | undefined
  let loadSequence = 0
  let saveWork: Promise<boolean> | undefined
  let persistedContent = ''
  let acceptedAiTexts: string[] = []
  /**
   * 正文与标题停笔 300 毫秒后的快照。审校签名、故事时间、工作流等较重的计算只跟随快照，
   * 避免每次按键都遍历整本书；提交、保存、发起 AI 前调用 flushStable() 取最新值。
   */
  const stable = ref({ content: '', title: '' })

  const novel = computed(() => novels.getNovel(options.novelId.value))
  const chapter = computed(() => novel.value?.chapters.find(item => item.id === options.chapterId.value))
  const chapterKey = computed(() => `${options.novelId.value}:${options.chapterId.value}`)
  const saved = computed(() => !!chapter.value && content.value === chapter.value.content && title.value === chapter.value.title)
  /** 实时正文是否已经领先快照：此时旧审校结果不能用于提交。 */
  const stale = computed(() => stable.value.content !== content.value || stable.value.title !== title.value)
  const reviewInputs = computed(() => {
    const n = novel.value
    if (!n) return
    const knowledgeBases = knowledge.knowledgeBases
    const creationDraft = workspace.getCreationDraft(n.id)
    const canonMutations = workspace.getCanonMutations(n.id)
    const storyMemories = workspace.getStoryMemories(n.id)
    const seen = new Set<object>()
    for (const value of [n, knowledgeBases, creationDraft, canonMutations, storyMemories]) trackReviewInputs(value, seen)
    return {
      novel: toRaw(n),
      knowledge: toRaw(knowledgeBases),
      creationDraft: toRaw(creationDraft),
      canonMutations: canonMutations.map(item => toRaw(item)),
      storyMemories: storyMemories.map(item => toRaw(item)),
    }
  })
  function contextVersionFor(text: string, heading: string) {
    const inputs = reviewInputs.value, c = chapter.value
    if (!inputs || !c) return ''
    return buildReviewContextVersion(inputs.novel, { ...toRaw(c), content: text, title: heading },
      inputs.knowledge, inputs.creationDraft, inputs.canonMutations, inputs.storyMemories)
  }
  const contextVersion = computed(() => loadedKey.value === chapterKey.value
    ? contextVersionFor(stable.value.content, stable.value.title) : '')
  const reviewSignature = computed(() => stable.value.content && contextVersion.value
    ? buildChapterReviewSignature(stable.value.content, contextVersion.value) : '')
  const reviewSourceVersion = computed(() => stable.value.content && contextVersion.value
    ? buildChapterReviewSourceVersion(stable.value.content, contextVersion.value) : '')
  const contentVersion = computed(() => buildAnalysisSourceVersionId(stable.value.content))
  const findings = computed(() => workspace.getReviewFindings(options.novelId.value, options.chapterId.value))
  const candidates = computed(() => workspace.getCandidates(options.novelId.value)
    .filter(item => item.chapterId === options.chapterId.value))
  const latestReview = computed(() => workspace.getLatestChapterReview(options.novelId.value, options.chapterId.value))
  const storyTime = computed(() => novel.value && chapter.value ? projectStoryTime(novel.value, { ...chapter.value, content: stable.value.content }) : undefined)
  const hasPlan = computed(() => {
    const n = novel.value, c = chapter.value
    if (!n || !c) return false
    return Boolean(n.chapterPlans?.some(plan => plan.targetChapterStart <= c.chapterIndex && plan.targetChapterEnd >= c.chapterIndex)
      || c.sceneNotes?.length)
  })
  const workflow = computed<ChapterWorkflow | undefined>(() => {
    void changed.value
    const c = chapter.value
    if (!c || !novel.value) return undefined
    return deriveChapterWorkflow({
      chapter: c,
      content: stable.value.content,
      contextVersion: contextVersion.value,
      hasPlan: hasPlan.value,
      storyTimeKnown: storyTime.value?.known === true,
      latestReview: latestReview.value,
      findings: findings.value,
      candidates: candidates.value,
      hasPendingRevision: Boolean(pendingRevision.value),
    })
  })
  /** 可恢复的章节草稿：不含编辑区正在写的这一份，也不含与已保存正文相同的草稿。 */
  const drafts = computed(() => {
    void changed.value
    const novelId = options.novelId.value, chapterId = options.chapterId.value
    const liveId = session.value?.identity.id, saved = chapter.value
    return workspace.getEditorDrafts(novelId).filter(draft => draft.kind === 'chapter-form'
      && draft.scope === `${novelId}:${chapterId}` && draft.targetId === chapterId && draft.id !== liveId
      && !(saved && draft.payload?.content === saved.content && draft.payload?.title === saved.title))
  })

  function markChanged() { changed.value++ }

  /** 立即让快照追上实时正文（切章、恢复、采纳、保存、提交前）。 */
  function flushStable() {
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = undefined }
    if (!stale.value) return
    stable.value = { content: content.value, title: title.value }
    markChanged()
  }

  function setEditor(text: string, heading: string) {
    content.value = text
    title.value = heading
    flushStable()
  }

  async function refreshRevision() {
    const chapterId = options.chapterId.value
    if (!chapterId) { pendingRevisions.value = []; return }
    const rows = await novels.getChapterRevisions(chapterId)
    if (chapterId !== options.chapterId.value) return
    pendingRevisions.value = rows.filter(row => row.status === 'pending')
    markChanged()
  }

  function startDraftSession(n: Novel, c: Chapter) {
    session.value = recovery.begin({ novelId: n.id, kind: 'chapter-form', scope: `${n.id}:${c.id}`, targetId: c.id,
      openedBaseline: JSON.stringify(c) })
  }

  async function load() {
    const sequence = ++loadSequence
    const nId = options.novelId.value, cId = options.chapterId.value
    loading.value = true; loadError.value = ''; loadedKey.value = ''
    try {
      if (!nId || !cId) throw new Error('写作台缺少作品或章节。')
      await workspace.hydrateFromPersistence(nId)
      if (sequence !== loadSequence) return
      const n = novels.getNovel(nId), c = n?.chapters.find(item => item.id === cId)
      if (!n || !c) throw new Error('作品或章节不存在。')
      persistedContent = c.content
      acceptedAiTexts = []
      setEditor(c.content, c.title)
      startDraftSession(n, c)
      loadedKey.value = chapterKey.value
      await refreshRevision()
      markChanged()
      workspace.prepareStoryReviewAfterOpen(nId)
    } catch (error) {
      loadError.value = error instanceof Error ? error.message : String(error)
    } finally {
      if (sequence === loadSequence) loading.value = false
    }
  }

  function queueDraft() {
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = undefined }
    const current = session.value, n = novel.value, c = chapter.value
    if (!current || !n || !c || loadedKey.value !== chapterKey.value) return
    recovery.queue(current, { chapterId: c.id, title: title.value, content: content.value, sourceContent: c.content })
  }

  /** 恢复草稿最多每 300 毫秒合并写一次；连续输入时也按这个间隔交出，不必等停笔。 */
  function scheduleDraft() {
    draftTimer ||= setTimeout(queueDraft, 300)
  }

  async function saveNow(token?: DraftFlushToken): Promise<boolean> {
    flushStable()
    if (draftTimer) queueDraft()
    while (saveWork) {
      await saveWork
      if (saved.value) return true
    }
    const work = persistNow(token)
    saveWork = work
    try { return await work }
    finally { if (saveWork === work) saveWork = undefined }
  }

  async function persistNow(token?: DraftFlushToken): Promise<boolean> {
    const n = novel.value, c = chapter.value
    if (!n || !c || c.status === 'locked') return false
    // 在第一次等待之前固定这次要保存的内容：保存期间作者可以继续输入，
    // 正式保存、签名和草稿核对都以这一份为准，之后的输入留给下一次保存。
    const savedContent = content.value
    const savedTitle = title.value
    const previousContent = persistedContent
    const excludedTexts = [...acceptedAiTexts]
    const saveSequence = loadSequence
    const collectAuthored = n.writingMode !== 'ai'
    const nextSignature = savedContent ? buildChapterReviewSignature(savedContent, contextVersionFor(savedContent, savedTitle)) : ''
    const savedContentVersion = buildAnalysisSourceVersionId(savedContent)
    let checkpoint: EditorDraft | undefined
    if (session.value) {
      try {
        checkpoint = await recovery.flushSession(session.value, token)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!message.includes('草稿已被其他编辑或历史恢复更改')) throw error
        // Preserve the conflicting durable draft, then continue with a new
        // draft identity carrying the current editor input.
        session.value = await recovery.fork(session.value)
        checkpoint = await recovery.flushSession(session.value, token)
      }
    }
    saving.value = true; saveError.value = ''
    try {
      const hasBody = savedContent.trim().length > 0
      const keepReview = c.contentReviewSignature === nextSignature && c.content === savedContent
      const changedText = c.content !== savedContent || c.title !== savedTitle
      const status = changedText ? (hasBody ? 'writing' : 'draft') : c.status
      const ok = novels.updateChapter(n.id, c.id, {
        title: savedTitle,
        content: savedContent,
        status,
        contentReviewSignature: keepReview ? c.contentReviewSignature : '',
        reviewRewriteBlockedSignature: c.reviewRewriteBlockedSignature === savedContentVersion ? c.reviewRewriteBlockedSignature : '',
      })
      if (!ok) throw new Error('章节已锁定或不存在，正文未保存。')
      await novels.saveNovelNow(n.id)
      if (loadSequence === saveSequence) persistedContent = savedContent
      if (collectAuthored) {
        styleLearning.recordAuthoredText({ novelId: n.id, chapterId: c.id, sourceId: `save:${c.id}:${savedContentVersion}`,
          previous: previousContent, next: savedContent, excludedTexts, now: new Date().toISOString() })
      }
      if (hasBody) {
        try { useOnboardingStore().recordAchievement('first_chapter_saved') }
        catch { /* Onboarding must not affect the committed chapter. */ }
      }
      // 只有草稿检查点正好是这次保存的内容时才收回它；保存期间又写的内容留在草稿里。
      if (checkpoint && session.value && checkpoint.payload?.content === savedContent && checkpoint.payload?.title === savedTitle) {
        const committedSession = session.value
        const consumed = await recovery.consume(committedSession, checkpoint)
        // Consumed draft IDs are durable tombstones. The next save/edit must
        // start from a fresh identity rather than consume that checkpoint twice.
        // Keep a session that received newer input while cleanup was pending.
        if (consumed && session.value === committedSession && !committedSession.pending
          && !committedSession.running && committedSession.sequence === committedSession.savedSequence) {
          startDraftSession(n, c)
        }
      }
      markChanged()
      return true
    } catch (error) {
      saveError.value = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      saving.value = false
    }
  }

  async function saveTitle() { return saveNow() }

  async function restoreDraft(draft: EditorDraft) {
    const restored = recovery.restore(draft)
    const payload = restored.latest
    if (!payload || typeof payload.content !== 'string' || typeof payload.title !== 'string') throw new Error('章节草稿格式无效。')
    session.value = restored
    setEditor(payload.content, payload.title)
    markChanged()
  }

  async function discardDraft(draft: EditorDraft) {
    await recovery.discard(draft)
    markChanged()
  }

  async function restoreVersion(versionId: string) {
    const n = novel.value, c = chapter.value
    if (!n || !c) return false
    const result = await novels.restoreChapterVersion(n.id, c.id, versionId, JSON.stringify(c))
    if (result) {
      const next = novels.getNovel(n.id)?.chapters.find(item => item.id === c.id)
      if (next) {
        persistedContent = next.content
        setEditor(next.content, next.title)
      }
      await refreshRevision()
      markChanged()
    }
    return result
  }

  /** 写作台别处（全书替换、撤销替换）改了本章已保存的正文后，让编辑器跟上。调用前本章应已保存。 */
  function syncFromStore() {
    const next = chapter.value
    if (!next) return
    persistedContent = next.content
    setEditor(next.content, next.title)
    markChanged()
  }

  async function acceptRevision(revisionId?: string, editedSegment?: string) {
    const n = novel.value, c = chapter.value
    const revision = revisionId ? pendingRevisions.value.find(row => row.id === revisionId) : pendingRevision.value
    if (!n || !c || !revision) return false
    const sequence = loadSequence
    const { aiText, start, end } = revisionSegments(revision)
    const finalText = editedSegment ?? aiText
    const edited = finalText !== aiText
    let target = revision
    if (edited) {
      const proposed = revision.proposedContent.slice(0, start) + finalText + revision.proposedContent.slice(end)
      const candidate = await novels.proposeChapterRevision(n.id, c.id, proposed, 'user', '作者改写后采纳',
        { selection: revision.selection, expectedBaseContent: revision.baseContent })
      if (!candidate) throw new Error('改后的文字与原文相同，正文没有变化。')
      target = candidate
    }
    const accepted = await novels.acceptChapterRevision(n.id, c.id, target.id)
    const next = novels.getNovel(n.id)?.chapters.find(item => item.id === c.id)
    if (accepted?.status === 'accepted') {
      if (next && sequence === loadSequence) {
        persistedContent = next.content
        acceptedAiTexts.push(finalText)
        setEditor(next.content, next.title)
      }
      styleLearning.recordAcceptedEdit({ novelId: n.id, chapterId: c.id, revisionId: revision.id,
        aiText, finalText, now: accepted.appliedAt ?? accepted.updatedAt })
      if (edited) {
        try {
          await novels.rejectChapterRevision(revision.id)
        } catch {
          throw new Error('已采纳改写，原候选未能关闭，可在候选列表中手动放弃')
        }
      }
    }
    await refreshRevision()
    markChanged()
    return accepted?.status === 'accepted'
  }

  async function acceptReviewReplacement(findingId: string, version: string, before: string, replacement: string, start: number, end: number) {
    const n = novel.value, c = chapter.value
    if (!n || !c || content.value !== before || reviewSourceVersion.value !== version) throw new Error('正文已变化，请重新核对。')
    const sequence = loadSequence
    if (!saved.value && !await saveNow()) throw new Error('正文尚未保存。')
    if (sequence !== loadSequence || content.value !== before || reviewSourceVersion.value !== version) throw new Error('正文已变化，请重新核对。')
    const revision = await novels.proposeChapterRevision(n.id, c.id, before.slice(0, start) + replacement + before.slice(end),
      'user', '采纳审校修改', { expectedBaseContent: before })
    if (!revision) throw new Error('正文没有变化。')
    const accepted = await novels.acceptChapterRevision(n.id, c.id, revision.id, { findingId, reviewVersion: version })
    const next = novels.getNovel(n.id)?.chapters.find(item => item.id === c.id)
    if (accepted?.status === 'accepted' && next && sequence === loadSequence) {
      persistedContent = next.content
      setEditor(next.content, next.title)
    }
    await refreshRevision()
    markChanged()
    return accepted?.status === 'accepted'
  }

  async function rejectRevision(revisionId?: string, kind: 'rejected' | 'rerolled' = 'rejected') {
    const revision = revisionId ? pendingRevisions.value.find(row => row.id === revisionId) : pendingRevision.value
    if (!revision) return false
    await novels.rejectChapterRevision(revision.id)
    styleLearning.recordRejected({ novelId: revision.novelId, chapterId: revision.chapterId, revisionId: revision.id,
      aiText: revisionSegments(revision).aiText, kind, now: new Date().toISOString() })
    await refreshRevision()
    markChanged()
    return true
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => { void saveNow().catch(() => undefined) }, 5000)
  }

  watch([options.novelId, options.chapterId], () => { void load() }, { immediate: true })
  watch([content, title], () => {
    if (loading.value || loadedKey.value !== chapterKey.value) return
    if (stableTimer) clearTimeout(stableTimer)
    stableTimer = setTimeout(flushStable, 300)
    if (saved.value) return
    scheduleDraft(); scheduleSave()
  })
  onMounted(() => {
    unregisterDraftSaver = registerDraftSaver(async token => {
      if (draftTimer) queueDraft()
      if (session.value) await recovery.flushSession(session.value, token)
      if (!saved.value) await saveNow(token)
    })
  })
  onBeforeUnmount(() => {
    if (saveTimer) clearTimeout(saveTimer)
    if (stableTimer) clearTimeout(stableTimer)
    if (draftTimer) queueDraft()
    unregisterDraftSaver?.()
  })

  return {
    novel, chapter, content, title, loading, loadError, saving, saveError, saved, stale, flushStable, contextVersion,
    stableContent: computed(() => stable.value.content),
    reviewSignature, reviewSourceVersion, contentVersion, findings, candidates, latestReview, storyTime,
    workflow, drafts, pendingRevision, pendingRevisions, hasPlan, saveNow, saveTitle, restoreDraft, discardDraft, restoreVersion,
    refreshRevision, acceptRevision, acceptReviewReplacement, rejectRevision, markChanged, syncFromStore,
  }
}
