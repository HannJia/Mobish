import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Volume, VolumeStage } from '@/types/novel'
import { characterStateFixture } from '@/test/characterStateFixture'
import { createTestProjectBackup } from '@/test/projectBackupFixture'
import type { StoryAggregate } from './storyAggregate'
import { remapStagesForDeletedChapter, remapStagesForVolumes, saveVolumeStages, validateVolumeStages, volumeStageGroups } from './volumeStages'
import { captureChapterDeletionBaseline, deleteChaptersWithImpact, previewChapterDeletion } from './chapterDeletionTransactions'
import { editVolumeCollectionWithImpact, editVolumeWithImpact } from './storyImpactTransactions'
import { validateProjectBackup } from './projectBackupValidation'

const now = '2026-12-06T09:00:00.000Z'
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
let sequence = 0
const id = () => 'stage-test-' + ++sequence

const stage = (key: string, start: number, end: number, endChange = ''): VolumeStage =>
  ({ id: key, title: '阶段' + key, targetChapterStart: start, targetChapterEnd: end, endChange })

function volume(key: string, index: number, chapters: number, stages?: VolumeStage[]): Volume {
  return { id: key, volumeIndex: index, title: '卷' + key, theme: '', summary: '', keyTurningPoints: '', characterChanges: '',
    estimatedChapters: chapters, estimatedWordCount: 0, versions: [], ...(stages ? { stages } : {}) }
}

/** 两卷：卷 a 是第 0–9 章，卷 b 是第 10–19 章（全书章号，0 起）。 */
const twoVolumes = () => [volume('a', 0, 10, [stage('a1', 0, 3, '出城'), stage('a2', 6, 9)]), volume('b', 1, 10, [stage('b1', 10, 10)])]

function book(chapterCount = 20): StoryAggregate {
  const { novel } = characterStateFixture()
  const template = novel.chapters[0]
  novel.chapters = Array.from({ length: chapterCount }, (_, chapterIndex) => ({
    ...copy(template), id: `chapter-${chapterIndex + 1}`, chapterIndex, volumeIndex: chapterIndex < 10 ? 0 : 1, title: `第 ${chapterIndex + 1} 章`,
  }))
  novel.volumes = twoVolumes()
  novel.chapterPlans = []
  return { novel: copy(novel), workspace: { candidates: [], canonMutations: [], chapterReviews: [], reviewFindings: [], aiRuns: [] } }
}

beforeEach(() => { setActivePinia(createPinia()); sequence = 0 })

describe('阶段校验与分组', () => {
  it('按起始章排序，允许相邻和留空档', () => {
    const volumes = twoVolumes()
    expect(validateVolumeStages(volumes, 'a', [stage('y', 5, 9), stage('x', 0, 4)]).map(item => item.id)).toEqual(['x', 'y'])
    expect(validateVolumeStages(volumes, 'b', [stage('z', 19, 19)])).toHaveLength(1)
  })

  it.each([
    ['重叠', [stage('x', 0, 4), stage('y', 4, 6)], '不能重叠'],
    ['反向', [stage('x', 5, 3)], '范围无效'],
    ['越出卷首', [stage('x', 9, 10)], '范围无效'],
    ['越出卷尾', [stage('x', 18, 20)], '范围无效'],
    ['空标题', [{ ...stage('x', 0, 1), title: '  ' }], '标题'],
    ['重复编号', [stage('x', 0, 1), stage('x', 3, 4)], '编号'],
  ])('拒绝%s', (_name, stages, message) => {
    expect(() => validateVolumeStages(twoVolumes(), 'a', stages as VolumeStage[])).toThrow(message)
  })

  it('列出卷首、段间、卷尾的未分阶段章号，第二卷用全书章号', () => {
    const volumes = twoVolumes()
    expect(volumeStageGroups({ volumes }, 'a').gaps).toEqual([{ start: 4, end: 5 }])
    expect(volumeStageGroups({ volumes }, 'b').gaps).toEqual([{ start: 11, end: 19 }])
    volumes[0].stages = [stage('m', 2, 3)]
    expect(volumeStageGroups({ volumes }, 'a').gaps).toEqual([{ start: 0, end: 1 }, { start: 4, end: 9 }])
    delete volumes[1].stages
    expect(volumeStageGroups({ volumes }, 'b')).toEqual({ stages: [], gaps: [{ start: 10, end: 19 }] })
  })
})

