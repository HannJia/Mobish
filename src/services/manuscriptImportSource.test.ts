import { describe, expect, it } from 'vitest'
import { scanBookHeadings } from './bookBreakdownSource'
import { KNOWLEDGE_IMPORT_LIMITS } from './knowledgeImport'
import { chapterBody, mergeWithNext, parseManuscriptFile, previewManuscript, renameChapter, splitChapter } from './manuscriptImportSource'

describe('manuscriptImportSource', () => {
  it('按卷章划分正文并保留前言、卷首文字和全部非空白字符', () => {
    const text = [
      '题记：给远行的人。',
      '第 1 卷 启程',
      '  ',
      '## 第 1 章 出发',
      '踏上大路。',
      '第 2 卷 归来',
      '谨以此卷记归途。',
      'Chapter 2',
      '踏进故乡。',
    ].join('\n')
    const preview = previewManuscript('旧稿.md', text)
    expect(preview.leading).toBe('题记：给远行的人。\n')
    expect(preview.chapters.map(chapter => [
      chapter.title, chapter.volume, chapterBody(preview, chapter),
    ])).toEqual([
      ['第 1 章 出发', '第 1 卷 启程', '踏上大路。'],
      ['第 2 卷 归来 · 卷首', '第 2 卷 归来', '谨以此卷记归途。'],
      ['Chapter 2', '第 2 卷 归来', '踏进故乡。'],
    ])

    const ranges = [{ start: 0, end: preview.leading.length }, ...preview.chapters,
      ...scanBookHeadings(preview.text).map(({ lineStart, lineEnd }) => ({ start: lineStart, end: lineEnd }))]
    const covered = ranges.sort((left, right) => left.start - right.start)
      .map(({ start, end }) => preview.text.slice(start, end)).join('')
    expect(covered.replace(/\s/g, '')).toBe(text.replace(/\s/g, ''))
  })

  it('卷首语与正文写在同一行时只取名称作标题，冒号后的句子留作正文', () => {
    const text = '第一卷 潮汐\n卷首语：潮水退下去的时候，旧事会浮上来。\n第1章 渡口\n林澈在渡口等候。\n楔子：风起\n夜里起了风。'
    const preview = previewManuscript('旧稿.txt', text)
    expect(preview.chapters.map(chapter => [chapter.title, chapterBody(preview, chapter)])).toEqual([
      ['卷首语', '潮水退下去的时候，旧事会浮上来。'],
      ['第1章 渡口', '林澈在渡口等候。'],
      ['楔子：风起', '夜里起了风。'],
    ])
  })

  it('无章节标题时将整篇作为一章', () => {
    const text = '第 3 卷 风起\n\n第一段。\n\n第二段。'
    const preview = previewManuscript('旧稿.txt', text)
    expect(preview.leading).toBe('')
    expect(preview.chapters).toMatchObject([{ title: '第1章', volume: '', start: 0, end: text.length }])
    expect(chapterBody(preview, preview.chapters[0])).toBe(text)
  })

  it('规范化 CRLF 并保留段内空行、全角缩进和分隔线', () => {
    const text = '第1章\r\n\r\n　　第一段\r\n\r\n---\r\n\r\n第二段  \r\n \r\n'
    const preview = previewManuscript('旧稿.txt', text)
    expect(preview.text).toBe(text.replace(/\r\n/g, '\n'))
    expect(chapterBody(preview, preview.chapters[0])).toBe('　　第一段\n\n---\n\n第二段  ')
  })

  it('合并时覆盖两章原文以及中间的标题行', () => {
    const preview = previewManuscript('旧稿.txt', '第1章 开始\n第一段\n\n第2章 转折\n第二段\n\n第3章 结束\n第三段')
    const [first, second, third] = preview.chapters
    const merged = mergeWithNext(preview, 0)
    expect(merged.chapters).toEqual([{ ...first, end: second.end }, third])
    expect(chapterBody(merged, merged.chapters[0])).toBe('第一段\n\n第2章 转折\n第二段')
    expect(preview.chapters).toEqual([first, second, third])
    expect(chapterBody(preview, first)).toBe('第一段')
  })

  it('按原文绝对偏移拆分且原文区间无损', () => {
    const preview = previewManuscript('旧稿.txt', '第一卷\n第1章 开始\n第一段\n\n第二段\n')
    const [original] = preview.chapters
    const offset = preview.text.indexOf('第二段')
    const split = splitChapter(preview, 0, offset, '新章')
    const [left, right] = split.chapters
    expect(preview.text.slice(left.start, left.end) + preview.text.slice(right.start, right.end))
      .toBe(preview.text.slice(original.start, original.end))
    expect(left).toEqual({ ...original, end: offset })
    expect(right).toEqual({ ...original, id: expect.not.stringMatching(original.id), title: '新章', start: offset })
    expect(preview.chapters).toEqual([original])
    expect(() => splitChapter(preview, 0, original.start, '新章')).toThrow('拆分位置')
  })

  it('重命名只改变新预览中的标题', () => {
    const preview = previewManuscript('旧稿.txt', '第1章\n正文')
    const renamed = renameChapter(preview, 0, '新标题')
    expect(renamed.chapters[0]).toEqual({ ...preview.chapters[0], title: '新标题' })
    expect(preview.chapters[0].title).toBe('第1章')
    expect(renamed.text).toBe(preview.text)
  })

  it('整本书超过知识库的 500 万字上限也能读进来分章（GitHub #3）', async () => {
    const chapter = '　　' + '风'.repeat(4998) + '\n'
    const text = Array.from({ length: 1001 }, (_, index) => `第${index + 1}章 第${index + 1}回\n${chapter}`).join('')
    expect(text.length).toBeGreaterThan(KNOWLEDGE_IMPORT_LIMITS.textCharacters)
    const preview = await parseManuscriptFile(new File([text], '长篇.txt'))
    expect(preview.chapters).toHaveLength(1001)
    expect(preview.chapters[1000].title).toBe('第1001章 第1001回')
    expect(chapterBody(preview, preview.chapters[500])).toBe(chapter.trimEnd())
  })
})
