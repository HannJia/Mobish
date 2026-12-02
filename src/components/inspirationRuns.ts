import { reactive } from 'vue'

/**
 * 灵感对话里进行中的回复或「整理设定」，按会话记录。离开页面或切到别的会话时请求在后台继续，
 * 写完直接存进那条会话；回来时页面从这里接上进度和「停止」。
 */
export interface InspirationRun {
  kind: 'reply' | 'extract'
  /** 发起这次请求的页面实例；别的实例在它结束时从会话记录刷新显示。 */
  owner: symbol
  stream: string
  progress: string
  compacting: boolean
  controller: AbortController
}

export const inspirationRuns = reactive(new Map<string, InspirationRun>())