describe('卷变化时阶段跟随', () => {
  it('缩卷裁剪、裁空移除，后卷随前卷章数平移并保留编号和结束变化', () => {
    const previous = twoVolumes()
    const next = previous.map(item => ({ ...item, stages: undefined }))
    next[0].estimatedChapters = 8
    remapStagesForVolumes(previous, next)
    expect(next[0].stages).toEqual([stage('a1', 0, 3, '出城'), stage('a2', 6, 7)])
    expect(next[1].stages).toEqual([stage('b1', 8, 8)])
    next[0].estimatedChapters = 3
    remapStagesForVolumes(copy(next), next)
    expect(next[0].stages).toEqual([stage('a1', 0, 2, '出城')])
  })

  it('删前卷、交换卷序时，阶段按卷内位置平移；新卷没有阶段', () => {
    const previous = twoVolumes()
    const swapped = [{ ...previous[1], volumeIndex: 0 }, { ...previous[0], volumeIndex: 1 }, volume('c', 2, 5, [stage('bad', 0, 0)])]
    remapStagesForVolumes(previous, swapped)
    expect(swapped[0].stages).toEqual([stage('b1', 0, 0)])
    expect(swapped[1].stages).toEqual([stage('a1', 10, 13, '出城'), stage('a2', 16, 19)])
    expect(swapped[2].stages).toBeUndefined()
  })

  it('单卷编辑改章数和整组保存都会平移阶段', () => {
    const aggregate = book()
    expect(editVolumeWithImpact(aggregate, 'a', undefined, { estimatedChapters: 12 }, now, id)).toBe(true)
    expect(aggregate.novel.volumes[1].stages).toEqual([stage('b1', 12, 12)])
    const reordered = [aggregate.novel.volumes[1], aggregate.novel.volumes[0]].map(item => ({ ...item, stages: undefined }))
    expect(editVolumeCollectionWithImpact(aggregate, reordered, JSON.stringify(aggregate.novel.volumes), now, id)).toBe(true)
    expect(aggregate.novel.volumes.map(item => [item.id, item.stages?.map(row => [row.targetChapterStart, row.targetChapterEnd])]))
      .toEqual([['b', [[0, 0]]], ['a', [[10, 13], [16, 19]]]])
  })
})

describe('保存阶段', () => {
  it('整卷保存排好序，清空时去掉字段，分卷变了就不写入', () => {
    const aggregate = book()
    const expected = JSON.stringify(aggregate.novel.volumes)
    expect(saveVolumeStages(aggregate, 'a', [stage('n', 5, 9), stage('m', 0, 4)], expected, now)).toBe(true)
    expect(aggregate.novel.volumes[0].stages!.map(item => item.id)).toEqual(['m', 'n'])
    expect(aggregate.novel.updatedAt).toBe(now)
    const stale = copy(aggregate)
    expect(() => saveVolumeStages(aggregate, 'a', [], expected, now)).toThrow('分卷规划已经变化')
    expect(aggregate).toEqual(stale)
    expect(saveVolumeStages(aggregate, 'a', [], JSON.stringify(aggregate.novel.volumes), now)).toBe(true)
    expect(aggregate.novel.volumes[0]).not.toHaveProperty('stages')
    expect(saveVolumeStages(aggregate, 'a', [], JSON.stringify(aggregate.novel.volumes), now)).toBe(false)
  })
})

describe('删章时阶段跟随', () => {
  it('去掉被删章、后面的章前移，跨卷裁剪，不改入参', () => {
    const volumes = twoVolumes()
    const before = copy(volumes)
    const result = remapStagesForDeletedChapter(volumes, 2)
    expect(volumes).toEqual(before)
    expect(result.volumes[0].stages).toEqual([stage('a1', 0, 2, '出城'), stage('a2', 5, 8)])
    expect(result.volumes[1].stages).toBeUndefined()
    expect(result.removed).toEqual(['阶段b1'])
  })

  it('中间删章：预览不改原书，提交后范围前移，移除的阶段列进核对清单', () => {
    const aggregate = book()
    aggregate.novel.volumes[0].stages = [stage('a1', 0, 3), stage('solo', 5, 5)]
    const before = copy(aggregate.novel)
    const preview = previewChapterDeletion(aggregate.novel, aggregate.workspace, 'chapter-6')
    expect(aggregate.novel).toEqual(before)
    expect(preview.reviewItems).toContain('阶段「阶段solo」调整后没有剩余章节，已移除，请核对')
    deleteChaptersWithImpact(aggregate, 'chapter-6', captureChapterDeletionBaseline(aggregate.novel, 'chapter-6'), now, id)
    expect(aggregate.novel.volumes[0].stages).toEqual([stage('a1', 0, 3)])
    expect(aggregate.novel.volumes[1].stages).toBeUndefined()
  })

  it('删末章不动阶段', () => {
    const aggregate = book()
    deleteChaptersWithImpact(aggregate, 'chapter-20', captureChapterDeletionBaseline(aggregate.novel, 'chapter-20'), now, id)
    expect(aggregate.novel.volumes.map(item => item.stages)).toEqual(twoVolumes().map(item => item.stages))
  })
})

describe('备份校验', () => {
  it('接受合法阶段，拒绝重叠、越界和乱序', () => {
    const { novel } = characterStateFixture()
    novel.volumes = twoVolumes()
    expect(() => validateProjectBackup(createTestProjectBackup([novel], []))).not.toThrow()
    for (const stages of [[stage('x', 0, 4), stage('y', 3, 6)], [stage('x', 9, 10)], [stage('y', 5, 6), stage('x', 0, 1)]]) {
      novel.volumes[0].stages = stages
      expect(() => validateProjectBackup(createTestProjectBackup([novel], []))).toThrow('分卷阶段范围无效')
    }
  })
})
