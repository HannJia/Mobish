import { reactive } from 'vue'
import type { StoredReviewCoverage } from '@/services/chapterReviewCoverage'

export interface ChapterReviewRun {
  status: 'running' | 'done' | 'failed' | 'stopped'
  startedAt: number
  report: string
  coverage?: StoredReviewCoverage
  progress: string
  error: string
}

export const chapterReviewRuns: Map<string, ChapterReviewRun> = reactive(new Map<string, ChapterReviewRun>())

export function chapterReviewRunKey(novelId: string, chapterId: string): string {
  return JSON.stringify([novelId, chapterId])
}
