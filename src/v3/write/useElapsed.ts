import { onBeforeUnmount, ref, watch } from 'vue'

/** 从 startedAt 起过了多久，每秒更新；没有开始时间就不走表。 */
export function useElapsed(startedAt: () => number | undefined) {
  const text = ref('')
  let timer: ReturnType<typeof setInterval> | undefined
  const stop = () => { clearInterval(timer); timer = undefined }
  watch(startedAt, from => {
    stop()
    if (!from) { text.value = ''; return }
    const update = () => {
      const seconds = Math.max(0, Math.floor((Date.now() - from) / 1000))
      text.value = seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`
    }
    update()
    timer = setInterval(update, 1000)
  }, { immediate: true })
  onBeforeUnmount(stop)
  return text
}
