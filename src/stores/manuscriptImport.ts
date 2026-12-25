import { defineStore } from 'pinia'
import { ref } from 'vue'
import { canReserve } from '@/services/runRecord'
import { callAI, type ChatCompletionResult, type ChatMessage } from '@/services/ai'
import { safeAiErrorMessage } from '@/services/aiDiagnostics'
import { storyMemorySourceFingerprint } from '@/services/aiRunRequestValidation'
import { breakdownRequestEstimate, breakdownUsage, EMPTY_BREAKDOWN_USAGE } from '@/services/bookBreakdownAnalysis'
import { estimateFullImport, fullImportMaxTokens, planFullImport, runnableUnits } from '@/services/manuscriptFullImport'
import type { FullImportJob, FullImportOptions, FullImportUnit, ImportFacts, OutlinePart, VolumeOutlinePart } from '@/services/manuscriptFullImport'
import { buildImportCandidates, buildImportDrafts, draftField, extractMessages, mergeMessages, outlineMessages, parseExtract, parseMerge, parseOutline } from '@/services/manuscriptFullImportAnalysis'
import { loadFullImportJobs, saveFullImportJob } from '@/services/manuscriptFullImportStorage'
import { loadImportJobs, saveImportJob } from '@/services/manuscriptImportStorage'
import { recordRequestOverhead, requestOverhead } from '@/services/requestOverhead'
import { parseImportSummary, planImportChapter, type ImportEstimate, type ImportJob, type ImportJobStatus, type ImportUnit } from '@/services/manuscriptImportTask'
import type { Chapter, Novel } from '@/types/novel'
import { useConfigStore, type ModelConfig } from './config'
import { useNovelStore } from './novel'
import { useReconstructionWorkspaceStore } from './reconstructionWorkspace'

interface ImportRun {
  controller: AbortController
  reserved: number
  wake?: () => void
}

type ScheduledJob = Pick<ImportJob, 'id' | 'effectiveConcurrency' | 'usedTokens' | 'pauseReason'>
type ScheduledUnit = Pick<ImportUnit, 'status' | 'error' | 'usage'>
type StopStatus = 'done' | 'paused' | 'budget'

interface PlannedImportUnit {
  reserved: number
  process(): Promise<void>
}

interface ImportSchedule<Unit extends ScheduledUnit> {
  next(): Unit | undefined
  plan(unit: Unit): PlannedImportUnit | undefined
  budget(): number
  checkpoint(): void | Promise<void>
  stop(status: StopStatus, reason?: string): void | Promise<void>
}

const NO_MODEL = '请先配置审查或写作模型'

function skipReason(chapter: Chapter | undefined, unit: ImportUnit): string | undefined {
  if (!chapter) return '章节已删除，未写入摘要'
  if (chapter.summary !== '') return '已有摘要，未覆盖'
  if (storyMemorySourceFingerprint(chapter.content) !== unit.baseContentVersion) return '正文已修改，未写入摘要'
}

