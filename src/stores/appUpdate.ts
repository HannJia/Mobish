import { computed, onScopeDispose, ref } from 'vue'
import { defineStore } from 'pinia'
import { version } from '../../package.json'
import type { AppUpdateState } from '@/types/update'
import { appUpdateInstalling } from '@/services/appLifecycle'
import { IS_WEB_BUILD } from '@/services/features'

// 网页版没有安装更新：发现服务器上有更高版本时，只提示保存后刷新。
function newer(candidate: string, current: string) {
  const a = candidate.split('.').map(Number), b = current.split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
  }
  return false
}

export const useAppUpdateStore = defineStore('app-update', () => {
  const state = ref<AppUpdateState>({
    supported: false, manualOnly: false, portable: false, currentVersion: version, phase: 'unsupported', autoCheck: true,
    release: null, checkedAt: '', error: '', percent: 0, transferred: 0, total: 0, bytesPerSecond: 0, revision: -1,
  })
  const detailsOpen = ref(false)
  const dismissed = ref('')
  const webVersion = ref('')
  const webDismissed = ref('')
  let initialization: Promise<void> | null = null
  let unsubscribe: (() => void) | undefined
  const wake = () => { if (window.electronAPI?.updateWake) void run(window.electronAPI.updateWake) }
  async function checkWeb() {
    try {
      const response = await fetch('./version.json', { cache: 'no-store' })
      const latest = response.ok ? (await response.json() as { version?: unknown }).version : undefined
      if (typeof latest === 'string' && /^\d+(\.\d+)*$/.test(latest) && newer(latest, version)) webVersion.value = latest
    } catch { /* 离线或部署中：下次切回页面再查 */ }
  }
  const checkWebWhenVisible = () => { if (document.visibilityState === 'visible') void checkWeb() }
  function apply(next: AppUpdateState) {
    if (next.revision < state.value.revision) return
    state.value = next
    appUpdateInstalling.value = next.phase === 'installing'
  }
  async function run(action: () => Promise<AppUpdateState>) {
    try { apply(await action()) }
    catch {
      state.value = { ...state.value, error: '更新操作失败，请稍后重试或打开发布页。' }
      appUpdateInstalling.value = false
    }
  }
  function init(): Promise<void> {
    if (initialization) return initialization
    initialization = (async () => {
      if (IS_WEB_BUILD) {
        document.addEventListener('visibilitychange', checkWebWhenVisible)
        return checkWeb()
      }
      const api = window.electronAPI
      if (!api?.updateGetState || !api.onUpdateState) return
      unsubscribe = api.onUpdateState(apply)
      window.addEventListener('online', wake)
      await run(api.updateGetState)
    })()
    return initialization
  }
  const noticeKey = computed(() => `${state.value.release?.version}:${state.value.phase}`)
  const hasUpdate = computed(() => state.value.supported && (state.value.manualOnly || !state.value.autoCheck) && !!state.value.release
    && !['unsupported', 'current'].includes(state.value.phase))
  const showNotice = computed(() => state.value.supported && ['available', 'downloaded', 'error'].includes(state.value.phase)
    && !(state.value.phase === 'available' && state.value.autoCheck && state.value.release?.canDownload && !state.value.error)
    && dismissed.value !== noticeKey.value)
  function dismissNotice() { dismissed.value = noticeKey.value }
  const showWebNotice = computed(() => !!webVersion.value && webDismissed.value !== webVersion.value)
  function dismissWebNotice() { webDismissed.value = webVersion.value }
  async function check() {
    await init()
    if (state.value.supported) await run(() => window.electronAPI!.updateCheck())
  }
  async function download() { await run(() => window.electronAPI!.updateDownload()) }
  async function cancel() { await run(() => window.electronAPI!.updateCancel()) }
  async function install() { await run(() => window.electronAPI!.updateInstall()) }
  async function setAutoCheck(enabled: boolean) { await run(() => window.electronAPI!.updateSetAutoCheck(enabled)) }
  async function openRelease() {
    try { await window.electronAPI?.updateOpenRelease?.() }
    catch { state.value = { ...state.value, error: '无法打开发布页，请检查默认浏览器设置。' } }
  }
  onScopeDispose(() => {
    unsubscribe?.()
    window.removeEventListener('online', wake)
    document.removeEventListener('visibilitychange', checkWebWhenVisible)
  })
  return {
    state, init, detailsOpen, hasUpdate, showNotice, dismissNotice, check, download, cancel, install, setAutoCheck, openRelease,
    webVersion, showWebNotice, dismissWebNotice,
  }
})
