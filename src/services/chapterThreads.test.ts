import { describe, expect, it } from 'vitest'
import type { EventLogEntry, Novel, StoryArc } from '@/types/novel'
import { chapterThreadCounts, chapterThreads } from './chapterThreads'

const node = (id: string, targetChapter: number, status: StoryArc['nodes'][number]['status'] = 'pending') =>
  ({ id, title: '节点' + id, description: '', targetChapter, status, createdAt: '', updatedAt: '' })
const hint = (id: string, targetChapter: number | undefined, extra: Partial<EventLogEntry> = {}) =>
  ({ id, type: '伏笔', title: '伏笔' + id, description: '', chapterIndex: 1, targetChapter, status: 'planted', ...extra }) as EventLogEntry

describe('本章的情节线与伏笔', () => {
  const book = {
    storyArcs: [
      { id: 'a', title: '旧案线', status: 'active', nodes: [node('1', 4), node('2', 6), node('3', 8), node('4', 4, 'completed')] },
      { id: 'b', title: '弃线', status: 'abandoned', nodes: [node('5', 4)] },
    ],
    eventLog: [
      hint('h1', 4, { lastProgressChapterIndex: 3 }), hint('h2', 2), hint('h3', 9), hint('h4', 4, { status: 'resolved' }),
      hint('h5', undefined), { ...hint('e', 4), type: '冲突' },
    ],
  } as unknown as Pick<Novel, 'storyArcs' | 'eventLog'>

  it('列出本章节点、3 章内的节点、本章伏笔和超期伏笔，跳过已完成和已放弃的', () => {
    const rows = chapterThreads(book, 5)
    expect(rows.map(row => [row.kind, row.id, row.at])).toEqual([
      ['arc', '1', 5], ['arc-soon', '2', 7], ['hint', 'h1', 5], ['hint-late', 'h2', 3],
    ])
    expect(rows[0].must).toBe('旧案线：节点1')
    expect(rows[1].must).toBeUndefined()
    expect(rows[2]).toMatchObject({ detail: '最近推进在第 4 章', must: '推进伏笔「伏笔h1」' })
    expect(chapterThreadCounts(rows)).toEqual({ arcs: 1, hints: 1 })
  })

  it('章号在所有计划之前时什么都不列', () => {
    expect(chapterThreads(book, 1)).toEqual([])
  })
})
