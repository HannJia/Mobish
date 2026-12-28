import { describe, expect, it } from 'vitest'
import type { EntitySourceIssue } from '@/services/entityProvenance'
import type { Chapter, Character, EventLogEntry, Novel } from '@/types/novel'
import type { CandidateChange } from '@/types/reconstruction'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { recheckedChapters, summarizeSourceIssues } from './sourceIssues'

const revision = (id: string, chapterId: string) => ({ id, source: { kind: 'chapter', chapterId } })
const event = (id: string, chapterId: string) => ({ id, provenance: { revisions: [revision('r-' + id, chapterId)] } }) as unknown as EventLogEntry
const novel = {
  chapters: [{ id: 'c1', chapterIndex: 0, status: 'finalized', content: '灯灭了。' }, { id: 'c2', chapterIndex: 1, status: 'finalized', content: '换过名字。' },
    { id: 'c3', chapterIndex: 2, status: 'writing', content: '借油。' }] as Chapter[],
  characters: [] as Character[], eventLog: [event('e1', 'c1'), event('e2', 'c2')],
} as Pick<Novel, 'chapters' | 'characters' | 'eventLog'>
const row = (chapterId: string, content: string, status: CandidateChange['status'] = 'accepted') => ({ chapterId, status, sourceVersionId: buildAnalysisSourceVersionId(content) }) as CandidateChange
const issue = (entityId: string, field: string, revisionId?: string, reason = 'source_version_mismatch') => ({ entityType: 'event', entityId, field, reason, revisionId }) as EntitySourceIssue

describe('来源还要核对的条数', () => {
  it('只有定稿、并按现在的正文核对过的章，旧记录才算历史', () => {
    expect([...recheckedChapters(novel, [row('c1', '灯还亮着。'), row('c1', '灯灭了。'), row('c2', '旧名字。'), row('c3', '借油。')])]).toEqual(['c1'])
    expect(recheckedChapters(novel, [row('c1', '灯灭了。', 'proposed')]).size).toBe(0)
  })
  it('一条事件只算一次，已核对过的章不再提，写明还差哪几章', () => {
    const issues = [issue('e1', 'title', 'r-e1'), issue('e1', '$exists', undefined, 'entity_existence_unconfirmed'),
      issue('e2', 'title', 'r-e2'), issue('e2', 'status', 'r-e2'), issue('e2', '$exists', undefined, 'entity_existence_unconfirmed'), issue('e9', 'title', undefined, 'future_source')]
    expect(summarizeSourceIssues(novel, new Set(['c1']), [{ chapterId: 'c1' }, { chapterId: 'c3' }], issues)).toEqual({ count: 2, chapters: [2, 3], settled: new Set(['e1']) })
    expect(summarizeSourceIssues(novel, new Set(['c1', 'c2']), [{ chapterId: 'c1' }], issues)).toEqual({ count: 0, chapters: [], settled: new Set(['e1', 'e2']) })
    expect(summarizeSourceIssues(novel, new Set(), [], [issue('e8', 'title')])).toEqual({ count: 1, chapters: [], settled: new Set() })
  })
})
