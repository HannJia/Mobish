import type { ChapterRevision, Novel } from '@/types/novel'
import type { StoryImpactReport } from '@/types/storyImpact'

/** 采纳这份修订后，审校依据跟着变化的后续章节。没有采纳或没留下影响记录时返回 undefined。 */
export function chaptersAfterRevision(novel: Novel, reports: StoryImpactReport[], revision: Pick<ChapterRevision, 'id' | 'chapterId'>) {
  const report = reports.find(item => item.id.startsWith('impact:revision:' + revision.id + ':'))
  const own = novel.chapters.find(chapter => chapter.id === revision.chapterId)
  if (!report || !own) return
  const affected = new Set(report.reviewChapterIds)
  return novel.chapters.filter(chapter => affected.has(chapter.id) && chapter.chapterIndex > own.chapterIndex)
    .sort((a, b) => a.chapterIndex - b.chapterIndex)
}
