import type { ChapterDeletionPreview, ChapterNumberRange, ChapterRestorePreview } from '@/services/chapterDeletionTransactions'
import { chapterTitleForDisplay } from '@/v3/write/chapterNumber'

function range([first, last]: ChapterNumberRange): string {
  return first === last ? `第 ${first} 章` : `第 ${first}–${last} 章`
}

/** 删除确认框正文：删了什么、哪些细纲跟着前移、哪些需要作者核对。 */
export function chapterDeletionContent(preview: ChapterDeletionPreview, chapterLabel: string): string {
  const words = preview.deleted.reduce((sum, chapter) => sum + chapter.wordCount, 0)
  const lines = [preview.kind === 'all'
    ? `清空全部 ${preview.deleted.length} 个章节（共 ${words.toLocaleString()} 字）？正文会移到「已删除章节」保留。已写好的细纲和规划保持原来的章号，留作后续章节的计划。`
    : `删除「${chapterLabel}」（${words.toLocaleString()} 字）？正文会移到「已删除章节」保留。`]
  const outlined = preview.deleted.find(chapter => chapter.hasOutline)
  if (outlined && preview.kind === 'middle') lines.push('这一章的细纲会一起归档。')
  if (outlined && preview.kind === 'tail') lines.push(`这一章的细纲保留，之后新写的第 ${outlined.number} 章仍按它来写。`)
  if (preview.movedOutlineChapterCount) {
    lines.push(`后面 ${preview.movedOutlineChapterCount} 章的细纲跟着正文前移：${preview.outlineMoves.map(move => `${range(move.before)} → ${range(move.after)}`).join('；')}。`)
  } else if (preview.kind === 'tail') lines.push('这是最后一章，其他章节和细纲的章号都不变。')
  for (const plan of preview.changedRangePlans) {
    lines.push(`跨章规划「${plan.title}」：${range(plan.before)} → ${plan.after ? range(plan.after) : '只剩被删的章节，一起归档'}。`)
  }
  if (preview.reviewItems.length) lines.push('删除后请核对：\n' + preview.reviewItems.map(item => '· ' + item).join('\n'))
  return lines.join('\n')
}

/** 恢复确认框正文：恢复成第几章、哪些细纲跟着后移、原来的细纲怎么办、哪些需要作者核对。 */
export function chapterRestoreContent(preview: ChapterRestorePreview): string {
  const { chapter } = preview
  const lines = [`把「${chapterTitleForDisplay(chapter.title, chapter.number - 1)}」（${chapter.wordCount.toLocaleString()} 字）恢复为第 ${chapter.number} 章？`]
  if (preview.kind === 'tail') lines.push('放在最后，其他章节和细纲的章号都不变。')
  else lines.push(`原来的第 ${chapter.number} 章及后面的章节顺延一章。`)
  if (preview.movedOutlineChapterCount) {
    lines.push(`后面 ${preview.movedOutlineChapterCount} 章的细纲跟着正文后移：${preview.outlineMoves.map(move => `${range(move.before)} → ${range(move.after)}`).join('；')}。`)
  }
  for (const plan of preview.changedRangePlans) lines.push(`跨章规划「${plan.title}」：${range(plan.before)} → ${range(plan.after)}。`)
  if (preview.outline === 'restored') lines.push('这一章的细纲会一起恢复。')
  lines.push('恢复后这一章要重新审校。')
  if (preview.reviewItems.length) lines.push('恢复后请核对：\n' + preview.reviewItems.map(item => '· ' + item).join('\n'))
  return lines.join('\n')
}
