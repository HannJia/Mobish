import type { Novel } from '@/types/novel'

/** 本章细纲里要看的情节线节点与伏笔。章号从 1 开始。 */
export interface ChapterThread {
  id: string
  kind: 'arc' | 'arc-soon' | 'hint' | 'hint-late'
  /** 情节线名或伏笔名 */
  title: string
  /** 节点名，或伏笔最近推进到哪一章 */
  detail: string
  /** 计划所在章 */
  at: number
  /** 「写进必须发生」时写入的文字；往后几章的节点不提供 */
  must?: string
}

const SOON = 3
const valid = (value: number | undefined): value is number => Number.isInteger(value) && value! >= 0

/**
 * 计划在本章的情节线节点、往后 3 章内要到的节点、计划在本章推进或回收的伏笔，
 * 以及原计划章已过仍未回收的伏笔（超期）。已发生、已放弃、来源待核对的不列。
 */
export function chapterThreads(novel: Pick<Novel, 'storyArcs' | 'eventLog'>, chapterNumber: number): ChapterThread[] {
  const arcs: ChapterThread[] = []
  for (const arc of novel.storyArcs || []) {
    if (arc.status === 'abandoned' || arc.status === 'unverified') continue
    for (const node of arc.nodes) {
      if (node.status !== 'pending' || !valid(node.targetChapter)) continue
      const at = node.targetChapter + 1
      if (at === chapterNumber) arcs.push({ id: node.id, kind: 'arc', title: arc.title, detail: node.title, at, must: `${arc.title}：${node.title}` })
      else if (at > chapterNumber && at <= chapterNumber + SOON) arcs.push({ id: node.id, kind: 'arc-soon', title: arc.title, detail: node.title, at })
    }
  }
  const hints: ChapterThread[] = []
  for (const event of novel.eventLog || []) {
    if (event.type !== '伏笔' || event.status === 'resolved' || event.status === 'abandoned' || event.status === 'unverified' || !valid(event.targetChapter)) continue
    const at = event.targetChapter + 1
    if (at > chapterNumber) continue
    const last = valid(event.lastProgressChapterIndex) ? Math.max(event.lastProgressChapterIndex, event.chapterIndex) : event.chapterIndex
    hints.push({ id: event.id, kind: at === chapterNumber ? 'hint' : 'hint-late', title: event.title,
      detail: valid(last) ? `最近推进在第 ${last + 1} 章` : '还没有埋设记录', at, must: `推进伏笔「${event.title}」` })
  }
  return [...arcs.sort((a, b) => a.at - b.at), ...hints.sort((a, b) => b.at - a.at)]
}

/** 中间栏章行的标记：计划在本章的情节线节点数、伏笔数。 */
export function chapterThreadCounts(threads: ChapterThread[]) {
  return { arcs: threads.filter(item => item.kind === 'arc').length, hints: threads.filter(item => item.kind === 'hint').length }
}
