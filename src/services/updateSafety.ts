import { flushProjectState } from './projectSnapshot'
import { aiWorkBusy } from './aiBusy'
import { projectTransferBusy } from './projectTransfer'
import { appUpdateInstalling, cloudApplyBusy } from './appLifecycle'

export async function prepareUpdateInstall(): Promise<void> {
  const assertIdle = () => {
    if (aiWorkBusy()) throw new Error('AI 任务仍在运行，请等待任务结束后再安装更新。')
    if (projectTransferBusy.value) throw new Error('项目导入尚未结束，请稍后再安装更新。')
    if (cloudApplyBusy.value) throw new Error('云端内容正在合并，请稍后再安装更新。')
  }
  try {
    assertIdle()
    appUpdateInstalling.value = true
    await flushProjectState({ includeConfig: true })
    assertIdle()
  } catch (error) {
    appUpdateInstalling.value = false
    throw error
  }
}
