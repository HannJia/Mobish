import { reactive } from 'vue'
import type { Novel } from '@/types/novel'
import { useConfigStore } from '@/stores/config'
import { suggestVolumeStages, type SuggestedStage } from '@/services/volumeStageSuggestion'
import { errorText } from '@/services/userFacingError'
import { useMessage } from '@/v3/feedback'

/**
 * 一次「AI 建议阶段」：卷里一段未分阶段的章（start、end 从 0 开始，闭区间）。
 * 没有 stages 是 AI 还在建议；有了就是在预览，作者可以去掉其中几段，采用后才保存成阶段。
 */
export interface StageSuggestion { novelId: string; volumeId: string; start: number; end: number; controller: AbortController; stages?: SuggestedStage[] }

/** 同一时间只有一份建议。建议不保存，放在模块里：换章、去写作台再回来都还在；换卷时结构页把它丢掉。 */
export const stageSuggestion = reactive<{ current?: StageSuggestion }>({})

export async function askStageSuggestion(novel: Novel, volumeId: string, gap: { start: number; end: number }): Promise<void> {
  const model = useConfigStore().getModelForTask('outline')
  const message = useMessage()
  if (!model) { message.warning('请先在设置中配置大纲模型'); return }
  const run = reactive<StageSuggestion>({ novelId: novel.id, volumeId, ...gap, controller: new AbortController() })
  stageSuggestion.current = run
  try {
    run.stages = await suggestVolumeStages(novel, volumeId, gap, model, run.controller.signal)
  } catch (cause) {
    if (stageSuggestion.current === run) stageSuggestion.current = undefined
    if (!run.controller.signal.aborted) message.error(errorText(cause, 'AI 没给出阶段划分，请重试'))
  }
}

/** 丢掉当前的建议；还在建议就停下。 */
export function dropStageSuggestion(): void {
  stageSuggestion.current?.controller.abort()
  stageSuggestion.current = undefined
}
