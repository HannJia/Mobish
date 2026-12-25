import type { Chapter, Novel } from '@/types/novel'
import type { CreationDraft } from '@/types/reconstruction'
import { effectiveSinglePlan } from './chapterOutline'

/** 新章追加在书末：取该位置的单章章纲作为标题，并放进章纲所属的卷。 */
export function newChapterDefaults(novel: Novel, draft?: CreationDraft): Partial<Pick<Chapter, 'title' | 'volumeIndex'>> {
  const plan = effectiveSinglePlan(novel, novel.chapters.length + 1)
  if (!plan) return {}
  const volumeId = draft?.chapterPlans.find(row => row.id === 'chapter-plan:' + plan.id)?.volumeId
  const volume = novel.volumes.find(row => 'volume:' + row.id === volumeId)
  const title = plan.title.trim()
  return { ...(title ? { title } : {}), ...(volume ? { volumeIndex: volume.volumeIndex } : {}) }
}
