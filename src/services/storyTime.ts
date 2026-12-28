import type { Novel } from '@/types/novel'
import { storyTimeSourceVersion } from '@/types/storyTime'

/** Pure story-time contract and projection helpers are kept behind a service
 * boundary so UI and persistence code never needs to interpret raw history. */
export {
  createStoryClock,
  captureStoryTimePoint,
  rebindDataPanelTimeSources,
  storyTimePointIsCurrent,
  storyTimePointWellFormed,
  mergeStoryTimePointSources,
  invalidateStoryTimeSources,
  normalizeStoryClock,
  projectStoryTime,
  projectStoryTimeOrigin,
  storyTimeRecordWellFormed,
  storyTimeOriginWellFormed,
  projectStoryTimeAtChapter,
  projectStoryTimeTimeline,
  recordStoryTime,
  setStoryTimeOrigin,
  storyTimeHistory,
  storyTimeSourceVersion,
  storyTimeWaitingFor,
} from '@/types/storyTime'
export type {
  StoryTimeBoundary,
  StoryTimePointSource,
  StoryTimeConfirmation,
  StoryTimeOrigin,
  StoryTimeProjection,
  StoryTimeRecord,
  StoryTimeRecordKind,
  StoryTimeRecordStatus,
  StoryTimeMutationResult,
} from '@/types/storyTime'

/** 全书替换只换字，确认过的时间跟着新正文走；原先就对不上的不动，撤销时也能换回来。前章还没重新确认的也跟着走，之后才接得回来。 */
export function rebindStoryTimeSource(novel: Novel, chapterId: string, before: string, after: string): void {
  const version = storyTimeSourceVersion(before)
  for (const row of novel.storyClock?.history ?? []) {
    if (row.chapterId === chapterId && row.status !== 'superseded' && row.sourceVersionId === version) row.sourceVersionId = storyTimeSourceVersion(after)
  }
}
