import { reactive } from 'vue'
import type { ChapterPlanDraft } from '@/services/storyPlanning'
import type { Volume } from '@/types/novel'

/** 进行中的整书分卷生成，按作品记录：离开分卷页后请求在后台继续，回来接着显示逐卷进度和「停止」。 */
export interface VolumeGenerationRun {
  text: string
  beatIds?: string[]
  controller: AbortController
  /** 作者点了「停止并保留」：保存已生成完整的卷。 */
  stopped: boolean
}

export const volumeGenerationRuns = reactive(new Map<string, VolumeGenerationRun>())

/** 进行中的单卷重写，按作品记录，离开分卷页后请求继续。 */
export interface VolumeRewriteRun { volumeId: string; controller: AbortController; stopped: boolean }
export const volumeRewriteRuns = reactive(new Map<string, VolumeRewriteRun>())

/** 进行中的本卷章纲生成，按作品记录。 */
export interface ChapterPlanRun { volumeId: string; completed: number; total: number; controller: AbortController; stopped: boolean }
export const chapterPlanRuns = reactive(new Map<string, ChapterPlanRun>())

/** 从 VolumePlanner.vue 移过来的章纲建议，只在内存里按作品保存。 */
export interface PendingPlanSuggestion { id: string; volumeId: string; checked: boolean; sourceVersion: string; draft: ChapterPlanDraft }
export const chapterPlanSuggestions = reactive(new Map<string, PendingPlanSuggestion[]>())

export type PlanningFailureKind = 'volumes' | 'rewrite' | 'plans'
export interface PlanningFailure { kind: PlanningFailureKind; volumeId?: string; text: string; volumes?: Volume[] }
/** 生成停住的原因，按作品保留，每种最多一条。 */
export const planningFailures = reactive(new Map<string, PlanningFailure[]>())
