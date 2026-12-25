import type { Novel } from '@/types/novel'
import type { ReconstructionWorkspaceSnapshot } from '@/types/reconstruction'
import { defaultWritingStyle } from '@/data/styles'
import { buildChapter, defaultSettings } from '@/stores/novel'
import { chapterBody, type ManuscriptPreview } from './manuscriptImportSource'
import { prepareStoryCreation } from './storyCreation'

export interface ManuscriptImportInput {
  title: string
  preview: ManuscriptPreview
  authorized: true
  authoredBySelf: boolean
  writingMode: 'manual' | 'ai'
}

/**
 * 导入来源只在本机使用（以后供文风样本库判断“本人亲写”）。不写进 Novel：作品会随云同步传到旧客户端，
 * 旧客户端对作品字段做严格校验，新增字段可能让它拒收整个作品。
 */
export interface ManuscriptImportSource { kind: 'manuscript'; fileName: string; importedAt: string; authoredBySelf: boolean }

export function buildImportedNovel(input: ManuscriptImportInput, now: string, id?: string): { novel: Novel; workspace: ReconstructionWorkspaceSnapshot; nextChapterId: string; source: ManuscriptImportSource } {
  const { preview } = input
  const { novel, workspace } = prepareStoryCreation({
    workingTitle: input.title,
    writingMode: input.writingMode,
    genre: '',
    subGenre: '',
    tags: [],
    targetWordCountMin: 0,
    targetWordCountMax: 0,
    writingStyle: defaultWritingStyle(),
    settings: defaultSettings(),
  }, [], 'blank', now, id)

  novel.status = 'writing'
  novel.synopsis = preview.leading.trim()

  const volumeIndices = new Map<string, number>()
  for (const chapter of preview.chapters) {
    if (chapter.volume && !volumeIndices.has(chapter.volume)) {
      const volumeIndex = novel.volumes.length
      volumeIndices.set(chapter.volume, volumeIndex)
      novel.volumes.push({
        id: crypto.randomUUID(),
        volumeIndex,
        title: chapter.volume,
        theme: '',
        summary: '',
        keyTurningPoints: '',
        characterChanges: '',
        estimatedChapters: 0,
        estimatedWordCount: 0,
      })
    }
    novel.chapters.push(buildChapter(novel, {
      title: chapter.title,
      volumeIndex: volumeIndices.get(chapter.volume) ?? -1,
      content: chapterBody(preview, chapter),
      status: 'completed',
    }, now))
  }

  const volumeIndex = novel.chapters[novel.chapters.length - 1].volumeIndex
  const nextChapter = buildChapter(novel, { volumeIndex }, now)
  novel.chapters.push(nextChapter)
  novel.currentWordCount = novel.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0)
  return { novel, workspace, nextChapterId: nextChapter.id,
    source: { kind: 'manuscript', fileName: preview.fileName, importedAt: now, authoredBySelf: input.authoredBySelf } }
}
