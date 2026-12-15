import { describe, expect, it } from 'vitest'
import type { Novel } from '@/types/novel'
import { checkDataHealth } from './dataHealth'

const chapter = (id: string, chapterIndex: number, volumeIndex: number, content = '正文', status = 'draft') =>
  ({ id, chapterIndex, volumeIndex, content, status }) as Novel['chapters'][number]

describe('checkDataHealth', () => {
  it('reports nothing for healthy data and gives the size numbers', () => {
    const novel = { status: 'writing', volumes: [{ volumeIndex: 1 }], characters: [{ id: 'c1' }], knowledgeBaseIds: ['k1'],
      chapters: [chapter('a', 1, 1, '一二三'), chapter('b', 2, -1, '一二三四五', 'locked')], archivedChapters: [{}] } as unknown as Novel
    expect(checkDataHealth([novel, { ...novel, status: 'trash' }], [{ id: 'k1', entries: [{ id: 'e1', content: '设定' }] }] as never)).toEqual({
      issues: [], scale: { totalChars: 16, largestChapterChars: 5, lockedChapters: 2, archivedChapters: 2, trashedNovels: 1 },
    })
  })

  it('counts each kind of structural problem without any titles or text', () => {
    const novel = { status: 'writing', volumes: [{ volumeIndex: 1 }, { volumeIndex: 1 }], characters: [{ id: 'c' }, { id: 'c' }], knowledgeBaseIds: ['gone'],
      chapters: [chapter('a', 1, 1, '秘密正文'), chapter('a', 1, 3)] } as unknown as Novel
    const health = checkDataHealth([novel], [{ id: 'k', entries: [{ id: 'e', content: ' ' }, { id: 'e', content: '秘密设定' }] }] as never, 2)
    expect(health.issues).toEqual([
      { label: '同一部作品里章节编号重复', count: 1 },
      { label: '同一部作品里章节序号重复', count: 1 },
      { label: '章节所属的卷不存在', count: 1 },
      { label: '同一部作品里卷序号重复', count: 1 },
      { label: '同一部作品里人物编号重复', count: 1 },
      { label: '作品关联的知识库已不存在', count: 1 },
      { label: '同一知识库里条目编号重复', count: 1 },
      { label: '知识库条目没有内容', count: 1 },
      { label: '作品的本机检索索引需要重建', count: 2 },
    ])
    expect(JSON.stringify(health)).not.toMatch(/秘密/)
  })
})
