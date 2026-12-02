import { reactive } from 'vue'
import type { PlotSkeleton } from '@/types/reconstruction'

/**
 * 创建流程里进行中的生成，按作品记录。离开创作页时请求在后台继续，
 * 回来后页面从这里接上进度和「停止」；结果照常写进作品的创作草稿。
 */
export interface SkeletonGenerationRun {
  previews: PlotSkeleton[]
  chars: number
  saving: boolean
  controller: AbortController
}
export interface OutlineGenerationRun {
  /** 已收到的大纲原文（未清理思考标签）。 */
  text: string
  controller: AbortController
}

export const skeletonGenerationRuns = reactive(new Map<string, SkeletonGenerationRun>())
export const outlineGenerationRuns = reactive(new Map<string, OutlineGenerationRun>())
