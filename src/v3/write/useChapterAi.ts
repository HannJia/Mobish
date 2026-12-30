import { computed, markRaw, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { useConfigStore, type ModelConfig } from '@/stores/config'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useNovelStore } from '@/stores/novel'
import { useStyleLearningStore } from '@/stores/styleLearning'
import { useChapterAnalysis } from '@/composables/useChapterAnalysis'
import { requestSelectionReplacement } from '@/services/selectionAssistant'
import { finishAiActivity, startAiActivity, type AiActivity } from '@/services/aiActivity'
import { requestFindingBatch, splitFindingBatches, type FindingBatchAnswer } from '@/services/findingBatchAssistant'
import { findingTitle } from '@/services/reconstructionFindings'
import type { FindingTextEdit } from '@/services/findingEdits'
import { buildSelectionRevision, captureSelectionSnapshot, type SelectionRevisionMode } from '@/services/selectionRevision'
import { cleanInvisibleChars } from '@/services/invisibleChars'
import { tidyBlankLines, tidyGeneratedFragment } from '@/services/proseBlankLines'
import { buildWritingContext, buildChapterFactCard, augmentWritingContextWithVectorMemory, type WritingContext } from '@/services/context'
import { buildChapterReviewInput, buildChapterReviewSubmission } from '@/services/chapterReviewInput'
import { requestCoveredContentReview } from '@/services/chapterReview'
import { FINISHED_STATUSES } from '@/services/chapterReviewInvalidationRequests'
import { chapterNumbers } from './chapterNumber'
import { chapterReviewRunKey, chapterReviewRuns, type ChapterReviewRun } from './chapterReviewRuns'
import { chapterCompletionRuns, startChapterCompletion, stopChapterCompletion, type ChapterCompletionRun, type ChapterCompletionStep } from './chapterCompletionRuns'
import { buildChapterReviewSourceVersion, buildReviewContextVersion } from '@/services/reconstructionReviewVersion'
import { deriveChapterWorkflow, hasChapterPlan } from '../selectors/chapterWorkflow'
import { requestChapterMetadata } from '@/services/chapterMetadata'
import { captureChapterAnalysisBaseline } from '@/services/chapterAnalysisTransactions'
import { getChapterSummaryStatus } from '@/services/derivedSources'
import { projectStoryTime } from '@/services/storyTime'
import { SemanticSourceChangedError, syncSemanticIndexForNovel } from '@/services/semanticIndex'
import { useChapterEndingCheck } from '@/composables/useChapterEndingCheck'
import { chapterEndingPasses, chapterEndingSuggestion } from '@/services/chapterEnding'
import { callAI } from '@/services/ai'
import { buildBannedWordsCheckPrompt } from '@/services/prompts'
import { chapterBackgroundQueue } from '@/services/aiTaskQueue'
import { getAiWorkflowPolicy } from '@/services/aiWorkflow'
import { useStoryStateScansStore } from '@/stores/storyStateScans'
import type { CandidateChange, ReviewFinding } from '@/types/reconstruction'
import type { Chapter, Novel } from '@/types/novel'
import type { CharacterMemoryAuthorDecision } from '@/types/characterMemory'
import type { EditorMark } from '../editor/PlainTextEditor.vue'
import type { useChapterSession } from './useChapterSession'
import { useOnboardingStore } from '@/stores/onboarding'
import { anchorFindings, candidateAnchor, findingMarks, relocateFindings, revisionPreview, staleFindingMarks } from './marks'
import { findingBatches, findingBatchKey, findingBatchOrigins, movedFindingRange, planFindingBatch,
  remainingFindingGroups, resolveFindingBatchItem, updateFindingOrigins } from './findingBatch'
import { buildAnalysisSourceVersionId, hasSavedChapterAnalysis } from '@/services/reconstructionCandidates'
import { canUseReviewFinding } from '@/services/reviewFindingCarry'

type Session = ReturnType<typeof useChapterSession>
const reviewEditors = new WeakMap<ChapterReviewRun, Session>()
interface CompletionEditor {
  session: Session
  statusText: Ref<string>
  error: Ref<string>
  failedEnding: Ref<{ key: string; issue: ChapterEndingIssue } | undefined>
}
const completionEditors = new WeakMap<ChapterCompletionRun, Set<CompletionEditor>>()
const completionChanged = '正文或写作依据已经变化，请重新点完成本章。'
const acceptedEndings = new Set<string>()
type BackgroundTaskStatus = 'pending' | 'running' | 'completed' | 'failed'

interface ChapterBackgroundTask {
  id: string
  chapterId: string
  name: string
  status: BackgroundTaskStatus
  error: string
}

/** 结尾检查没通过时留给作者看的说明。正文一改、换章或重新完成时就不再有。 */
export interface ChapterEndingIssue {
  /** 停在哪件事上；模型没给时为空。 */
  openAction: string
  reason: string
  /** 建议怎么收；没有时为空。 */
  suggestion: string
  /** AI 已经补好的结尾是哪份修订候选；没有时为空。照样完成时把它放下。 */
  revisionId: string
}

export interface ChapterAiOptions {
  session: Session
  editor: Ref<{ getSelectionOffsets: () => { start: number; end: number } } | undefined>
}

