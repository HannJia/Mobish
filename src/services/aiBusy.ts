import { activeAiCount } from './aiActivity'
import { chapterBackgroundQueue } from './aiTaskQueue'
import { activeAutonomousRunCount, activeMemoryRunCount } from './appLifecycle'

/**
 * AI 是否还在干活：生成请求、自动写作、故事回顾、章节后台任务（审校等）。
 * 安装更新和云同步合并前都要等这些结束，判断只在这里写一次。
 * 备份恢复（projectTransfer）要分开提示后台任务和其他 AI 任务，仍各自判断。
 */
export function aiWorkBusy(): boolean {
  return activeAiCount.value > 0 || activeAutonomousRunCount.value > 0 || activeMemoryRunCount.value > 0 || chapterBackgroundQueue.pendingCount > 0
}
