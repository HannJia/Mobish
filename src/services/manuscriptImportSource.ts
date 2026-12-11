import { BOOK_IMPORT_TEXT_CHARACTERS, readKnowledgeFile } from './knowledgeImport'
import { scanBookHeadings } from './bookBreakdownSource'

export interface ImportChapterDraft {
  id: string
  title: string
  volume: string
  start: number
  end: number
}

export interface ManuscriptPreview {
  fileName: string
  text: string
  chapters: ImportChapterDraft[]
  leading: string
}

export async function parseManuscriptFile(file: File): Promise<ManuscriptPreview> {
  return previewManuscript(file.name, await readKnowledgeFile(file, { maxCharacters: BOOK_IMPORT_TEXT_CHARACTERS }))
}

export function previewManuscript(fileName: string, text: string): ManuscriptPreview {
  text = text.replace(/\r\n/g, '\n')
  const headings = scanBookHeadings(text)
  if (!headings.some(heading => heading.kind === 'chapter')) {
    return { fileName, text, chapters: [{ id: crypto.randomUUID(), title: '第1章', volume: '', start: 0, end: text.length }], leading: '' }
  }

  const chapters: ImportChapterDraft[] = []
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index]
    const start = heading.lineEnd
    const end = headings[index + 1]?.lineStart ?? text.length
    if (heading.kind === 'volume' && !text.slice(start, end).trim()) continue
    const title = heading.kind === 'volume' ? `${heading.title} · 卷首` : heading.title
    chapters.push({ id: crypto.randomUUID(), title, volume: heading.volume, start, end })
  }
  return { fileName, text, chapters, leading: text.slice(0, headings[0].lineStart) }
}

export function chapterBody(preview: ManuscriptPreview, chapter: ImportChapterDraft): string {
  const body = preview.text.slice(chapter.start, chapter.end)
  const firstText = body.search(/\S/)
  if (firstText === -1) return ''
  const start = Math.max(body.lastIndexOf('\n', firstText), body.lastIndexOf('\r', firstText)) + 1
  let end = body.trimEnd().length
  while (end < body.length && body[end] !== '\n' && body[end] !== '\r') end++
  return body.slice(start, end)
}

export function mergeWithNext(preview: ManuscriptPreview, index: number): ManuscriptPreview {
  const chapters = [...preview.chapters]
  chapters.splice(index, 2, { ...chapters[index], end: chapters[index + 1].end })
  return { ...preview, chapters }
}

export function splitChapter(preview: ManuscriptPreview, index: number, offset: number, title: string): ManuscriptPreview {
  const chapter = preview.chapters[index]
  if (!Number.isInteger(offset) || offset <= chapter.start || offset >= chapter.end) {
    throw new Error('拆分位置必须在本章正文区间内')
  }
  const chapters = [...preview.chapters]
  chapters.splice(index, 1, { ...chapter, end: offset },
    { ...chapter, id: crypto.randomUUID(), start: offset, title })
  return { ...preview, chapters }
}

export function renameChapter(preview: ManuscriptPreview, index: number, title: string): ManuscriptPreview {
  const chapters = [...preview.chapters]
  chapters[index] = { ...chapters[index], title }
  return { ...preview, chapters }
}
