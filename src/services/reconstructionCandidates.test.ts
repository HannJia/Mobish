import { describe, expect, it } from 'vitest'
import { buildChapterAnalysisCandidates } from './reconstructionCandidates'
import type { Chapter, Novel } from '@/types/novel'

describe('chapter analysis candidate extraction', () => {
  it('先纠正知情及关系双方的编号，再生成候选编号', () => {
    const chapter = { id: 'chapter-1', chapterIndex: 0, content: '阿蘅信任白河。' } as Chapter
    const novel = { id: 'novel-1', characters: [
      { id: 'a', name: '阿蘅', aliases: ['小蘅'] }, { id: 'b', name: '白河', aliases: [] },
    ] } as Novel
    const build = (characterId: string, targetCharacterId: string, subjectId?: string) =>
      buildChapterAnalysisCandidates(novel, chapter, 'version', {
        knowledgeChanges: [{ characterId, characterName: '小 蘅', subjectId, objectId: 'b', fact: '渡口已封' }],
        relationshipChanges: [{ characterId, characterName: '阿蘅', targetCharacterId, targetCharacterName: '白河', relation: '信任' }],
      })
    const corrected = build('a-b', 'b-a', 'missing')
    expect(corrected.map(row => row.id)).toEqual(build('a', 'b').map(row => row.id))
    expect(corrected.map(row => row.targetId)).toEqual(['a', 'a'])
    const [knowledge, relation] = corrected.map(row => JSON.parse(row.proposedValue))
    expect(knowledge).toMatchObject({ characterId: 'a', objectId: 'b' })
    expect(knowledge).not.toHaveProperty('subjectId')
    expect(relation).toMatchObject({ characterId: 'a', targetCharacterId: 'b' })
  })

  it('keeps AI story changes out of Canon and attaches chapter evidence when present', () => {
    const chapter = {
      id: 'chapter-1',
      chapterIndex: 0,
      title: '封存室',
      content: '林澈从封存室取走黑色徽章。',
      status: 'writing',
      wordCount: 15,
    } as Chapter
    const novel = { id: 'novel-1' } as Novel
    const candidates = buildChapterAnalysisCandidates(novel, chapter, 'version-1', {
      events: [{ title: '取走徽章', description: '主角获得黑色徽章', type: '主线', evidence: '取走黑色徽章' }],
      characters: [{ name: '守门人', identity: '封存室守卫', evidence: '守门人' }],
      timeAdvanceDays: 2,
    })

    expect(candidates).toHaveLength(3)
    expect(candidates.every(candidate => candidate.status === 'proposed')).toBe(true)
    expect(candidates.every(candidate => candidate.novelId === 'novel-1')).toBe(true)
    expect(candidates[0].evidence[0].sourceVersionId).toBe('version-1')
    expect(candidates[0].type).toBe('fact')
    expect(candidates[2].type).toBe('timeline')
    expect(candidates[0].id).toContain('version-1')

    const revised = buildChapterAnalysisCandidates(novel, chapter, 'version-2', {
      events: [{ title: '取走徽章', description: '主角获得黑色徽章', type: '主线', evidence: '取走黑色徽章' }],
    })
    expect(revised[0].id).not.toBe(candidates[0].id)
  })

  it.each([
    ['女', 'female'], ['男', 'male'], ['不明', undefined], ['female', undefined], [undefined, undefined],
  ] as const)('normalizes AI character gender %s', (gender, expected) => {
    const chapter = { id: 'chapter-1', chapterIndex: 0, content: '林澈走进封存室。' } as Chapter
    const [candidate] = buildChapterAnalysisCandidates({ id: 'novel-1' } as Novel, chapter, 'version-1', {
      characters: [{ name: '林澈', gender }],
    })
    const value = JSON.parse(candidate.proposedValue)
    if (expected === undefined) expect(value).not.toHaveProperty('gender')
    else expect(value.gender).toBe(expected)
  })
})
