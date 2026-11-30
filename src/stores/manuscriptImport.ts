import { defineStore } from 'pinia'
import { ref } from 'vue'
import { callAI, type ChatCompletionResult } from '@/services/ai'
import { safeAiErrorMessage } from '@/services/aiDiagnostics'
import { storyMemorySourceFingerprint } from '@/services/aiRunRequestValidation'
import { breakdownRequestEstimate, breakdownUsage, EMPTY_BREAKDOWN_USAGE } from '@/services/bookBreakdownAnalysis'
import { loadImportJobs, saveImportJob } from '@/services/manuscriptImportStorage'
import { parseImportSummary, planImportChapter, type ImportEstimate, type ImportJob, type ImportJobStatus, type ImportUnit } from '@/services/manuscriptImportTask'
import type { Chapter } from '@/types/novel'
import { useConfigStore, type ModelConfig } from './config'
import { useNovelStore } from './novel'

interface ImportRun {
  controller: AbortController
  reserved: number
  wake?: () => void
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
  const runs = new Map<string, ImportRun>()
  const retryAt = new Map<string, number>()
  let loaded = false

  const jobForNovel = (novelId: string) => jobs.value.find(job => job.novelId === novelId)
  const byId = (jobId: string) => jobs.value.find(job => job.id === jobId)!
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
    const result: ImportEstimate = { chapters: chapterIds.length, sendChars: 0, requests: 0, inputTokens: 0, outputTokens: 0, minutes: [0, 0] }
    for (const id of chapterIds) {
      const chapter = getChapter(novelId, id)
      if (!chapter) continue
      for (const request of planImportChapter(chapter.content, model).requests) {
        result.requests++
        result.sendChars += request.sendChars
        result.inputTokens += request.estimate.input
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

  async function processUnit(job: ImportJob, unit: ImportUnit, chapter: Chapter, model: ModelConfig,
    plan: ReturnType<typeof planImportChapter>, run: ImportRun) {
    const { signal } = run.controller
    const { content: expectedContent, chapterIndex } = chapter
    let remaining = plan.reserved
    try {
      const outputs: string[] = []
      for (const request of plan.requests) {
        if (signal.aborted) return
        const messages = request.messages(outputs)
        const sentSerial = job.effectiveConcurrency === 1
        let result: ChatCompletionResult | undefined
        let limited = false
        try {
          result = await callAI({ model, messages, maxTokens: plan.maxTokens, signal,
            taskName: `导入摘要：第${chapterIndex + 1}章`, stream: true, onChunk: () => {},
            idleTimeoutMs: 60_000, noAutomaticRetry: true, disableThinking: true,
            // Capture usage even when callAI rejects a received response after decoding.
            requestLifecycle: {
              async beforeRequest() {},
              async afterRequest(outcome) { result = outcome.result },
            },
          })
          if (signal.aborted) return
          outputs.push(parseImportSummary(result, plan.limit))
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
          if (!signal.aborted) {
            run.reserved -= request.estimate.charged
            remaining -= request.estimate.charged
            if (!limited || result?.usage) {
              const usage = breakdownUsage(result, breakdownRequestEstimate(messages, plan.maxTokens))
              const previous = unit.usage ?? EMPTY_BREAKDOWN_USAGE
              unit.usage = { input: previous.input + usage.input, output: previous.output + usage.output,
                estimated: previous.estimated || usage.estimated }
              job.usedTokens += usage.charged
            }
            // Checkpoint charges before the next request. A resumed chapter starts at its first block.
            persist(job)
          }
        }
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

  async function execute(job: ImportJob, model: ModelConfig, run: ImportRun) {
    const active = new Set<Promise<void>>()
    while (!run.controller.signal.aborted) {
      const unit = job.units.find(item => item.status === 'pending')
      const wait = (retryAt.get(job.id) ?? 0) - Date.now()
      if (active.size > 0 && (!unit || job.pauseReason || wait > 0 || active.size >= job.effectiveConcurrency)) {
        await Promise.race(active)
        continue
      }
      if (!unit) return setStatus(job, 'done')
      if (job.pauseReason) return setStatus(job, 'paused', job.pauseReason)
      if (wait > 0) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, Math.min(wait, 2_147_483_647))
          run.wake = () => { clearTimeout(timer); resolve() }
        })
        run.wake = undefined
        continue
      }
      retryAt.delete(job.id)
      const chapter = getChapter(job.novelId, unit.chapterId)
      const reason = skipReason(chapter, unit)
      if (reason) {
        unit.status = 'skipped'
        unit.error = reason
        persist(job)
        continue
      }
      let plan: ReturnType<typeof planImportChapter>
      try { plan = planImportChapter(chapter!.content, model) } catch (error) {
        unit.status = 'failed'
        unit.error = safeAiErrorMessage(error)
        persist(job)
        continue
      }
      if (job.usedTokens + run.reserved + plan.reserved > job.budgetTokens) {
        // Let admitted requests settle before deciding that their reserved tokens have been spent.
        if (!active.size) return setStatus(job, 'budget', '已用到设定的 Token 上限')
        await Promise.race(active)
        continue
      }
      run.reserved += plan.reserved
      unit.status = 'running'
      unit.error = undefined
      persist(job)
      const work: Promise<void> = processUnit(job, unit, chapter!, model, plan, run).finally(() => { active.delete(work) })
      active.add(work)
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
    try { await execute(job, { ...model }, run) } finally {
      run.controller.abort()
      runs.delete(jobId)
    }
  }

  function pause(jobId: string) {
    const run = runs.get(jobId)
    if (!run) return
    const job = byId(jobId)
    job.pauseReason ??= '已暂停，点「继续」接着处理'
    persist(job)
    run.wake?.()
  }

  function cancelForNovel(novelId: string) {
    for (const job of jobs.value.filter(item => item.novelId === novelId)) {
      const run = runs.get(job.id)
      run?.controller.abort()
      run?.wake?.()
      retryAt.delete(job.id)
    }
    jobs.value = jobs.value.filter(job => job.novelId !== novelId)
  }

  return { jobs, jobForNovel, estimate, createJob, start, pause, resume: start, load, setBudgetTokens, cancelForNovel }
})
