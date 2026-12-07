import type { Novel, Volume, VolumeStage } from '@/types/novel'
import type { StoryAggregate } from './storyAggregate'
import { volumeChapterRanges } from './volumeParsing'

type VolumeRange = ReturnType<typeof volumeChapterRanges>[number]

export function validateVolumeStages(volumes: Volume[], volumeId: string, stages: VolumeStage[]): VolumeStage[] {
  const range = volumeChapterRanges(volumes).find(item => item.volumeId === volumeId)!
  const ids = new Set<string>()
  for (const stage of stages) {
    if (!stage.id.trim() || ids.has(stage.id)) throw new Error('阶段编号为空或重复。')
    ids.add(stage.id)
    if (!stage.title.trim()) throw new Error('阶段标题不能为空。')
    const { targetChapterStart: start, targetChapterEnd: end } = stage
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < range.start || start > end || end >= range.endExclusive) {
      throw new Error('阶段章号范围无效，首末章须为卷内章号且首章不能晚于末章。')
    }
  }
  const sorted = [...stages].sort((a, b) => a.targetChapterStart - b.targetChapterStart)
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index - 1].targetChapterEnd >= sorted[index].targetChapterStart) {
      throw new Error('阶段章号范围不能重叠。')
    }
  }
  return sorted
}

function clipStage(stage: VolumeStage, start: number, end: number, range: VolumeRange): VolumeStage[] {
  const targetChapterStart = Math.max(start, range.start)
  const targetChapterEnd = Math.min(end, range.endExclusive - 1)
  return targetChapterStart <= targetChapterEnd ? [{ ...stage, targetChapterStart, targetChapterEnd }] : []
}

export function remapStagesForVolumes(previous: Volume[], next: Volume[]): void {
  const previousById = new Map(previous.map(volume => [volume.id, volume]))
  const previousStarts = new Map(volumeChapterRanges(previous).map(range => [range.volumeId, range.start]))
  const ranges = new Map(volumeChapterRanges(next).map(range => [range.volumeId, range]))
  for (const volume of next) {
    const previousStages = previousById.get(volume.id)?.stages
    if (!previousStages?.length) {
      delete volume.stages
      continue
    }
    const range = ranges.get(volume.id)!
    const offset = range.start - previousStarts.get(volume.id)!
    const stages = previousStages.flatMap(stage => clipStage(stage,
      stage.targetChapterStart + offset, stage.targetChapterEnd + offset, range))
    if (stages.length) volume.stages = stages
    else delete volume.stages
  }
}

export function remapStagesForDeletedChapter(volumes: Volume[], deleted: number): { volumes: Volume[]; removed: string[] } {
  const removed: string[] = []
  const ranges = new Map(volumeChapterRanges(volumes).map(range => [range.volumeId, range]))
  const next = volumes.map(volume => {
    if (!volume.stages?.length) return volume
    const range = ranges.get(volume.id)!
    const stages = volume.stages.flatMap(stage => {
      const remaining = clipStage(stage,
        stage.targetChapterStart - Number(stage.targetChapterStart > deleted),
        stage.targetChapterEnd - Number(stage.targetChapterEnd >= deleted), range)
      if (!remaining.length) removed.push(stage.title)
      return remaining
    })
    const updated = { ...volume }
    if (stages.length) updated.stages = stages
    else delete updated.stages
    return updated
  })
  return { volumes: next, removed }
}

export function remapStagesForInsertedChapter(volumes: Volume[], inserted: number): Volume[] {
  const ranges = new Map(volumeChapterRanges(volumes).map(range => [range.volumeId, range]))
  return volumes.map(volume => {
    if (!volume.stages?.length) return volume
    const range = ranges.get(volume.id)!
    const joinsPrevious = volume.stages.some(stage => stage.targetChapterStart === inserted)
    const stages = volume.stages.flatMap(stage => clipStage(stage,
      stage.targetChapterStart + Number(stage.targetChapterStart >= inserted),
      stage.targetChapterEnd + Number(stage.targetChapterEnd >= inserted
        || (stage.targetChapterEnd === inserted - 1 && joinsPrevious)), range))
    const updated = { ...volume }
    if (stages.length) updated.stages = stages
    else delete updated.stages
    return updated
  })
}

export function volumeStageGroups(novel: Pick<Novel, 'volumes'>, volumeId: string): {
  stages: VolumeStage[]
  gaps: Array<{ start: number; end: number }>
} {
  const range = volumeChapterRanges(novel.volumes).find(item => item.volumeId === volumeId)!
  const stages = novel.volumes.find(volume => volume.id === volumeId)!.stages || []
  const gaps: Array<{ start: number; end: number }> = []
  let start = range.start
  for (const stage of stages) {
    if (start < stage.targetChapterStart) gaps.push({ start, end: stage.targetChapterStart - 1 })
    start = stage.targetChapterEnd + 1
  }
  if (start < range.endExclusive) gaps.push({ start, end: range.endExclusive - 1 })
  return { stages, gaps }
}

export function saveVolumeStages(aggregate: StoryAggregate, volumeId: string, stages: VolumeStage[],
  expectedVolumesJson: string, now: string): boolean {
  const { novel } = aggregate
  if (JSON.stringify(novel.volumes) !== expectedVolumesJson) throw new Error('分卷规划已经变化，请刷新后再保存。')
  const next = validateVolumeStages(novel.volumes, volumeId, stages)
  const volume = novel.volumes.find(item => item.id === volumeId)!
  if (JSON.stringify(volume.stages || []) === JSON.stringify(next)) return false
  if (next.length) volume.stages = next
  else delete volume.stages
  novel.updatedAt = now
  return true
}