export const useManuscriptImportStore = defineStore('manuscriptImport', () => {
  const novels = useNovelStore()
  const config = useConfigStore()
  const jobs = ref<ImportJob[]>([])
  const fullJobs = ref<FullImportJob[]>([])
  const runs = new Map<string, ImportRun>()
  const retryAt = new Map<string, number>()
  let loaded = false
  let fullLoad: Promise<void> | undefined

  const jobForNovel = (novelId: string) => jobs.value.find(job => job.novelId === novelId)
  const byId = (jobId: string) => jobs.value.find(job => job.id === jobId)!
  const fullJobFor = (summaryJobId: string) => fullJobs.value.find(job => job.summaryJobId === summaryJobId)
  const fullById = (jobId: string) => fullJobs.value.find(job => job.id === jobId)!
  const getChapter = (novelId: string, chapterId: string) => novels.getNovel(novelId)?.chapters.find(chapter => chapter.id === chapterId)
  const getModel = () => config.getModelForTask('review') || config.getModelForTask('writing')

  function persist(job: ImportJob) {
    job.updatedAt = new Date().toISOString()
    saveImportJob(job)
  }

  function setStatus(job: ImportJob, status: ImportJobStatus, pauseReason?: string) {
    job.status = status
    job.pauseReason = pauseReason
    persist(job)
  }

  function load() {
    if (loaded) return
    const saved = loadImportJobs()
    for (const job of saved) {
      if (job.status !== 'running') continue
      for (const unit of job.units) if (unit.status === 'running') unit.status = 'pending'
      setStatus(job, 'paused', '软件重开后已暂停，点「继续」接着处理')
    }
    jobs.value = saved
    loaded = true
  }

  function estimate(novelId: string, concurrency: ImportJob['concurrency']): ImportEstimate {
    const model = getModel()
    if (!model) throw new Error(NO_MODEL)
    const chapterIds = jobForNovel(novelId)?.units.map(unit => unit.chapterId)
      ?? novels.getNovel(novelId)!.chapters.filter(chapter => chapter.status === 'completed').map(chapter => chapter.id)
    const overhead = requestOverhead(model.id)
    const result: ImportEstimate = { chapters: chapterIds.length, sendChars: 0, requests: 0, inputTokens: 0, outputTokens: 0, minutes: [0, 0], requestOverhead: overhead }
    for (const id of chapterIds) {
      const chapter = getChapter(novelId, id)
      if (!chapter) continue
      for (const request of planImportChapter(chapter.content, model).requests) {
        result.requests++
        result.sendChars += request.sendChars
        result.inputTokens += request.estimate.input + overhead
        result.outputTokens += request.estimate.output
      }
    }
    result.minutes = [Math.ceil(result.requests / (3 * concurrency)), Math.ceil(result.requests / concurrency)]
    return result
  }

  function createJob(novelId: string, input: Pick<ImportJob, 'concurrency' | 'budgetTokens' | 'source'> & { chapterIds: string[] }): ImportJob {
    load()
    const { concurrency, budgetTokens, source, chapterIds } = input
    const now = new Date().toISOString()
    const job: ImportJob = {
      id: crypto.randomUUID(), novelId, createdAt: now, updatedAt: now, source: { ...source },
      status: 'ready', concurrency, effectiveConcurrency: concurrency, budgetTokens, usedTokens: 0,
      units: chapterIds.map(chapterId => ({ chapterId, status: 'pending',
        baseContentVersion: storyMemorySourceFingerprint(getChapter(novelId, chapterId)!.content) })),
    }
    saveImportJob(job)
    jobs.value.unshift(job)
    return jobs.value[0]
  }

  function setBudgetTokens(jobId: string, budgetTokens: number) {
    const job = byId(jobId)
    job.budgetTokens = budgetTokens
    persist(job)
  }

  async function runRequest(job: ScheduledJob, unit: ScheduledUnit, model: ModelConfig, run: ImportRun,
    request: { messages: ChatMessage[]; maxTokens: number; taskName: string; reserved: number },
    accept: (result: ChatCompletionResult) => void, checkpoint: () => void | Promise<void>) {
    const { signal } = run.controller
    const sentSerial = job.effectiveConcurrency === 1
    let result: ChatCompletionResult | undefined
    let limited = false
    try {
      result = await callAI({ model, messages: request.messages, maxTokens: request.maxTokens, signal,
        taskName: request.taskName, stream: true, onChunk: () => {},
        noAutomaticRetry: true, disableThinking: true,
        // Capture usage even when callAI rejects a received response after decoding.
        requestLifecycle: {
          async beforeRequest() {},
          async afterRequest(outcome) { result = outcome.result },
        },
      })
      if (!signal.aborted) accept(result)
    } catch (error) {
      if (signal.aborted) return
      const http = error as { status?: number; retryAfterSeconds?: number } | undefined
      limited = http?.status === 429
      if (limited) {
        unit.status = 'pending'
        if (sentSerial) job.pauseReason = '模型服务限流，稍后点「继续」'
        else {
          job.effectiveConcurrency = 1
          const until = Date.now() + (http!.retryAfterSeconds ?? 30) * 1000
          retryAt.set(job.id, Math.max(retryAt.get(job.id) ?? 0, until))
        }
      } else {
        unit.status = 'failed'
        unit.error = safeAiErrorMessage(error, [model.apiKey.trim()])
      }
    } finally {
      run.reserved -= request.reserved
      if (!signal.aborted) {
        if (!limited || result?.usage) {
          const estimate = breakdownRequestEstimate(request.messages, request.maxTokens)
          const usage = breakdownUsage(result, estimate)
          if (!usage.estimated) recordRequestOverhead(model.id, estimate.input, usage.input)
          const previous = unit.usage ?? EMPTY_BREAKDOWN_USAGE
          unit.usage = { input: previous.input + usage.input, output: previous.output + usage.output,
            estimated: previous.estimated || usage.estimated }
          job.usedTokens += usage.charged
        }
        await checkpoint()
      }
    }
  }

  async function processUnit(job: ImportJob, unit: ImportUnit, chapter: Chapter, model: ModelConfig,
    plan: ReturnType<typeof planImportChapter>, overhead: number, run: ImportRun) {
    const { signal } = run.controller
    const { content: expectedContent, chapterIndex } = chapter
    let remaining = plan.reserved + overhead * plan.requests.length
    try {
      const outputs: string[] = []
      for (const request of plan.requests) {
        if (signal.aborted) return
        const messages = request.messages(outputs)
        const reserved = request.estimate.charged + overhead
        remaining -= reserved
        // Checkpoint charges before the next request. A resumed chapter starts at its first block.
        await runRequest(job, unit, model, run, {
          messages, maxTokens: plan.maxTokens, taskName: `导入摘要：第${chapterIndex + 1}章`, reserved,
        }, result => { outputs.push(parseImportSummary(result, plan.limit)) }, () => persist(job))
        if (signal.aborted) return
        if (unit.status !== 'running') return
      }

      let reason = skipReason(getChapter(job.novelId, unit.chapterId), unit)
      if (!reason) {
        try {
          await novels.saveChapterSummary(job.novelId, unit.chapterId, expectedContent, '', outputs[outputs.length - 1], 'ai')
        } catch (error) {
          if (signal.aborted) return
          reason = skipReason(getChapter(job.novelId, unit.chapterId), unit)
          if (!reason) {
            unit.status = 'failed'
            unit.error = safeAiErrorMessage(error, [model.apiKey.trim()])
            persist(job)
            return
          }
        }
      }
      if (signal.aborted) return
      unit.status = reason ? 'skipped' : 'done'
      unit.error = reason
      persist(job)
    } finally {
      run.reserved -= remaining
    }
  }

  async function execute<Unit extends ScheduledUnit>(job: ScheduledJob, run: ImportRun, schedule: ImportSchedule<Unit>) {
    const active = new Set<Promise<void>>()
    while (!run.controller.signal.aborted) {
      const unit = schedule.next()
      const wait = (retryAt.get(job.id) ?? 0) - Date.now()
      if (active.size > 0 && (!unit || job.pauseReason || wait > 0 || active.size >= job.effectiveConcurrency)) {
        await Promise.race(active)
        continue
      }
      if (!unit) return schedule.stop('done')
      if (job.pauseReason) return schedule.stop('paused', job.pauseReason)
      if (wait > 0) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, Math.min(wait, 2_147_483_647))
          run.wake = () => { clearTimeout(timer); resolve() }
        })
        run.wake = undefined
        continue
      }
      retryAt.delete(job.id)
      const plan = schedule.plan(unit)
      if (!plan) {
        await schedule.checkpoint()
        continue
      }
      if (!canReserve({ tokens: job.usedTokens + run.reserved, tokenLimit: schedule.budget() }, plan.reserved)) {
        // Let admitted requests settle before deciding that their reserved tokens have been spent.
        if (!active.size) return schedule.stop('budget', '已用到设定的 Token 上限')
        await Promise.race(active)
        continue
      }
      run.reserved += plan.reserved
      unit.status = 'running'
      unit.error = undefined
      const saved = schedule.checkpoint()
      const processing = saved ? saved.then(plan.process) : plan.process()
      const work = processing.finally(() => { active.delete(work) })
      active.add(work)
    }
  }

  function summarySchedule(job: ImportJob, model: ModelConfig, run: ImportRun): ImportSchedule<ImportUnit> {
    return {
      next: () => job.units.find(unit => unit.status === 'pending'),
      budget: () => job.budgetTokens,
      checkpoint: () => persist(job),
      stop: (status, reason) => setStatus(job, status, reason),
      plan(unit) {
        const chapter = getChapter(job.novelId, unit.chapterId)
        const reason = skipReason(chapter, unit)
        if (reason) {
          unit.status = 'skipped'
          unit.error = reason
          return
        }
        let plan: ReturnType<typeof planImportChapter>
        try { plan = planImportChapter(chapter!.content, model) } catch (error) {
          unit.status = 'failed'
          unit.error = safeAiErrorMessage(error)
          return
        }
        const overhead = requestOverhead(model.id)
        return { reserved: plan.reserved + overhead * plan.requests.length, process: () => processUnit(job, unit, chapter!, model, plan, overhead, run) }
      },
    }
  }

  async function start(jobId: string): Promise<void> {
    const job = byId(jobId)
    if (job.status === 'done' || runs.has(jobId)) return
    const model = getModel()
    if (!model) return setStatus(job, 'failed', NO_MODEL)
    const run: ImportRun = { controller: new AbortController(), reserved: 0 }
    setStatus(job, 'running')
    runs.set(jobId, run)
    try { await execute(job, run, summarySchedule(job, { ...model }, run)) } finally {
      run.controller.abort()
      runs.delete(jobId)
    }
  }

  async function retryFailedSummaries(jobId: string): Promise<void> {
    const job = byId(jobId)
    if (job.status !== 'done' || runs.has(jobId) || !getModel()) return
    const failed = job.units.filter(unit => unit.status === 'failed')
    if (!failed.length) return
    for (const unit of failed) {
      unit.status = 'pending'
      unit.error = undefined
    }
    setStatus(job, 'paused')
    await start(jobId)
  }

  function pause(jobId: string) {
    const run = runs.get(jobId)
    if (!run) return
    const job = byId(jobId)
    job.pauseReason ??= '已暂停，点「继续」接着处理'
    persist(job)
    run.wake?.()
  }

  function persistFull(job: FullImportJob) {
    job.updatedAt = new Date().toISOString()
    return saveFullImportJob(job)
  }

  function setFullStatus(job: FullImportJob, status: FullImportJob['status'], pauseReason?: string) {
    job.status = status
    job.pauseReason = pauseReason
    return persistFull(job)
  }

  function loadFull(): Promise<void> {
    return fullLoad ??= (async () => {
      const saved = await loadFullImportJobs()
      for (const job of saved) {
        if (job.status !== 'running') continue
        for (const unit of job.units) if (unit.status === 'running') unit.status = 'pending'
        await setFullStatus(job, 'paused', '软件重开后已暂停，点「继续」接着处理')
      }
      fullJobs.value = saved
    })().catch(error => {
      fullLoad = undefined
      throw error
    })
  }

  function fullSource(summaryJobId: string) {
    const summary = byId(summaryJobId)
    const novel = novels.getNovel(summary.novelId)!
    const chapters = new Map(novel.chapters.map(chapter => [chapter.id, chapter]))
    const chapterIds = summary.units.map(unit => unit.chapterId).filter(id => chapters.has(id))
    return { novel, chapters, chapterIds }
  }

  function estimateFull(summaryJobId: string, options: FullImportOptions) {
    const model = getModel()
    if (!model) throw new Error(NO_MODEL)
    const { novel, chapters, chapterIds } = fullSource(summaryJobId)
    const units = planFullImport(novel, chapterIds, options, model)
    const estimate = estimateFullImport(novel, units, model, options.concurrency, options.items)
    const overhead = requestOverhead(model.id)
    estimate.inputTokens += overhead * units.length
    const missingSummaries = options.items.includes('outline')
      ? chapterIds.filter(id => !chapters.get(id)!.summary.trim()).length : 0
    return { ...estimate, missingSummaries, units, requestOverhead: overhead }
  }

  async function createFull(summaryJobId: string, options: FullImportOptions, units: FullImportUnit[]): Promise<FullImportJob> {
    await loadFull()
    const { novel, chapterIds } = fullSource(summaryJobId)
    const previous = fullJobFor(summaryJobId)
    const now = new Date().toISOString()
    const job: FullImportJob = {
      id: crypto.randomUUID(), novelId: novel.id, summaryJobId,
      createdAt: now, updatedAt: now, options: { ...options, items: [...options.items] },
      status: 'ready', effectiveConcurrency: options.concurrency, usedTokens: 0,
      chapterIds, units: units.map(unit => ({ ...unit })),
      unverified: 0, drafts: [], publishedCandidateIds: [],
    }
    if (previous) cancelRun(previous.id)
    await saveFullImportJob(job, previous?.id)
    fullJobs.value = [job, ...fullJobs.value.filter(item => item.summaryJobId !== summaryJobId)]
    return fullJobs.value[0]
  }

  function volumeForUnit(novel: Novel, unit: FullImportUnit) {
    const index = Number(unit.id.split(':')[1])
    return index === -1 ? { id: '-1', title: '未分卷' } : novel.volumes.find(volume => volume.volumeIndex === index)!
  }

  function planFullUnit(job: FullImportJob, unit: FullImportUnit, model: ModelConfig, run: ImportRun): PlannedImportUnit | undefined {
    const novel = novels.getNovel(job.novelId)!
    const { items } = job.options
    let messages: ChatMessage[]
    let accept: (result: ChatCompletionResult) => void
    if (unit.step === 'extract') {
      const chapter = getChapter(job.novelId, unit.chapterIds[0])
      if (!chapter || storyMemorySourceFingerprint(chapter.content) !== unit.baseContentVersion) {
        unit.status = 'skipped'
        unit.error = chapter ? '正文已修改，未读取' : '章节已删除'
        return
      }
      const { start, end } = unit.range!
      messages = extractMessages(chapter, chapter.content.slice(start, end), items)
      accept = result => {
        const { facts, unverified } = parseExtract(result, chapter, items, unit.id)
        unit.output = facts
        job.unverified += unverified
      }
    } else {
      const children = unit.dependsOn.map(id => job.units.find(child => child.id === id)!)
        .filter(child => child.status === 'done')
      if (unit.step === 'merge') {
        const parts = children.map(child => child.output as ImportFacts)
        messages = mergeMessages(parts, items)
        accept = result => { unit.output = parseMerge(result, parts, items) }
      } else {
        const { step } = unit
        messages = unit.dependsOn.length
          ? outlineMessages({ step, parts: children.map(child => ({
            title: volumeForUnit(novel, child).title, part: child.output as VolumeOutlinePart,
          })) })
          : outlineMessages({ step: 'volume', chapters: novel.chapters.filter(chapter =>
            unit.chapterIds.includes(chapter.id) && chapter.summary.trim()).sort((a, b) => a.chapterIndex - b.chapterIndex) })
        accept = result => { unit.output = parseOutline(result, step) }
      }
    }
    const maxTokens = fullImportMaxTokens(unit.step, model)
    const reserved = breakdownRequestEstimate(messages, maxTokens).charged + requestOverhead(model.id)
    return {
      reserved,
      async process() {
        if (run.controller.signal.aborted) return
        await runRequest(job, unit, model, run, { messages, maxTokens, reserved, taskName: `完整导入：${unit.id}` }, result => {
          accept(result)
          unit.status = 'done'
        }, () => persistFull(job))
      },
    }
  }

  async function finishFull(job: FullImportJob, signal: AbortSignal) {
    const novel = novels.getNovel(job.novelId)!
    const merged = new Set(job.units.filter(unit => unit.step === 'merge').flatMap(unit => unit.dependsOn))
    const facts = job.units.find(unit => unit.status === 'done' && (unit.step === 'extract' || unit.step === 'merge')
      && !merged.has(unit.id))?.output as ImportFacts | undefined
    const chapters = new Map(novel.chapters.map(chapter => [chapter.id, chapter]))
    const lastChapter = [...job.chapterIds].reverse().map(id => chapters.get(id)).find(chapter => chapter)
    if (facts && lastChapter && (job.options.items.includes('characters') || job.options.items.includes('foreshadowing'))) {
      const candidates = buildImportCandidates(novel, job.id, facts, job.options.items, lastChapter.chapterIndex + 1)
      const ids = await useReconstructionWorkspaceStore().publishImportCandidates(novel.id, candidates)
      if (signal.aborted) return
      job.publishedCandidateIds = ids
    }
    const combined = new Set(job.units.filter(unit => unit.step === 'volume').flatMap(unit => unit.dependsOn))
    const current = novels.getNovel(job.novelId)!
    const volumes = job.units.filter(unit => unit.step === 'volume' && unit.status === 'done' && !combined.has(unit.id))
      .map(unit => ({ volumeId: volumeForUnit(current, unit).id, part: unit.output as OutlinePart, chapterIds: unit.chapterIds }))
    const book = job.units.find(unit => unit.step === 'book' && unit.status === 'done')
    job.drafts = buildImportDrafts(current, facts, { volumes,
      book: book && { part: book.output as OutlinePart, chapterIds: book.chapterIds },
    }, job.options.items)
    await setFullStatus(job, 'done')
  }

  async function startFull(jobId: string): Promise<void> {
    const job = fullById(jobId)
    if (job.status === 'done' || runs.has(jobId)) return
    const model = getModel()
    if (!model) return setFullStatus(job, 'failed', NO_MODEL)
    const requestModel = { ...model }
    const run: ImportRun = { controller: new AbortController(), reserved: 0 }
    runs.set(jobId, run)
    try {
      await setFullStatus(job, 'running')
      await execute<FullImportUnit>(job, run, {
        next: () => runnableUnits(job)[0],
        plan: unit => planFullUnit(job, unit, requestModel, run),
        checkpoint: () => persistFull(job),
        budget: () => job.options.budgetTokens,
        stop: (status, reason) => status === 'done' ? finishFull(job, run.controller.signal) : setFullStatus(job, status, reason),
      })
    } finally {
      run.controller.abort()
      runs.delete(jobId)
    }
  }

  async function pauseFull(jobId: string): Promise<void> {
    const run = runs.get(jobId)
    if (!run) return
    const job = fullById(jobId)
    job.pauseReason ??= '已暂停，点「继续」接着处理'
    const saved = persistFull(job)
    run.wake?.()
    await saved
  }

  function setFullBudget(jobId: string, tokens: number) {
    const job = fullById(jobId)
    job.options.budgetTokens = tokens
    return persistFull(job)
  }

  async function applyFullDraft(jobId: string, draftId: string, value: string, overwrite = false): Promise<'applied' | 'conflict'> {
    const job = fullById(jobId)
    const draft = job.drafts.find(item => item.id === draftId)!
    // 作者看过「你改过这一项」的差异、确认覆盖时，以现在的内容作为比较基准。
    if (overwrite) draft.baseValue = draftField(novels.getNovel(job.novelId)!, draft.target)[0]
    const outcome = await useReconstructionWorkspaceStore().applyImportDraft(job.novelId, draft, value)
    if (outcome === 'applied') {
      draft.status = 'applied'
      await persistFull(job)
    }
    return outcome
  }

  function discardFullDraft(jobId: string, draftId: string) {
    const job = fullById(jobId)
    const draft = job.drafts.find(item => item.id === draftId)!
    draft.status = 'discarded'
    return persistFull(job)
  }

  function cancelRun(jobId: string) {
    const run = runs.get(jobId)
    run?.controller.abort()
    run?.wake?.()
    retryAt.delete(jobId)
  }

  function cancelForNovel(novelId: string) {
    for (const job of [...jobs.value, ...fullJobs.value]) if (job.novelId === novelId) cancelRun(job.id)
    jobs.value = jobs.value.filter(job => job.novelId !== novelId)
    fullJobs.value = fullJobs.value.filter(job => job.novelId !== novelId)
  }

  return { jobs, jobForNovel, estimate, createJob, start, pause, resume: start, retryFailedSummaries, load, setBudgetTokens, cancelForNovel,
    fullJobs, loadFull, fullJobFor, estimateFull, createFull, startFull, pauseFull, setFullBudget,
    applyFullDraft, discardFullDraft,
  }
})