/** AI actions for the V3 desk. Every write is a candidate or a typed transaction. */
export function useChapterAi(options: ChapterAiOptions) {
  const session = options.session
  const config = useConfigStore()
  const knowledge = useKnowledgeStore()
  const workspace = useReconstructionWorkspaceStore()
  const novels = useNovelStore()
  const storyStateScans = useStoryStateScansStore()
  const endingKey = computed(() => JSON.stringify([
    session.novel.value?.id, session.chapter.value?.id, buildAnalysisSourceVersionId(session.content.value),
  ]))
  const failedEnding = ref<{ key: string; issue: ChapterEndingIssue }>()
  const endingIssue = computed(() => {
    const failure = failedEnding.value
    return failure && failure.key === endingKey.value ? failure.issue : undefined
  })
  const analysis = useChapterAnalysis({
    currentNovelId: computed(() => session.novel.value?.id || ''),
    currentChapterId: computed(() => session.chapter.value?.id || ''),
    currentContent: session.content,
    currentPanels: computed(() => session.novel.value?.dataPanels || []),
  })
  const runKey = computed(() => {
    const novel = session.novel.value, chapter = session.chapter.value
    return novel && chapter ? chapterReviewRunKey(novel.id, chapter.id) : undefined
  })
  const reviewRun = computed(() => runKey.value ? chapterReviewRuns.get(runKey.value) : undefined)
  const completionRun = computed(() => runKey.value ? chapterCompletionRuns.get(runKey.value) : undefined)
  // 重新打开写作台时，改用新编辑器核对还没保存的正文和标题。
  watch(reviewRun, (run, _, onCleanup) => {
    if (!run) return
    reviewEditors.set(run, session)
    onCleanup(() => {
      if (reviewEditors.get(run) === session) reviewEditors.delete(run)
    })
  }, { immediate: true, flush: 'sync' })
  const reviewBusy = computed(() => reviewRun.value?.status === 'running')
  const selectionBusy = ref(false)
  const completeBusy = computed(() => completionRun.value?.status === 'running')
  const statusText = ref('')
  const error = ref('')
  watch(completionRun, (run, _, onCleanup) => {
    if (!run || run.status !== 'running') return
    const editors = completionEditors.get(run) ?? new Set<CompletionEditor>()
    const editor = { session, statusText, error, failedEnding }
    editors.add(editor)
    completionEditors.set(run, editors)
    onCleanup(() => editors.delete(editor))
  }, { immediate: true, flush: 'sync' })
  function stopCompletion() {
    const run = completionRun.value
    if (run) stopChapterCompletion(run.novelId, run.chapterId)
  }
  const reviewReport = computed(() => reviewRun.value?.report || '')
  const reviewCoverage = computed(() => reviewBusy.value ? reviewRun.value?.coverage : undefined)
  const lastSelection = ref<{ start: number; end: number; text: string } | null>(null)
  const backgroundTasks = ref<ChapterBackgroundTask[]>([])

  function currentFindingCheck(content: string) {
    const reviewCurrent = session.workflow.value?.reviewCurrent === true
    // 按正文内容计算版本号，与 anchorFindings 的判断保持一致。
    const version = buildAnalysisSourceVersionId(content)
    const reviewVersion = session.reviewSourceVersion.value
    return (finding: ReviewFinding) => canUseReviewFinding(finding, version, reviewVersion, reviewCurrent)
  }

  const currentMarks = computed<EditorMark[]>(() => {
    const content = session.content.value
    const isCurrent = currentFindingCheck(content)
    const marks = findingMarks(anchorFindings(content, session.findings.value.filter(isCurrent)))
    // 正文改动后，旧批注按引文重新定位并淡色显示，而不是整体消失。
    marks.push(...staleFindingMarks(relocateFindings(content, session.findings.value.filter(item => item.status !== 'stale' && !isCurrent(item)))))
    for (const candidate of session.candidates.value) {
      const anchor = candidateAnchor(content, candidate)
      if (anchor) marks.push({ id: 'c:' + candidate.id, ...anchor, cls: 'mk-cand', title: '故事变化候选 · 未入典' })
    }
    const revisions = session.pendingRevisions?.value ?? (session.pendingRevision.value ? [session.pendingRevision.value] : [])
    for (const revision of revisions) {
      const preview = revisionPreview(revision, content, session.contextVersion.value)
      if (preview.current) marks.push({ id: 'r:' + revision.id, start: preview.start, end: preview.end, cls: 'mk-cand', title: '正文修订候选 · 未入正文' })
    }
    return marks
  })

  function requireChapter() {
    const novel = session.novel.value, chapter = session.chapter.value
    if (!novel || !chapter) throw new Error('作品或章节不存在。')
    return { novel, chapter }
  }

  function ensureCurrent(baseContent: string, baseContext: string) {
    const { chapter } = requireChapter()
    if (session.content.value !== baseContent || session.contextVersion.value !== baseContext || chapter.status === 'locked') {
      throw new Error('正文或写作依据已经变化，请重新开始本次 AI 操作。')
    }
  }

  // 写作台只发送事实卡，自动写作则已在总纲里带上世界设定。
  function deskFactCard(novel: Novel, chapter: Chapter, context: WritingContext) {
    return [context.worldSettings, buildChapterFactCard(novel, chapter, context)].filter(Boolean).join('\n\n')
  }

  async function replacementContext(novel: Novel, chapter: Chapter, model: ModelConfig, content: string, start: number, end: number) {
    const source = { ...chapter, content }
    let context = buildWritingContext(novel, source, model.contextWindow,
      workspace.getCreationDraft(novel.id), workspace.getCanonMutations(novel.id), workspace.getStoryMemories(novel.id), knowledge.knowledgeBases)
    context = await augmentWritingContextWithVectorMemory(novel, source, context,
      config.embedding, () => workspace.getStoryMemories(novel.id), () => workspace.getCanonMutations(novel.id))
    return {
      styleRules: useStyleLearningStore().personalStyleFor(novel, content.slice(Math.max(0, start - 1200), end + 1200)),
      factCard: deskFactCard(novel, source, context),
      guidance: context.chapterGuidance,
    }
  }

  async function generateSelection(mode: SelectionRevisionMode, authorInstruction = '', selectionOverride?: { start: number; end: number }, skillIds?: readonly string[]) {
    const { novel, chapter } = requireChapter()
    const selection = selectionOverride || options.editor.value?.getSelectionOffsets() || { start: 0, end: 0 }
    if (mode !== 'continue' && selection.end <= selection.start) throw new Error('请先选择要处理的正文。')
    const model = config.getModelForTask('writing')
    if (!model) throw new Error('请先在设置页配置写作模型。')
    if (!session.saved.value) await session.saveNow()
    const baseContent = session.content.value
    const baseContext = session.contextVersion.value
    const snapshot = captureSelectionSnapshot({ novelId: novel.id, chapterId: chapter.id, baseContent,
      contextVersion: baseContext, startOffset: selection.start, endOffset: selection.end, mode })
    selectionBusy.value = true; error.value = ''; statusText.value = '正在生成选区候选…'
    try {
      const context = await replacementContext(novel, chapter, model, baseContent, snapshot.startOffset, snapshot.endOffset)
      const replacement = await requestSelectionReplacement({ model, snapshot, authorInstruction, ...context, skillIds, signal: undefined })
      ensureCurrent(baseContent, baseContext)
      if (!session.saved.value) await session.saveNow()
      const cleaned = cleanInvisibleChars(replacement)
      const proposed = buildSelectionRevision(snapshot, tidyGeneratedFragment(cleaned.text), { novelId: novel.id, chapterId: chapter.id, content: session.content.value, contextVersion: session.contextVersion.value })
      await novels.proposeChapterRevision(novel.id, chapter.id, proposed, 'ai', '选区候选：' + mode,
        { selection: { mode, startOffset: snapshot.startOffset, endOffset: snapshot.endOffset, contextVersion: baseContext }, expectedBaseContent: baseContent })
      await session.refreshRevision()
      lastSelection.value = { start: snapshot.startOffset, end: snapshot.endOffset, text: snapshot.selectedText }
      statusText.value = '候选已保存，正文尚未改变。'
      if (cleaned.removed > 0) statusText.value += `（已清理生成片段中的 ${cleaned.removed} 处隐形字符）`
      session.markChanged()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
      throw cause
    } finally {
      selectionBusy.value = false
    }
  }

  const batchKey = computed(() => {
    const novel = session.novel.value, chapter = session.chapter.value
    return novel && chapter && findingBatchKey(novel.id, chapter.id)
  })
  const findingBatch = computed(() => batchKey.value ? findingBatches.get(batchKey.value) : undefined)

  async function generateFindingBatch({ keep = false }: { keep?: boolean } = {}) {
    const { novel, chapter } = requireChapter()
    const key = batchKey.value!
    const previous = findingBatches.get(key)
    if (previous?.status === 'running') return
    if (chapter.status === 'locked') throw new Error('本章已锁定，不能修改。')
    // 保存期间也可能换章，固定本次请求对应的正文和批注。
    const content = session.content.value, findings = session.findings.value
    const isCurrent = currentFindingCheck(content)
    if (!session.saved.value && !await session.saveNow()) throw new Error('正文尚未保存。')
    if (findingBatches.get(key) !== previous) return

    const items = keep && previous ? [...previous.items] : []
    const skipped = keep && previous ? previous.skipped.filter(row => !row.retry) : []
    const plan = planFindingBatch(content, findings, isCurrent, findingBatchOrigins(previous))
    const groups = keep ? remainingFindingGroups(content, findings, plan.groups, items, skipped) : plan.groups
    if (!groups.length && !keep) throw new Error('没有能直接改的批注。')
    const pending = groups.filter(group => group.ready === undefined)
    const model = pending.length ? config.getModelForTask('writing') : null
    if (pending.length && !model) throw new Error('请先在设置页配置写作模型。')
    const byId = new Map(groups.map(({ id, findings, start, before }) =>
      [id, { findingIds: findings.map(row => row.id), baseContent: content, start, before }]))
    findingBatches.set(key, { status: model ? 'running' : 'done', total: groups.length, completed: 0,
      startedAt: Date.now(), phase: 'waiting',
      unwritten: [...byId.values()],
      items, skipped, error: '', stopped: false, controller: markRaw(new AbortController()) })
    const batch = findingBatches.get(key)!
    const active = () => !batch.stopped && batch.status === 'running' && findingBatches.get(key) === batch
    function receive(answer: FindingBatchAnswer) {
      const origin = byId.get(answer.id)
      if (!origin) return
      byId.delete(answer.id)
      const { findingIds, start, before } = origin
      if (!('skip' in answer && answer.retry)) {
        batch.unwritten = batch.unwritten.filter(row => row.start !== start)
        // 同一条批注可能有几处失效，只移走这次已经写完的那一处。
        batch.items = batch.items.filter(item => {
          if (!item.findingIds.some(id => findingIds.includes(id))
            || resolveFindingBatchItem(content, findings, item).state !== 'moved') return true
          const range = movedFindingRange(content, item)
          return !range || range.start < start || range.end > start + before.length
        })
      }
      if ('skip' in answer) {
        batch.skipped.push({ findingIds, before, reason: answer.skip, retry: answer.retry })
      } else {
        batch.items.push({ id: answer.id, ...origin, suggested: answer.text, text: answer.text, checked: true })
        batch.items.sort((a, b) => a.start - b.start)
      }
      batch.completed++
    }
    for (const { id, ready } of groups) if (ready !== undefined) receive({ id, text: ready })
    if (!model) return

    let activity: AiActivity | undefined
    try {
      activity = startAiActivity('一起修改审校批注')
      const requests = pending.map(({ id, start, end, before, findings }) => ({ id, start, end, before,
        issues: findings.map(row => ({ id: row.id, title: findingTitle(row), explanation: row.explanation, suggestedFix: row.suggestedFix })) }))
      const context = await replacementContext(novel, chapter, model, content, pending[0].start, pending[pending.length - 1].end)
      for (const part of splitFindingBatches(requests)) {
        if (!active()) return
        batch.phase = 'waiting'
        const answers = await requestFindingBatch({ model, novelId: novel.id, content, groups: part, ...context,
          signal: batch.controller.signal, activityParentId: activity.id,
          onThinking() {
            if (active() && batch.phase === 'waiting') batch.phase = 'thinking'
          },
          onAnswer(answer) {
            if (!active()) return
            batch.phase = 'writing'
            receive(answer)
          },
        })
        if (!active()) return
        answers.forEach(receive)
      }
    } catch (cause) {
      if (active()) batch.error = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (activity) finishAiActivity(activity, batch.error)
      if (findingBatches.get(key) === batch) batch.status = 'done'
    }
  }

  function stopFindingBatch() {
    const batch = findingBatch.value
    if (batch?.status !== 'running') return
    batch.stopped = true
    batch.controller.abort()
    batch.status = 'done'
  }

  function discardFindingBatch() {
    if (!findingBatch.value) return
    stopFindingBatch()
    findingBatches.delete(batchKey.value!)
  }

  async function acceptFindingBatch(): Promise<number> {
    const batch = findingBatch.value
    if (!batch) throw new Error('没有可以采纳的改动。')
    if (batch.status === 'running') throw new Error('改法还在写，写完或停止后再采纳。')
    const key = batchKey.value!
    const content = session.content.value
    const edits: Array<FindingTextEdit & { suggested: string }> = []
    const picked = new Set<string>()
    const remaining = new Set(batch.unwritten.flatMap(row => row.findingIds))
    for (const item of batch.items) {
      const resolved = resolveFindingBatchItem(content, session.findings.value, item)
      if (resolved.state === 'moved' && movedFindingRange(content, item)) {
        for (const id of item.findingIds) remaining.add(id)
      }
      if (resolved.state !== 'ready') continue
      const { findingIds, start, end } = resolved
      if (!item.checked) {
        for (const id of findingIds) remaining.add(id)
        continue
      }
      edits.push({ findingIds, start, end, text: item.text, suggested: item.suggested })
      picked.add(item.id)
    }
    if (!edits.length) throw new Error('没有可以采纳的改动。')
    for (const edit of edits) edit.findingIds = edit.findingIds.filter(id => !remaining.has(id))
    if (!await session.acceptFindingBatch(content, edits)) throw new Error('这次没有写进正文，请重新核对后再采纳。')
    if (findingBatches.get(key) === batch) {
      batch.items = batch.items.filter(item => !picked.has(item.id))
      if (!remaining.size) findingBatches.delete(key)
      else updateFindingOrigins(batch, content, edits)
    }
    return edits.length
  }

  async function runReviewChapter(completion?: { signal: AbortSignal; ensureCurrent: () => { novel: Novel; chapter: Chapter } }) {
    const { novel, chapter } = completion ? completion.ensureCurrent() : requireChapter()
    const signal = completion?.signal
    const novelId = novel.id, chapterId = chapter.id, chapterIndex = chapter.chapterIndex
    const key = chapterReviewRunKey(novelId, chapterId)
    const previous = chapterReviewRuns.get(key)
    if (previous?.status === 'running') throw new Error('本章正在审校，等这一次出结果。')
    const model = config.getModelForTask('review') || config.getModelForTask('writing')
    if (!model) throw new Error('请先在设置页配置审校模型。')
    const { content, title } = completion ? chapter : { content: session.content.value, title: session.title.value }
    const recheck = !completion && session.saved.value && session.workflow.value?.reviewCurrent === true
    const checkpoint = recheck ? undefined : chapter.contentReviewCoverage?.checkpoint
    const inputFor = (book: Novel, target: Chapter) => buildChapterReviewInput(book, target, {
      knowledge: knowledge.knowledgeBases,
      creationDraft: workspace.getCreationDraft(novelId),
      canonMutations: workspace.getCanonMutations(novelId),
      storyMemories: workspace.getStoryMemories(novelId),
      reviewFindings: workspace.getReviewFindings(novelId, chapterId),
    })
    chapterReviewRuns.set(key, { status: 'running', startedAt: Date.now(), report: '', progress: '', error: '' })
    const run = chapterReviewRuns.get(key)!
    const here = () => reviewEditors.get(run) === session
    signal?.addEventListener('abort', () => {
      if (run.status === 'running') run.status = 'stopped'
    }, { once: true })
    if (here()) {
      error.value = ''
      statusText.value = '正在按分段审校本章…'
    }
    try {
      if (!completion && !await session.saveNow()) throw new Error('正文尚未保存。')
      // 先保存再取依据：保存会让按旧正文确认的故事时间失效，先取的依据一保存就过期，审校还没发出就被自己拦下。
      const book = completion ? novel : novels.getNovel(novelId)
      const target = completion ? chapter : book?.chapters.find(row => row.id === chapterId)
      if (!book || !target || target.content !== content) throw new Error('正文或写作依据已经变化，请重新开始本次 AI 操作。')
      const source = inputFor(book, target)
      const ensureReviewCurrent = () => {
        if (completion) return completion.ensureCurrent().chapter
        const latest = novels.getNovel(novelId)
        const current = latest?.chapters.find(row => row.id === chapterId)
        const editor = reviewEditors.get(run)
        if (!latest || !current || current.status === 'locked' || current.content !== content
          || (editor && !editor.loading.value && (editor.content.value !== content || editor.title.value !== title))
          || inputFor(latest, current).signature !== source.signature) {
          throw new Error('正文或写作依据已经变化，请重新开始本次 AI 操作。')
        }
        return current
      }
      const report = await requestCoveredContentReview({
        source: content,
        chapterIndex,
        novelId,
        model,
        signal,
        buildContext: source.buildContext,
        styleText: source.styleText,
        ensureCurrent: ensureReviewCurrent,
        checkpoint,
        checkpointKey: source.signature,
        onCheckpoint: async progress => {
          if (recheck) return
          const current = ensureReviewCurrent()
          const coverage = { ...progress, signature: source.signature }
          const changed = JSON.stringify(current.contentReviewCoverage) !== JSON.stringify(coverage)
          if (changed) {
            const updated = novels.updateChapter(novelId, chapterId, { contentReviewCoverage: coverage })
            if (!updated) throw new Error('审校覆盖进度保存失败。')
            await novels.saveNovelNow(novelId)
          }
          ensureReviewCurrent()
        },
        onChunk: value => { if (!signal?.aborted) run.report = value },
        onProgress: value => {
          if (signal?.aborted) return
          run.coverage = { ...value, signature: source.signature }
          run.progress = `审校进度 ${value.completedChunks}/${value.totalChunks}`
          if (here()) statusText.value = run.progress
        },
      })
      ensureReviewCurrent()
      const coverage = run.coverage || { totalChunks: 1, completedChunks: 1, coveredCharacters: content.length,
        totalCharacters: content.length, globalStatus: 'not-needed' as const, status: 'complete' as const, signature: source.signature }
      const submission = buildChapterReviewSubmission(source, report, coverage, workspace.getChapterReviews(novelId, chapterId),
        workspace.getCandidates(novelId), new Date().toISOString())
      if (completion) await workspace.commitChapterReview(novelId, submission, signal, completion.ensureCurrent)
      else await workspace.commitChapterReview(novelId, submission)
      signal?.throwIfAborted()
      try { useOnboardingStore().recordAchievement('first_review_completed') }
      catch { /* Onboarding must not affect the committed review. */ }
      run.report = report
      run.status = 'done'
      if (here()) {
        statusText.value = '本章审校已保存。'
        session.markChanged()
      }
      return report
    } catch (cause) {
      if (signal?.aborted) throw cause
      if (recheck) {
        run.report = previous?.report || ''
        run.coverage = previous?.coverage
      }
      run.error = cause instanceof Error ? cause.message : String(cause)
      run.status = 'failed'
      if (here()) error.value = run.error
      if (completion || here()) throw cause
    }
  }

  async function checkEnding(key: string, model: ModelConfig, signal: AbortSignal, editors: Set<CompletionEditor>,
    ensureCurrent: () => { novel: Novel; chapter: Chapter }) {
    const { novel, chapter } = ensureCurrent()
    const { content } = chapter
    const ending = useChapterEndingCheck(() => novel.id)
    const writingContext = buildWritingContext(novel, chapter, model.contextWindow,
      workspace.getCreationDraft(novel.id), workspace.getCanonMutations(novel.id), workspace.getStoryMemories(novel.id), knowledge.knowledgeBases)
    const check = await ending.requestChapterEndingCheck(model, content, writingContext.chapterGuidance, '', signal)
    const current = ensureCurrent()
    if (chapterEndingPasses(check)) {
      acceptedEndings.add(key)
      return
    }

    const { openAction, reason } = check
    const issue = { openAction, reason, suggestion: chapterEndingSuggestion(check), revisionId: '' }
    for (const editor of editors) editor.failedEnding.value = { key, issue }
    let message = `结尾检查没有通过：${reason.replace(/[。.!！?？]+$/, '')}。`
    if (current.novel.writingMode === 'ai') {
      const continuation = await ending.generateEndingContinuation(model, content, check,
        writingContext.chapterGuidance, '', deskFactCard(current.novel, current.chapter, writingContext),
        signal, undefined, useStyleLearningStore().personalStyleFor(current.novel, content.slice(-1200)))
      ensureCurrent()
      const cleaned = cleanInvisibleChars(continuation)
      const addition = tidyBlankLines(cleaned.text).text
      if (addition) {
        const revision = await novels.proposeChapterRevision(novel.id, chapter.id, content + '\n' + addition, 'ai', '整章候选：章节结尾补全',
          { expectedBaseContent: content, assertLive: ensureCurrent })
        ensureCurrent()
        for (const editor of editors) {
          editor.failedEnding.value = { key, issue: { ...issue, revisionId: revision?.id ?? '' } }
          await editor.session.refreshRevision()
          ensureCurrent()
        }
        message += '已生成补全结尾的修订候选，请先核对。'
      }
      if (cleaned.removed > 0) {
        for (const editor of editors) editor.statusText.value = message + `（已清理生成片段中的 ${cleaned.removed} 处隐形字符）`
      }
    }
    throw new Error(message)
  }

  async function completeChapter(options?: { acceptEnding?: boolean }): Promise<void> {
    const { novel, chapter } = requireChapter()
    const novelId = novel.id, chapterId = chapter.id
    const content = session.content.value, key = endingKey.value
    let title = session.title.value
    const pending = !!analysis.pendingChapterAnalysis.value
    const needsAnalysis = (source: Chapter) => !hasSavedChapterAnalysis(source, workspace.getCandidates(novelId))
    const draft = { ...chapter, content }
    const plan: Record<ChapterCompletionStep, boolean> = {
      summary: getChapterSummaryStatus(draft) !== 'current',
      ending: !options?.acceptEnding && !acceptedEndings.has(key),
      review: !session.workflow.value?.reviewCurrent,
      changes: !pending && needsAnalysis(draft),
      save: true,
    }
    const plannedSteps = () => (Object.keys(plan) as ChapterCompletionStep[]).filter(step => plan[step])
    const { run, signal, finish } = startChapterCompletion(novelId, chapter, plannedSteps())
    const editors = completionEditors.get(run)!
    if (options?.acceptEnding) acceptedEndings.add(key)
    for (const editor of editors) {
      editor.failedEnding.value = undefined
      editor.error.value = ''
      editor.statusText.value = '正在完成本章…'
    }
    signal.addEventListener('abort', () => {
      for (const editor of editors) {
        editor.failedEnding.value = undefined
        editor.statusText.value = '已停止。做完的步骤都保存了，再点「完成本章」会接着做。'
      }
    }, { once: true })

    function begin(step: ChapterCompletionStep, needed = true) {
      signal.throwIfAborted()
      if (plan[step] !== needed) {
        plan[step] = needed
        run.steps = plannedSteps()
      }
      if (!needed) return false
      if (run.step !== step) {
        run.step = step
        run.stepStartedAt = Date.now()
      }
      return true
    }

    function readSource() {
      signal.throwIfAborted()
      const book = novels.getNovel(novelId)
      const target = book?.chapters.find(item => item.id === chapterId)
      if (!book || !target || target.status === 'locked' || target.content !== content || target.title !== title) {
        throw new Error(completionChanged)
      }
      for (const { session: open } of editors) {
        if (!open.loading.value && (open.content.value !== content || open.title.value !== title)) throw new Error(completionChanged)
      }
      const contextVersion = buildReviewContextVersion(book, target, knowledge.knowledgeBases, workspace.getCreationDraft(novelId),
        workspace.getCanonMutations(novelId), workspace.getStoryMemories(novelId))
      return { novel: book, chapter: target, status: target.status, contextVersion }
    }

    try {
      const model = config.getModelForTask('review') || config.getModelForTask('writing')
      if (!model) throw new Error('请先在设置页配置 AI 模型。')
      if (!await session.saveNow()) throw new Error('正文尚未保存。')
      let source = readSource()
      function ensureCurrent() {
        const current = readSource()
        if (current.status !== source.status || current.contextVersion !== source.contextVersion) throw new Error(completionChanged)
        return current
      }
      function workflow({ novel, chapter, contextVersion }: ReturnType<typeof readSource>) {
        return deriveChapterWorkflow({ chapter, content, contextVersion, hasPlan: hasChapterPlan(novel, chapter),
          storyTimeKnown: projectStoryTime(novel, chapter).known, hasPendingRevision: false,
          latestReview: workspace.getLatestChapterReview(novelId, chapterId),
          findings: workspace.getReviewFindings(novelId, chapterId),
          candidates: workspace.getCandidates(novelId).filter(item => item.chapterId === chapterId) })
      }

      if (!projectStoryTime(source.novel, source.chapter).known) throw new Error('请先确认本章经过的故事天数。')
      if (begin('summary', getChapterSummaryStatus(source.chapter) !== 'current')) {
        const { chapterIndex, summary } = source.chapter
        const metadata = await requestChapterMetadata({ model, chapterContent: content, chapterTitle: title, chapterIndex, novelId, signal })
        ensureCurrent()
        await novels.saveChapterSummary(novelId, chapterId, content, summary, metadata.summary, 'ai', ensureCurrent)
        // 总结会影响审校时选用的人物资料。
        const updated = readSource()
        if (updated.status !== source.status) throw new Error(completionChanged)
        source = updated
        const open = [...editors].filter(editor => !editor.session.loading.value)
        if (metadata.title && metadata.title !== title && open.length) {
          title = metadata.title
          for (const editor of open) editor.session.title.value = title
          if (!await open[0].session.saveNow()) throw new Error('标题尚未保存。')
          source = readSource()
        }
      }
      if (begin('ending', plan.ending)) await checkEnding(key, model, signal, editors, ensureCurrent)
      let current = ensureCurrent()
      let review = workflow(current)
      if (begin('review', !review.reviewCurrent)) {
        await runReviewChapter({ signal, ensureCurrent })
        // 审校没通过会把定稿的章改回写作中，这是审校自己改的，要接着说清没通过的原因。
        const reviewed = readSource()
        if (reviewed.contextVersion !== source.contextVersion) throw new Error(completionChanged)
        source = current = reviewed
        review = workflow(current)
      }
      const reviewGate = review.gate.find(item => item.key === 'review')!
      if (reviewGate.state !== 'ok') throw new Error(reviewGate.detail)

      const analyze = pending || needsAnalysis(current.chapter)
      begin('changes', analyze && !pending)
      // 正文改回以前提取过的样子时不用再提取，但之前核对的内容也要重新接上。
      if (!pending) {
        run.carried = await workspace.carryConfirmedStoryChanges(novelId, chapterId, signal, ensureCurrent)
        current = readSource()
        if (current.status !== source.status) throw new Error(completionChanged)
        source = current
      }
      const analysisBaseline = captureChapterAnalysisBaseline(current.novel, current.chapter, workspace.getCanonMutations(novelId))
      if (analyze) {
        const analyzed = await analysis.analyzeChapterStructure(model, { target: { novelId, chapterId }, signal,
          ensureCurrent, onSaving: () => begin('save') })
        ensureCurrent()
        if (!analyzed) throw new Error('章节分析未返回完整结果，请重试。')
      }
      begin('save')
      await syncSemanticIndexForNovel(() => {
        const book = novels.getNovel(novelId)
        if (!book) throw new Error(completionChanged)
        return { novel: book, knowledgeBases: knowledge.knowledgeBases, storyMemories: workspace.getStoryMemories(novelId) }
      }, config.embedding).catch(cause => {
        // 其他章节自动保存会使全书索引过期，本章仍按原来的依据核对。
        if (!(cause instanceof SemanticSourceChangedError)) throw cause
      })
      const { contextVersion } = ensureCurrent()
      const completion = await workspace.completeChapter(novelId, { chapterId, content,
        reviewVersion: buildChapterReviewSourceVersion(content, contextVersion), analysisComplete: true, analysisBaseline }, signal, ensureCurrent)
      run.pending = completion.pending
      let message = `本章已完成，还有 ${run.pending} 条故事变化候选待处理。`
      if (!run.pending) {
        const queued = enqueueBackgroundChecks(novelId, chapterId, content, model)
        message = queued.failed
          ? '本章已完成，但部分后台检查未能启动。'
          : queued.count ? '本章已完成，后台检查已排队。' : '本章已完成。'
      }
      if (run.carried) message = message.slice(0, -1) + `，另有 ${run.carried} 条沿用之前的核对。`
      for (const editor of editors) {
        editor.statusText.value = message
        editor.session.markChanged()
      }
      run.status = 'done'
    } catch (cause) {
      if (!signal.aborted) {
        run.error = cause instanceof Error ? cause.message : String(cause)
        run.status = 'failed'
        for (const editor of editors) editor.error.value = run.error
      }
      throw cause
    } finally {
      finish()
    }
  }

  function enqueueBackgroundTask(chapterId: string, name: string, run: () => Promise<void>): boolean {
    const task: ChapterBackgroundTask = { id: crypto.randomUUID(), chapterId, name, status: 'pending', error: '' }
    backgroundTasks.value = [...backgroundTasks.value, task].slice(-30)
    const update = (status: BackgroundTaskStatus, error = '') => {
      backgroundTasks.value = backgroundTasks.value.map(item => item.id === task.id ? { ...item, status, error } : item)
    }
    try {
      chapterBackgroundQueue.enqueue(name, async () => {
        update('running')
        try {
          await run()
          update('completed')
        } catch (cause) {
          update('failed', cause instanceof Error ? cause.message : String(cause))
          throw cause
        }
      })
      return true
    } catch (cause) {
      update('failed', cause instanceof Error ? cause.message : String(cause))
      return false
    }
  }

  function enqueueBackgroundChecks(novelId: string, chapterId: string, content: string, model: ModelConfig) {
    const policy = getAiWorkflowPolicy(config.aiWorkflowMode)
    if (!policy.runExtendedBackgroundChecks) return { count: 0, failed: false }
    let count = 0, failed = false
    if (content.length > 200) {
      const queued = enqueueBackgroundTask(chapterId, '违禁词审查', async () => {
        let report = ''
        const result = await callAI({ model, skillTask: 'review', messages: buildBannedWordsCheckPrompt(content), stream: true,
          taskName: '章节后台违禁词审查', onChunk: chunk => { report += chunk } })
        if (result.content && !report) report = result.content
        const current = novels.getNovel(novelId)?.chapters.find(item => item.id === chapterId)
        if (!current || current.content !== content) throw new Error('章节正文已变化，放弃保存后台违禁审查结果。')
        novels.updateChapter(novelId, chapterId, { bannedReview: report })
        await novels.saveNovelNow(novelId)
      })
      if (queued) count++
      else failed = true
    }
    const novel = novels.getNovel(novelId)
    if (novel && (novel.storyArcs?.length || 0) + (novel.eventLog?.length || 0) + (novel.chapterPlans?.length || 0) > 0) {
      const queued = enqueueBackgroundTask(chapterId, '故事状态提案', async () => {
        await storyStateScans.scan(novelId, chapterId, model, { expectedContent: content })
      })
      if (queued) count++
      else failed = true
    }
    return { count, failed }
  }

  async function reviewChapter() {
    return runReviewChapter()
  }

  async function finalizeChapter() {
    const { novel, chapter } = requireChapter()
    if (!session.saved.value) await session.saveNow()
    if (session.workflow.value?.primary !== 'finalize') throw new Error('当前章节尚未满足定稿门槛。')
    await workspace.finalizeChapter(novel.id, chapter.id, session.reviewSourceVersion.value, new Date().toISOString())
    statusText.value = '本章已定稿。'
    session.markChanged()
  }

  async function prepareDecision<T extends CandidateChange | ReviewFinding>(record: T, version = session.reviewSourceVersion.value) {
    const expectedRecord = JSON.parse(JSON.stringify(record)) as T
    if (!await session.saveNow()) throw new Error('正文尚未保存，本次决定未提交。')
    if (session.reviewSourceVersion.value !== version) throw new Error('正文或审校依据已经变化，请重新核对后确认。')
    return { expectedRecord, expectedSourceVersionId: version }
  }
  async function acceptCandidate(candidate: CandidateChange, editedValue?: string, authorNote?: string,
    characterMemoryDecision?: CharacterMemoryAuthorDecision, version?: string) {
    const { novel } = requireChapter()
    const expected = await prepareDecision(candidate, version)
    const chapters = () => novels.getNovel(novel.id)?.chapters || []
    const before = new Map(chapters().filter(row => row.contentReviewSignature).map(row => [row.id, row.status]))
    await workspace.acceptStoryCandidate(novel.id, candidate.id, new Date().toISOString(), editedValue,
      { ...expected, authorNote, characterMemoryDecision })
    const outdated = chapters().filter(row => before.has(row.id) && !row.contentReviewSignature)
    const finalized = outdated.filter(row => row.status === 'finalized')
    const required = outdated.filter(row => row.status !== 'finalized'
      && !(row.status === 'writing' && FINISHED_STATUSES.includes(before.get(row.id)!)))
    statusText.value = '故事变化候选已采纳入典。'
      + (finalized.length ? `${chapterNumbers(finalized)}用到了它，定稿不变，可以重审。` : '')
      + (required.length ? `${chapterNumbers(required)}用到了它，需要重新审校。` : '')
    session.markChanged()
  }
  async function rejectCandidate(candidate: CandidateChange, note?: string) {
    const { novel } = requireChapter()
    const expected = await prepareDecision(candidate)
    await workspace.rejectStoryCandidate(novel.id, candidate.id, new Date().toISOString(), { ...expected, authorNote: note })
    statusText.value = '故事变化候选已驳回。'
    session.markChanged()
  }
  async function deferCandidate(candidate: CandidateChange, note?: string) {
    const { novel } = requireChapter()
    const expected = await prepareDecision(candidate)
    await workspace.deferStoryCandidate(novel.id, candidate.id, new Date().toISOString(), { ...expected, authorNote: note })
    statusText.value = '故事变化候选已收起，仍可稍后处理。'
    session.markChanged()
  }
  async function resolveFinding(finding: ReviewFinding, status: 'accepted' | 'intentional' | 'deferred', note?: string) {
    const { novel } = requireChapter()
    const expected = await prepareDecision(finding)
    await workspace.resolveStoryReviewFinding(novel.id, finding.id, status, new Date().toISOString(), { ...expected, authorNote: note })
    session.markChanged()
  }
  async function reopenFinding(finding: ReviewFinding) {
    const { novel } = requireChapter()
    const expected = await prepareDecision(finding)
    await workspace.reopenStoryReviewFinding(novel.id, finding.id, new Date().toISOString(), expected)
    session.markChanged()
  }

  return { reviewRun, reviewBusy, selectionBusy, completionRun, completeBusy, stopCompletion, endingIssue, statusText, error, reviewReport, reviewCoverage, lastSelection, backgroundTasks,
    currentMarks, generateSelection, reviewChapter, completeChapter, finalizeChapter, acceptCandidate, rejectCandidate,
    deferCandidate, resolveFinding, reopenFinding, findingBatch, generateFindingBatch, stopFindingBatch, discardFindingBatch, acceptFindingBatch }
}
