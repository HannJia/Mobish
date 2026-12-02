import { reactive } from 'vue'
import type { ContractExploration } from '@/types/reconstruction'

/**
 * 作品契约探索对话进行中的回复，按作品记录：离开契约页后请求在后台继续，回来接着显示。
 * persisters 是当前（或最后）打开的创作页登记的保存方法；回复在页面关闭后写完时用它存进作品草稿。
 */
export interface ContractExplorationRun {
  state: ContractExploration
  controller: AbortController
}

export const contractExplorationRuns = reactive(new Map<string, ContractExplorationRun>())
export const contractExplorationPersisters = new Map<string, (value: ContractExploration) => void>()
