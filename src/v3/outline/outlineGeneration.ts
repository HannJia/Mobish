import { reactive } from 'vue'
import { useConfigStore } from '@/stores/config'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { errorText } from '@/services/userFacingError'
import { useMessage } from '@/v3/feedback'

/** 一次「AI 写本章细纲」或「AI 排本阶段」：按章号顺序逐章生成，done 是已存成候选的章数。 */
export interface OutlineRun { novelId: string; stageId?: string; chapters: number[]; done: number; controller: AbortController }

/**
 * 进行中的生成记在模块里：换章、在结构页和写作台之间来回切，都还能看到进度并能停止；
 * 写完的提示也不依赖发起它的面板还开着。
 */
const runs = reactive(new Set<OutlineRun>())

/** 正在生成这一章（单章或所在阶段）的那次运行。 */
export function findOutlineRun(novelId: string, chapterNumber: number): OutlineRun | undefined {
  return [...runs].find(run => run.novelId === novelId && run.chapters.includes(chapterNumber))
}

export function findStageOutlineRun(novelId: string, stageId: string): OutlineRun | undefined {
  return [...runs].find(run => run.novelId === novelId && run.stageId === stageId)
}

async function generate(novelId: string, chapters: number[], stageId: string | undefined,
  report: (run: OutlineRun, cause?: unknown) => void): Promise<void> {
  const model = useConfigStore().getModelForTask('outline')
  if (!model) { useMessage().warning('请先在设置中配置大纲模型'); return }
  if (chapters.some(number => findOutlineRun(novelId, number))) return
  const run = reactive<OutlineRun>({ novelId, stageId, chapters, done: 0, controller: new AbortController() })
  runs.add(run)
  try {
    await useReconstructionWorkspaceStore().generateChapterOutlineCandidates(novelId, chapters, model, run.controller.signal,
      () => { run.done += 1 })
    report(run)
  } catch (cause) {
    report(run, cause)
  } finally {
    runs.delete(run)
  }
}

/** 生成一份本章细纲候选：有正文按正文整理，有细纲重写一版，都没有就新写。结果要作者采纳后才生效。 */
export function generateOutlineCandidate(novelId: string, chapterNumber: number): Promise<void> {
  return generate(novelId, [chapterNumber], undefined, (run, cause) => {
    const message = useMessage()
    if (cause === undefined) message.success(`第 ${chapterNumber} 章的细纲候选写好了，采纳后才用于起草`)
    else if (run.controller.signal.aborted) message.info('已停止，本章细纲没有变')
    else message.error(errorText(cause, 'AI 没写成本章细纲，请重试'))
  })
}

/** 给一个阶段里还没有细纲、也没有候选的章逐章生成候选，后一章接着前一章写；已排好的章中途停止也保留。 */
export function generateStageOutlineCandidates(novelId: string, stageId: string, chapters: number[]): Promise<void> {
  return generate(novelId, chapters, stageId, (run, cause) => {
    const message = useMessage()
    const kept = run.done ? `排好的 ${run.done} 章留作候选` : '本阶段细纲没有变'
    if (cause === undefined) message.success(`AI 排了 ${run.done} 章细纲，已有的章不动，采纳后才用于起草`)
    else if (run.controller.signal.aborted) message.info(`已停止，${kept}`)
    else message.error(`第 ${chapters[run.done]} 章没排成，${kept}：${errorText(cause, '请重试')}`)
  })
}
