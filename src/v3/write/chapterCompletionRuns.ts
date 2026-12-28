import { reactive } from 'vue'
import type { Chapter } from '@/types/novel'
import { registerWindowCloseGuard } from '@/services/windowClose'
import { chapterReviewRunKey } from './chapterReviewRuns'

/** 依次是：写总结、检查结尾、全章审校、提取故事变化、保存。 */
export type ChapterCompletionStep = 'summary' | 'ending' | 'review' | 'changes' | 'save'

export interface ChapterCompletionRun {
  novelId: string
  chapterId: string
  status: 'running' | 'done' | 'failed' | 'stopped'
  steps: ChapterCompletionStep[]
  step: ChapterCompletionStep
  startedAt: number
  stepStartedAt: number
  error: string
  pending: number
  carried: number
}

export const chapterCompletionRuns: Map<string, ChapterCompletionRun> = reactive(new Map<string, ChapterCompletionRun>())
const active = new Map<string, { run: ChapterCompletionRun; controller: AbortController; chapterNumber: number }>()
// 关软件时提醒：后台还有章节没做完。
registerWindowCloseGuard(() => active.size ? { completing: [...active.values()].map(task => `第 ${task.chapterNumber} 章`).join('、') } : {})

export function startChapterCompletion(novelId: string, chapter: Chapter, steps: ChapterCompletionStep[]) {
  const current = active.get(novelId)
  if (current) {
    if (current.run.chapterId === chapter.id) throw new Error('本章正在完成，请稍候。')
    throw new Error(`第 ${current.chapterNumber} 章还在完成，等它做完或停下来再完成这一章。`)
  }
  const startedAt = Date.now()
  const run = reactive<ChapterCompletionRun>({ novelId, chapterId: chapter.id, status: 'running',
    steps, step: steps[0], startedAt, stepStartedAt: startedAt, error: '', pending: 0, carried: 0 })
  const controller = new AbortController()
  active.set(novelId, { run, controller, chapterNumber: chapter.chapterIndex + 1 })
  chapterCompletionRuns.set(chapterReviewRunKey(novelId, chapter.id), run)
  function finish() {
    if (active.get(novelId)?.run === run) active.delete(novelId)
  }
  return { run, signal: controller.signal, finish }
}

export function stopChapterCompletion(novelId: string, chapterId: string): void {
  const task = active.get(novelId)
  if (!task || task.run.status !== 'running' || task.run.chapterId !== chapterId || task.run.step === 'save') return
  active.delete(novelId)
  task.run.status = 'stopped'
  task.controller.abort()
}
