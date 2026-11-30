import { describe, expect, it } from 'vitest'
import { countNovelWords } from '@/utils/format'
import { validateProjectBackup } from './projectBackupValidation'
import { previewManuscript } from './manuscriptImportSource'
import { buildImportedNovel, type ManuscriptImportInput } from './manuscriptImportCommit'

const now = '2026-03-01T00:00:00.000Z'
const input: ManuscriptImportInput = {
  title: '渡海',
  preview: previewManuscript('渡海.txt', [
    '这是一段前言。',
    '第1卷 起航', '第1章 初见', '潮水上涨。', '第2章 出海', '风吹皱了水面。',
    '第2卷 靠岸', '第3章 归人', '他们望见港口。',
  ].join('\n')),
  authorized: true,
  authoredBySelf: true,
  writingMode: 'ai',
}

describe('buildImportedNovel', () => {
  it('建立可立即续写的作品，保留前言、卷、原文章节和来源', () => {
    const { novel, workspace, nextChapterId, source } = buildImportedNovel(input, now, 'imported-book')
    expect(novel).toMatchObject({ id: 'imported-book', title: '渡海', status: 'writing', writingMode: 'ai' })
    expect(novel.chapters.map(chapter => chapter.chapterIndex)).toEqual([0, 1, 2, 3])
    expect(novel.synopsis).toBe('这是一段前言。')
    expect(novel.volumes.map(volume => [volume.volumeIndex, volume.title])).toEqual([[0, '第1卷 起航'], [1, '第2卷 靠岸']])
    expect(novel.chapters.map(chapter => chapter.volumeIndex)).toEqual([0, 0, 1, 1])
    expect(novel.chapters.map(chapter => chapter.status)).toEqual(['completed', 'completed', 'completed', 'draft'])
    expect(novel.chapters[3]).toMatchObject({ id: nextChapterId, title: '第4章', content: '', wordCount: 0 })
    const bodies = ['潮水上涨。', '风吹皱了水面。', '他们望见港口。', '']
    expect(novel.chapters.map(chapter => chapter.content)).toEqual(bodies)
    expect(novel.currentWordCount).toBe(bodies.reduce((sum, body) => sum + countNovelWords(body), 0))
    expect(novel.chapters.every(chapter => !chapter.contentReviewSignature)).toBe(true)
    expect(workspace.creationDraft?.entry).toBe('blank')
    expect(source).toEqual({ kind: 'manuscript', fileName: '渡海.txt', importedAt: now, authoredBySelf: true })
    expect('importSource' in novel).toBe(false)
  })

  it('将无卷原文及下一章标记为未分卷', () => {
    const preview = previewManuscript('散稿.txt', '第一段正文。')
    const { novel, source } = buildImportedNovel({ ...input, preview, authoredBySelf: false, writingMode: 'manual' }, now)
    expect(novel.volumes).toEqual([])
    expect(novel.chapters.map(chapter => chapter.volumeIndex)).toEqual([-1, -1])
    expect(novel.writingMode).toBe('manual')
    expect(source.authoredBySelf).toBe(false)
  })

  it('导入作品能通过现有项目备份校验（不新增作品字段）', () => {
    const { novel, workspace } = buildImportedNovel(input, now, 'imported-book')
    const backup = {
      format: 'ai-novel-writer-backup', version: 3, exportedAt: now,
      novels: [novel], knowledgeBases: [], chapterRevisions: [], inspirationSessions: [],
      reconstructionWorkspaces: [{ novelId: novel.id, ...workspace }],
    }
    expect(() => validateProjectBackup(backup)).not.toThrow()
  })

  it('一秒内构造三百章', () => {
    const text = Array.from({ length: 300 }, (_, index) => `第${index + 1}章\n这是正文。`).join('\n\n')
    const preview = previewManuscript('长篇.txt', text)
    const started = performance.now()
    const { novel } = buildImportedNovel({ ...input, preview }, now)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(novel.chapters).toHaveLength(301)
    expect(novel.currentWordCount).toBe(300 * countNovelWords('这是正文。'))
  })
})
