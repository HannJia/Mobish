import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Chapter, Novel } from '@/types/novel'
import type { CanonMutationRecord } from '@/types/reconstruction'
import { buildV3DenseVisualFixture } from '@/test/v3DenseVisualFixture'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { buildChapterReviewSignature, buildChapterReviewSourceVersion, buildReviewContextVersion } from './reconstructionReviewVersion'
import { projectChapterReview } from './chapterReviewProjection'
import { splitReviewChunks } from './chapterReviewCheckpoint'
import { createProjectionScope, withProjectionScope } from './effectiveStory'

/**
 * 审校版本、签名和每段审校输入已经持久化在作者数据里，任何性能改动都必须逐字节不变。
 * 基准由改动前的实现生成：`UPDATE_REVIEW_GOLDEN=1 npx vitest run src/services/reviewContextGolden.test.ts`。
 */
const GOLDEN = new URL('./__fixtures__/reviewContextGolden.json', import.meta.url)

function identity(novel: Novel, chapter: Chapter, records: CanonMutationRecord[]) {
  const version = buildReviewContextVersion(novel, chapter, [], undefined, records, [])
  let parts: string[] = []
  try { parts = splitReviewChunks(chapter.content).map(part => part.text) } catch { parts = [] }
  const projected = projectChapterReview(novel, chapter, { canonMutations: records })
  return [version, buildChapterReviewSignature(chapter.content, version), buildChapterReviewSourceVersion(chapter.content, version),
    ...parts.map(text => buildAnalysisSourceVersionId(JSON.stringify(projected.buildContext(text))))]
}

function snapshot() {
  const { novel, records } = buildV3DenseVisualFixture()
  const rows: Record<string, string[]> = {}
  for (const chapter of novel.chapters) rows[chapter.id] = identity(novel, chapter, records)
  // 编辑中的正文与已保存正文不同：写作台按快照覆盖 content / title 计算
  const editing = novel.chapters[30]
  rows['editing:' + editing.id] = identity(novel, { ...editing, content: editing.content + '\n作者刚补的一句。', title: editing.title + '（改）' }, records)
  // 空章：不可送审，但仍要有编辑基线
  rows['empty:' + editing.id] = identity(novel, { ...editing, content: '' }, records)
  // 没有 canon 记录时
  rows['no-canon:' + novel.chapters[49].id] = identity(novel, novel.chapters[49], [])
  return rows
}

describe('review context golden', () => {
  it('keeps every persisted review identity byte-identical', () => {
    const actual = snapshot()
    if (process.env.UPDATE_REVIEW_GOLDEN === '1') {
      mkdirSync(new URL('.', GOLDEN), { recursive: true })
      writeFileSync(GOLDEN,JSON.stringify(actual, null, 1) + '\n')
    }
    expect(actual).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')))
  }, 300_000)

  it('gives the same identities when one pass shares projections across chapters, in any order', () => {
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, string[]>
    const { novel, records } = buildV3DenseVisualFixture()
    for (const chapters of [novel.chapters, [...novel.chapters].reverse()]) {
      const scope = createProjectionScope()
      for (const chapter of chapters) {
        expect(withProjectionScope(scope, () => identity(novel, chapter, records))).toEqual(golden[chapter.id])
      }
    }
  }, 300_000)
})
