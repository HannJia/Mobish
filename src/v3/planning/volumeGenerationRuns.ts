import { reactive } from 'vue'

/** 进行中的整书分卷生成，按作品记录：离开分卷页后请求在后台继续，回来接着显示逐卷进度和「停止」。 */
export interface VolumeGenerationRun {
  text: string
  beatIds?: string[]
  controller: AbortController
  /** 作者点了「停止并保留」：保存已生成完整的卷。 */
  stopped: boolean
}

export const volumeGenerationRuns = reactive(new Map<string, VolumeGenerationRun>())
