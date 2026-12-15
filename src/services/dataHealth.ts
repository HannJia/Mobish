// 诊断包里的数据体检：只看内存里已有的作品和知识库结构，报告异常的种类和数量，不带任何正文或标题。
import type { Novel } from '@/types/novel'
import type { KnowledgeBase } from '@/types/knowledge'

export interface DataHealthIssue { label: string; count: number }
export interface DataHealth {
  issues: DataHealthIssue[]
  /** 帮助判断卡顿和容量问题的规模数字。 */
  scale: { totalChars: number; largestChapterChars: number; lockedChapters: number; archivedChapters: number; trashedNovels: number }
}

type HealthNovel = Pick<Novel, 'status' | 'volumes' | 'chapters' | 'characters' | 'knowledgeBaseIds'> & Partial<Pick<Novel, 'archivedChapters'>>
type HealthKnowledgeBase = Pick<KnowledgeBase, 'id' | 'entries'>

function duplicates(values: Array<string | number>) {
  const seen = new Set<string | number>()
  let count = 0
  for (const value of values) { if (seen.has(value)) count++; else seen.add(value) }
  return count
}

export function checkDataHealth(novels: HealthNovel[], knowledgeBases: HealthKnowledgeBase[], indexWarnings = 0): DataHealth {
  const knowledgeIds = new Set(knowledgeBases.map(kb => kb.id))
  const counts = new Map<string, number>()
  const add = (label: string, count: number) => { if (count) counts.set(label, (counts.get(label) ?? 0) + count) }
  let totalChars = 0, largestChapterChars = 0, lockedChapters = 0, archivedChapters = 0
  for (const novel of novels) {
    const volumes = new Set(novel.volumes.map(volume => volume.volumeIndex))
    add('同一部作品里章节编号重复', duplicates(novel.chapters.map(chapter => chapter.id)))
    add('同一部作品里章节序号重复', duplicates(novel.chapters.map(chapter => chapter.chapterIndex)))
    add('章节所属的卷不存在', novel.chapters.filter(chapter => chapter.volumeIndex >= 0 && !volumes.has(chapter.volumeIndex)).length)
    add('同一部作品里卷序号重复', duplicates(novel.volumes.map(volume => volume.volumeIndex)))
    add('同一部作品里人物编号重复', duplicates(novel.characters.map(character => character.id)))
    add('作品关联的知识库已不存在', novel.knowledgeBaseIds.filter(id => !knowledgeIds.has(id)).length)
    for (const chapter of novel.chapters) {
      totalChars += chapter.content.length
      largestChapterChars = Math.max(largestChapterChars, chapter.content.length)
      if (chapter.status === 'locked') lockedChapters++
    }
    archivedChapters += novel.archivedChapters?.length ?? 0
  }
  add('知识库编号重复', duplicates(knowledgeBases.map(kb => kb.id)))
  for (const kb of knowledgeBases) {
    add('同一知识库里条目编号重复', duplicates(kb.entries.map(entry => entry.id)))
    add('知识库条目没有内容', kb.entries.filter(entry => !entry.content.trim()).length)
  }
  add('作品的本机检索索引需要重建', indexWarnings)
  return {
    issues: [...counts].map(([label, count]) => ({ label, count })),
    scale: { totalChars, largestChapterChars, lockedChapters, archivedChapters, trashedNovels: novels.filter(novel => novel.status === 'trash').length },
  }
}
