import { computed, reactive, ref, shallowReactive } from 'vue'
import { defineStore } from 'pinia'
import { cloudRequest, CloudApiError, confirmOfficialSyncTarget } from '@/services/cloudSyncApi'
import { CLOUD_SYNC_AVAILABLE, SELF_HOSTED_SYNC_AVAILABLE } from '@/services/features'
import { officialTransport, selfHostedTransport } from '@/services/syncTransport'
import { deleteRestoreCatalog, getCachedPart, knowledgePartRefs, loadRestoreCatalogs, parseKnowledgeEntry,
  pruneCachedParts, saveRestoreCatalog, type RestoreCatalog } from '@/services/knowledgeParts'
import { createKnowledgeQueue, type KnowledgePartStatus } from '@/services/knowledgeTransferQueue'
import {
  DEFAULT_SYNC_ENDPOINT, normalizeSyncEndpoint, isOfficialSyncEndpoint, syncIdentity, emptySyncState, projectDocuments, hashPayload,
  parseCloudDocument, documentTitle, decideSync, mergeCloudDocuments, canSyncKnowledgeMergeDeletion,
  type CloudSession, type CloudUser, type CloudRecord, type SyncState, type SyncConflict,
  type CloudAccount, type CloudAccountSession, type CloudEmailPurpose,
} from '@/services/cloudSyncModel'
import { readCloudState, readCloudConflicts, persistCloudState, listLocalKnowledgeDuplicates,
  readLocalKnowledgeMergePreview, commitLocalKnowledgeMerge } from '@/services/db/cloudSync'
import type { KnowledgeMergeConfirmation, KnowledgeMergeSelection } from '@/services/knowledgeDuplicateMerge'
import { downloadProjectBackup } from '@/services/projectBackup'
import { adoptProjectSnapshot, captureProjectSnapshot, flushProjectState } from '@/services/projectSnapshot'
import { retainProjectRestorePoint } from '@/services/database'
import { cloudApplyBusy, cloudPreferencesBusy, appUpdateInstalling, activeAutonomousRunCount, activeMemoryRunCount } from '@/services/appLifecycle'
import { chapterBackgroundQueue } from '@/services/aiTaskQueue'
import { activeAiCount } from '@/services/aiActivity'
import { exportProjectSnapshot, projectTransferBusy } from '@/services/projectTransfer'

const SESSION_KEY = 'mojian-v3-cloud-session'
export const AUTO_SYNC_INTERVAL_MS = 5 * 60_000
export const AUTO_SYNC_MIN_GAP_MS = 60_000
const CLOSE_SYNC_BUDGET_MS = 1500
const STORAGE_NOT_VERIFIED = '存储连接未通过测试'
const OTHER_STORAGE = '这个书架已经绑定到另一个存储，请先解除绑定。'

const EMAIL_ACCOUNTS = 'email-account-v1'
type SyncDenial = 'EMAIL_VERIFICATION_REQUIRED' | 'ACCOUNT_DELETING'
type AuthResponse = Omit<CloudSession, 'endpoint'> & { account?: CloudAccount; recoveryCode?: string; mailSent?: boolean }

async function readServerFeatures(target: string) {
  return cloudRequest<{ features?: string[] }>(target, 'health')
    .then(({ features }) => Array.isArray(features) ? features : [])
    .catch((): string[] => [])
}

function deviceName() {
  if (!window.electronAPI) return '墨笔生花 网页版'
  const ua = navigator.userAgent
  const platform = ua.includes('Windows') ? 'Windows' : ua.includes('Macintosh') ? 'macOS' : 'Linux'
  return `墨笔生花 桌面版（${platform}）`
}

export const useCloudSyncStore = defineStore('cloudSync', () => {
  const state = ref<SyncState>(emptySyncState())
  const session = ref<CloudSession | null>(null)
  const serverFeatures = ref<string[]>([])
  const account = ref<CloudAccount | null>(null)
  const syncDenial = ref<SyncDenial | null>(null)
  const storageConfig = ref<StorageSyncConfig | null>(null)
  const conflicts = ref<SyncConflict[]>([])
  const initialized = ref(false)
  const busy = ref(false)
  const error = ref('')
  const pendingDownloads = ref(0)
  const transferring = ref(false)
  const offline = ref(navigator.onLine === false)
  const deferredKnowledge = ref(false)
  const restores = shallowReactive(new Map<string, { catalog: RestoreCatalog; statuses: Map<string, KnowledgePartStatus> }>())
  let knowledgeQueue: ReturnType<typeof createKnowledgeQueue> | undefined
  let restoresLoaded = Promise.resolve()
  const knowledgeTransfer = ref<Readonly<{
    key: string; title: string; direction: 'download' | 'upload'; done: number; total: number
  }> | null>(null)
  const phase = ref<'signed-out' | 'paused' | 'syncing' | 'synced' | 'waiting' | 'error'>('signed-out')
  const endpoint = ref(DEFAULT_SYNC_ENDPOINT)
  let generation = 0
  let abort: AbortController | null = null
  let running: Promise<boolean> | null = null
  let operation: Promise<unknown> | null = null
  let projectApply: Promise<void> | null = null
  let closing = false
  let timer: ReturnType<typeof setInterval> | undefined
  let lastFinishedAt = 0
  let scheduled: ReturnType<typeof setTimeout> | undefined
  const pendingConflicts = computed(() => conflicts.value.filter(item => !item.resolution))
  const pendingUploads = computed(() => state.value.pendingUploads || [])
  const selfHosted = computed(() => state.value.binding?.userId === 'self-hosted')
  const targetReady = computed(() => selfHosted.value
    ? SELF_HOSTED_SYNC_AVAILABLE && Boolean(window.electronAPI?.storageSyncGetConfig)
      && storageConfig.value?.verified && storageConfig.value.targetId === state.value.binding!.endpoint
    : CLOUD_SYNC_AVAILABLE && Boolean(session.value))
  const emailPurpose = computed<CloudEmailPurpose>(() => account.value?.email ? 'change' : account.value?.emailRequired ? 'verify' : 'bind')
  const syncBlockReason = computed(() => {
    if (!syncDenial.value && account.value?.canSync !== false) return ''
    return (syncDenial.value ? syncDenial.value === 'ACCOUNT_DELETING' : account.value?.status === 'deleting')
      ? '账号正在注销，暂停同步' : '验证邮箱后才能同步'
  })
  const restoringLibraries = computed(() => {
    if (!state.value.enabled || selfHosted.value) return []
    return [...restores.values()].map(({ catalog, statuses }) => {
      const entries = catalog.entries.map(({ entryId, title, category, hash }) => ({
        entryId, title, category, hash, status: statuses.get(hash) ?? 'missing',
      }))
      return {
        key: catalog.knowledgeKey, id: catalog.knowledgeKey.slice('knowledge:'.length), name: catalog.name,
        version: catalog.version, entries, done: entries.filter(entry => entry.status === 'ready').length, total: entries.length,
      }
    })
  })
  const restoringKnowledgeIds = computed(() => new Set(restoringLibraries.value.map(library => library.id)))
  const statusText = computed(() => {
    if (selfHosted.value) {
      if (!targetReady.value) return STORAGE_NOT_VERIFIED
      if (!state.value.enabled) return '同步已暂停'
    } else {
      if (!session.value) return '未登录云同步'
      if (syncBlockReason.value) return syncBlockReason.value
      if (!state.value.enabled) return '云同步已暂停'
    }
    if (busy.value) {
      const part = knowledgeTransfer.value
      return part?.total ? `正在${part.direction === 'download' ? '下载' : '上传'}知识库「${part.title}」${part.done}/${part.total}` : '正在同步'
    }
    if (error.value) return '同步未完成'
    const libraries = restoringLibraries.value
    if (libraries.length || deferredKnowledge.value) {
      const done = libraries.reduce((sum, library) => sum + library.done, 0)
      const total = libraries.reduce((sum, library) => sum + library.total, 0)
      return `正在恢复知识库 ${done}/${total} 节`
    }
    if (pendingUploads.value.length) return pendingUploads.value.length + ' 项本机内容待确认上传'
    if (pendingConflicts.value.length) return `${pendingConflicts.value.length} 项版本冲突`
    if (pendingDownloads.value) return `${pendingDownloads.value} 项${selfHosted.value ? '存储里的' : '云端'}更新待合并`
    return phase.value === 'synced' ? '已同步' : '等待同步'
  })

  function safeView() {
    const path = window.location.hash.replace(/^#/, '').split('?')[0]
    return ['', '/', '/settings'].includes(path)
  }
  function localWorkBusy() {
    return activeAiCount.value > 0 || activeAutonomousRunCount.value > 0 || activeMemoryRunCount.value > 0 || chapterBackgroundQueue.pendingCount > 0
      || projectTransferBusy.value || appUpdateInstalling.value
  }
  async function capture() {
    return captureProjectSnapshot()
  }
  async function flush() {
    await flushProjectState()
  }
  async function listKnowledgeDuplicates() {
    await flush()
    return listLocalKnowledgeDuplicates()
  }
  async function getKnowledgeMergePreview(selection: KnowledgeMergeSelection) {
    await flush()
    return readLocalKnowledgeMergePreview(selection)
  }
  async function confirmKnowledgeMerge(confirmation: KnowledgeMergeConfirmation, signal?: AbortSignal) {
    const result = await exclusively(async () => {
      if (localWorkBusy() || cloudApplyBusy.value) throw new Error('请等待当前项目操作结束后再合并知识库。')
      cloudApplyBusy.value = true
      try {
        signal?.throwIfAborted()
        await flush()
        const committed = await commitLocalKnowledgeMerge(confirmation, signal)
        adoptProjectSnapshot(committed.project)
        state.value = committed.state
        return committed.result
      } finally { cloudApplyBusy.value = false }
    })
    if (initialized.value) schedule()
    return result
  }
  async function writeSession(value: CloudSession | null) {
    if (window.electronAPI?.cloudSessionWrite) await window.electronAPI.cloudSessionWrite(value)
    else if (value) sessionStorage.setItem(SESSION_KEY, JSON.stringify(value))
    else sessionStorage.removeItem(SESSION_KEY)
  }
  function assertBinding(value: CloudSession) {
    const owner = state.value.binding
    if (owner && (owner.userId !== value.user.id || owner.endpoint !== value.endpoint)) {
      throw new Error(`当前本地书架已绑定账号 ${owner.username}。为避免串号上传，请登录原账号；另一账号请使用独立的系统用户环境。`)
    }
  }
  async function readAccount(auth: CloudSession, signal?: AbortSignal) {
    const { user: _user, ...next } = await cloudRequest<CloudAccount & { user: CloudUser }>(
      auth.endpoint, 'account/me', { token: auth.token, signal })
    account.value = next
    syncDenial.value = null
  }
  async function loadAccount(auth: CloudSession) {
    serverFeatures.value = await readServerFeatures(auth.endpoint)
    if (session.value?.token === auth.token && serverFeatures.value.includes(EMAIL_ACCOUNTS)) await readAccount(auth).catch(() => undefined)
  }
  // 未登录时也要知道服务器支不支持邮箱账号，登录框据此显示「账号或邮箱」和邮箱找回。
  async function checkServer() {
    if (!session.value) serverFeatures.value = await readServerFeatures(accountTarget())
  }
  async function refreshAccount() {
    await exclusively(async () => {
      const auth = session.value
      if (auth && serverFeatures.value.includes(EMAIL_ACCOUNTS)) await readAccount(auth)
    })
    schedule()
  }
  async function handleSyncRestriction(cause: unknown, signal?: AbortSignal) {
    if (!(cause instanceof CloudApiError) || cause.status !== 403) return false
    const detail = cause.data?.detail
    if (detail !== 'EMAIL_VERIFICATION_REQUIRED' && detail !== 'ACCOUNT_DELETING') return false
    syncDenial.value = detail
    await readAccount(session.value!, signal).catch(() => undefined)
    return true
  }
  function canTransferKnowledge() {
    return state.value.enabled && !selfHosted.value && !closing && !offline.value && !syncBlockReason.value
      && session.value !== null && session.value.expiresAt > Date.now()
  }
  function getKnowledgeQueue() {
    return knowledgeQueue ??= createKnowledgeQueue({
      part: (key, version, part, signal) => officialTransport(session.value!).knowledge!.part(key, version, part, signal),
      isOnline: canTransferKnowledge,
      onChange(catalog, hash, status) {
        const restore = restores.get(catalog.knowledgeKey)
        if (restore?.catalog === catalog) restore.statuses.set(hash, status)
      },
      async onComplete(catalog) {
        const version = generation
        await running
        if (version === generation && canTransferKnowledge() && safeView() && restores.get(catalog.knowledgeKey)?.catalog === catalog) {
          await syncProject()
        }
      },
      onStale(catalog) { void removeRestore(catalog) },
    })
  }
  function addRestore(catalog: RestoreCatalog) {
    const restore = { catalog, statuses: reactive(new Map<string, KnowledgePartStatus>()) }
    restores.set(catalog.knowledgeKey, restore)
    return restore
  }
  async function removeRestore(catalog: RestoreCatalog) {
    const { identity, userId, knowledgeKey } = catalog
    if (restores.get(knowledgeKey)?.catalog !== catalog) return
    restores.delete(knowledgeKey)
    knowledgeQueue?.cancel(catalog)
    await deleteRestoreCatalog(identity, userId, knowledgeKey)
  }
  function resumeKnowledgeTransfers() {
    if (canTransferKnowledge()) knowledgeQueue?.resume()
  }
  function onOnline() {
    offline.value = navigator.onLine === false
    resumeKnowledgeTransfers()
    schedule()
  }
  function onOffline() { offline.value = navigator.onLine === false }
  async function openRestoringEntry(knowledgeId: string, entryId: string) {
    await restoresLoaded
    const restore = restores.get(`knowledge:${knowledgeId}`)
    const entry = restore?.catalog.entries.find(entry => entry.entryId === entryId)
    if (!state.value.enabled || !restore || !entry) throw new Error('找不到正在恢复的知识库条目。')
    const cached = await getCachedPart(entry.hash)
    if (cached?.byteLength === entry.partBytes) return parseKnowledgeEntry(cached, entryId)
    if (offline.value) throw new Error('联网后可以读这一节。')
    if (requireAccountSession().expiresAt <= Date.now()) throw new Error('登录已过期，请重新登录。')
    if (syncBlockReason.value) throw new Error(syncBlockReason.value)
    resumeKnowledgeTransfers()
    return parseKnowledgeEntry(await getKnowledgeQueue().prioritize(restore.catalog, entry.hash), entryId)
  }
  async function initialize() {
    if (initialized.value) return
    try {
      state.value = await readCloudState()
      const binding = state.value.binding
      endpoint.value = binding && !selfHosted.value ? normalizeSyncEndpoint(binding.endpoint) : DEFAULT_SYNC_ENDPOINT
      conflicts.value = await readCloudConflicts()
      const api = window.electronAPI
      if (SELF_HOSTED_SYNC_AVAILABLE && api?.storageSyncGetConfig) {
        storageConfig.value = await api.storageSyncGetConfig().catch(() => null)
      }
      if (CLOUD_SYNC_AVAILABLE && !selfHosted.value) {
        if (state.value.enabled && binding) {
          // 读本机恢复目录、逐节查缓存都在后台，不耽误启动；同步已经登记过的库以同步为准。
          restoresLoaded = loadRestoreCatalogs(syncIdentity(binding.endpoint), binding.userId).then(catalogs => {
            for (const catalog of catalogs) {
              if (!restores.has(catalog.knowledgeKey)) void getKnowledgeQueue().enqueue(addRestore(catalog).catalog)
            }
          }, () => undefined)
        }
        const saved = api?.cloudSessionRead
          ? await api.cloudSessionRead()
          : JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null') as CloudSession | null
        if (saved) {
          saved.endpoint = normalizeSyncEndpoint(saved.endpoint)
          assertBinding(saved)
          endpoint.value = saved.endpoint
        }
        // 官方地址：后台确认域名和旧 IP 是不是同一台服务，确认前请求照旧发到 IP，不耽误启动。
        if (isOfficialSyncEndpoint(endpoint.value)) void confirmOfficialSyncTarget()
        if (saved && saved.expiresAt > Date.now()) {
          session.value = saved
          resumeKnowledgeTransfers()
          // 后台读服务器能力和账号状态，不耽误启动；没读到时，同步被服务器拒绝（403）后再补读。
          void loadAccount(saved)
        }
      }
      phase.value = targetReady.value ? (state.value.enabled ? 'waiting' : 'paused') : 'signed-out'
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '同步登录信息加载失败，请重新登录。'
    } finally {
      initialized.value = true
      // 每次同步都要给整个项目做快照并核对云端清单，项目大时要几十秒：定时同步放宽到 5 分钟，
      // 切页、窗口获得焦点、网络恢复时也会触发，但距上次同步结束不到 1 分钟就不再自动开始。
      timer = setInterval(schedule, AUTO_SYNC_INTERVAL_MS)
      window.addEventListener('online', onOnline)
      window.addEventListener('offline', onOffline)
      window.addEventListener('focus', schedule)
      schedule()
    }
  }
  function schedule() {
    if (closing || !safeView() || !state.value.enabled || !targetReady.value || syncBlockReason.value || busy.value || running || operation || scheduled) return
    if (Date.now() - lastFinishedAt < AUTO_SYNC_MIN_GAP_MS) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      if (safeView()) void syncNow()
    }, 1000)
  }
  async function exclusively<T>(action: () => Promise<T>): Promise<T> {
    if (closing || busy.value || operation || cloudPreferencesBusy.value) throw new Error('请等待当前同步操作结束。')
    busy.value = true
    const task = Promise.resolve().then(action)
    operation = task
    try { return await task }
    finally { operation = null; busy.value = false }
  }
  function accountTarget(username?: string) {
    if (!initialized.value) throw new Error('正在读取本机同步配置，请稍后再试。')
    if (selfHosted.value) throw new Error('这个书架正在同步到你自己的存储，请先解除绑定。')
    if (!CLOUD_SYNC_AVAILABLE) throw new Error('这个版本还没有开放云同步。')
    const target = normalizeSyncEndpoint(endpoint.value)
    const binding = state.value.binding
    if (binding && target !== binding.endpoint) {
      throw new Error('本机书架已绑定其他同步服务器，请恢复原服务器地址后登录。')
    }
    if (binding && username !== undefined && !username.includes('@') && username.trim().toLowerCase() !== binding.username) {
      throw new Error(`当前本地书架已绑定账号 ${binding.username}，请登录原账号。`)
    }
    return target
  }
  async function signIn(mode: 'login' | 'register', username: string, password: string, invite: string, email?: string) {
    const result = await exclusively(async () => {
      const target = accountTarget(username)
      const features = await readServerFeatures(target)
      let response: AuthResponse
      if (!features.includes(EMAIL_ACCOUNTS)) {
        response = await cloudRequest(target, `auth/${mode}`, { body: { username, password, invite } })
      } else if (mode === 'login') {
        response = await cloudRequest(target, 'account/login', { body: { identifier: username, password, deviceName: deviceName() } })
      } else {
        if (!email) throw new Error('请输入邮箱。')
        response = await cloudRequest(target, 'account/register', { body: { username, email, password, invite, deviceName: deviceName() } })
      }
      const clean: CloudSession = { endpoint: target, token: response.token, expiresAt: response.expiresAt, user: response.user }
      try {
        assertBinding(clean)
        await writeSession(clean)
      } catch (cause) {
        void cloudRequest(target, 'auth/logout', { token: clean.token, body: {} }).catch(() => undefined)
        throw cause
      }
      serverFeatures.value = features
      syncDenial.value = null
      account.value = response.account ?? null
      session.value = clean
      resumeKnowledgeTransfers()
      error.value = ''
      phase.value = state.value.enabled && !syncBlockReason.value ? 'waiting' : 'paused'
      return response
    })
    schedule()
    return result
  }
  async function authenticate(mode: 'login' | 'register', username: string, password: string, invite = '') {
    return (await signIn(mode, username, password, invite)).recoveryCode || ''
  }
  async function registerEmail(username: string, email: string, password: string, invite: string) {
    const { recoveryCode, mailSent = false } = await signIn('register', username, password, invite, email)
    return { recoveryCode: recoveryCode!, mailSent }
  }
  function requireAccountSession() {
    if (!session.value) throw new Error('请先登录。')
    return session.value
  }
  function accountRequest<T>(path: string, body?: unknown) {
    const auth = requireAccountSession()
    return cloudRequest<T>(auth.endpoint, `account/${path}`, { token: auth.token, body })
  }
  async function updateAccount(action: () => Promise<void>) {
    await exclusively(async () => {
      const auth = requireAccountSession()
      await action()
      await readAccount(auth)
    })
    schedule()
  }
  function sendEmailCode(email: string, purpose: CloudEmailPurpose, currentPassword?: string) {
    return exclusively(() => accountRequest<{ accepted: boolean }>('email/send', { email, purpose, currentPassword }))
  }
  async function verifyEmail(email: string, purpose: CloudEmailPurpose, code: string) {
    await exclusively(async () => {
      account.value = await accountRequest<CloudAccount>('email/verify', { email, purpose, code })
      syncDenial.value = null
    })
    schedule()
  }
  function forgotPassword(email: string) {
    return cloudRequest<{ accepted: boolean }>(accountTarget(), 'account/password/forgot', { body: { email } })
  }
  function resetPassword(email: string, code: string, password: string) {
    return exclusively(async () => {
      const { recoveryCode } = await cloudRequest<{ recoveryCode: string }>(
        accountTarget(), 'account/password/reset', { body: { email, code, password } })
      await clearRevokedSession('密码已重置，旧登录已失效；本机凭据清理失败，请重新登录。')
      return { recoveryCode }
    })
  }
  async function listSessions() {
    return (await accountRequest<{ sessions: CloudAccountSession[] }>('sessions')).sessions
  }
  function revokeSession(item: CloudAccountSession) {
    return exclusively(async () => {
      await accountRequest('sessions/revoke', { sessionId: item.id })
      if (item.current) await clearRevokedSession('当前登录已撤销；本机凭据清理失败，请重新登录。')
    })
  }
  function requestDeletion(currentPassword: string) {
    return updateAccount(async () => {
      await accountRequest('delete', { currentPassword })
      syncDenial.value = 'ACCOUNT_DELETING'
    })
  }
  function cancelDeletion() {
    return updateAccount(async () => { await accountRequest('delete/cancel', {}) })
  }
  function cancelSync() {
    knowledgeQueue?.pause()
    generation++
    abort?.abort()
    clearTimeout(scheduled)
    scheduled = undefined
  }
  async function stop() {
    cancelSync()
    await running
  }
  function forgetSession() {
    knowledgeQueue?.pause()
    session.value = null
    account.value = null
    syncDenial.value = null
    phase.value = 'signed-out'
  }
  async function clearRevokedSession(cleanupError: string) {
    await stop()
    forgetSession()
    error.value = ''
    try { await writeSession(null) }
    catch { error.value = cleanupError }
  }
  async function logout() {
    if (!CLOUD_SYNC_AVAILABLE) return
    await exclusively(async () => {
      await stop()
      const old = session.value
      await writeSession(null)
      forgetSession()
      error.value = ''
      if (old) void cloudRequest(old.endpoint, 'auth/logout', { token: old.token, body: {} }).catch(() => undefined)
    })
  }
  function requireStorageSync() {
    const api = window.electronAPI
    if (!SELF_HOSTED_SYNC_AVAILABLE || !api?.storageSyncGetConfig) throw new Error('这个版本还没有开放自带存储同步。')
    if (!initialized.value) throw new Error('正在读取本机同步配置，请稍后再试。')
    return api
  }
  async function refreshStorageConfig() {
    const api = requireStorageSync()
    return exclusively(async () => {
      storageConfig.value = await api.storageSyncGetConfig!()
      return storageConfig.value
    })
  }
  async function saveStorageConfig(input: StorageSyncInput) {
    const api = requireStorageSync()
    return exclusively(async () => {
      if (selfHosted.value && state.value.enabled) throw new Error('请先暂停同步再修改存储设置。')
      storageConfig.value = selfHosted.value
        ? await api.storageSyncConfigure(input, state.value.binding!.endpoint)
        : await api.storageSyncConfigure(input)
      return storageConfig.value
    })
  }
  async function testStorage() {
    const api = requireStorageSync()
    return exclusively(async () => {
      storageConfig.value = await api.storageSyncTest()
      return storageConfig.value
    })
  }
  async function clearStorageConfig() {
    const api = requireStorageSync()
    await exclusively(async () => {
      if (selfHosted.value) throw new Error('请先解除这个书架的自带存储绑定。')
      await api.storageSyncClearConfig()
      storageConfig.value = null
    })
  }
  async function unbindSelfHosted() {
    requireStorageSync()
    await exclusively(async () => {
      if (!selfHosted.value) return
      if (state.value.enabled) throw new Error('请先暂停同步再解除绑定。')
      await stop()
      const next = { ...emptySyncState(), knowledgeMergeDeletions: {} }
      const superseded = pendingConflicts.value.map(item => ({ ...item, resolution: 'superseded' as const }))
      await persistCloudState(next, superseded)
      state.value = next
      conflicts.value = await readCloudConflicts()
      pendingDownloads.value = 0
      phase.value = session.value ? 'paused' : 'signed-out'
      error.value = ''
    })
  }
  async function updateEnabled(enabled: boolean, bindStorage: boolean) {
    if (bindStorage || selfHosted.value) requireStorageSync()
    await exclusively(async () => {
      await stop()
      const next = JSON.parse(JSON.stringify(state.value)) as SyncState
      if (bindStorage) {
        if (next.binding && !selfHosted.value) throw new Error('这个书架已经绑定了云同步账号，不能同时同步到自己的存储。')
        const config = storageConfig.value
        if (!config?.verified) throw new Error(STORAGE_NOT_VERIFIED)
        if (next.binding && next.binding.endpoint !== config.targetId) throw new Error(OTHER_STORAGE)
        let username: string
        if (config.kind === 'webdav') {
          const url = new URL(config.url)
          username = url.host + url.pathname
        } else {
          username = config.prefix ? config.bucket + '/' + config.prefix : config.bucket
        }
        next.binding = { endpoint: config.targetId, userId: 'self-hosted', username }
      } else if (enabled && selfHosted.value) {
        if (!targetReady.value) throw new Error(STORAGE_NOT_VERIFIED)
      } else if (enabled) {
        if (!CLOUD_SYNC_AVAILABLE || !session.value) throw new Error('请先登录。')
        if (syncBlockReason.value) throw new Error(syncBlockReason.value)
        assertBinding(session.value)
        next.binding = { endpoint: session.value.endpoint, userId: session.value.user.id, username: session.value.user.username }
      }
      next.enabled = enabled
      await persistCloudState(next)
      state.value = next
      phase.value = enabled ? 'waiting' : 'paused'
      error.value = ''
    })
    if (enabled) await syncNow()
  }
  function setEnabled(enabled: boolean) {
    return updateEnabled(enabled, false)
  }
  function enableSelfHosted() {
    return updateEnabled(true, true)
  }
  function checkedRecord(raw: CloudRecord, payload = false): CloudRecord {
    if (!raw || typeof raw.key !== 'string' || !/^(novel|knowledge|inspiration):[^\x00-\x1f\x7f]{1,200}$/.test(raw.key)
      || !Number.isSafeInteger(raw.version) || raw.version < 1
      || (raw.hash !== null && !/^[a-f0-9]{64}$/.test(raw.hash))
      || !Number.isFinite(raw.bytes) || !Number.isFinite(raw.updatedAt)
      || (payload && raw.payload !== null && typeof raw.payload !== 'string')) throw new Error('云端同步记录格式错误。')
    return raw
  }
  async function transferDocument<T>(action: () => Promise<T>): Promise<T> {
    transferring.value = true
    try { return await action() }
    finally { transferring.value = false }
  }
  async function transferKnowledge<T>(key: string, title: string, direction: 'download' | 'upload',
    action: (progress: (done: number, total: number, title?: string) => void) => Promise<T>): Promise<T> {
    knowledgeTransfer.value = { key, title, direction, done: 0, total: 0 }
    try {
      return await action((done, total, remoteTitle) => {
        if (remoteTitle !== undefined) title = remoteTitle
        knowledgeTransfer.value = { key, title, direction, done, total }
      })
    } finally { knowledgeTransfer.value = null }
  }
  async function syncNow() {
    if (selfHosted.value) requireStorageSync()
    if (!closing) {
      resumeKnowledgeTransfers()
      await syncProject()
    }
  }
  async function applyCloudProject(next: SyncState, conflicts: SyncConflict[], project?: Awaited<ReturnType<typeof capture>>) {
    const task = persistCloudState(next, conflicts, project).then(() => {
      if (project) adoptProjectSnapshot(project)
    })
    projectApply = task
    try { await task } finally { projectApply = null }
  }
  function hasPendingLocalChanges(hashes: Map<string, string | null>, current: SyncState): boolean {
    const conflicts = new Set(pendingConflicts.value.map(item => item.key))
    const awaitingApproval = new Set((current.pendingUploads || []).map(item => item.key))
    const approved = new Set(current.approvedUploads || [])
    const mergeDeletions = current.knowledgeMergeDeletions || {}
    return [...new Set([...hashes.keys(), ...Object.keys(current.bases), ...Object.keys(mergeDeletions)])].some(key => {
      if (conflicts.has(key)) return false
      const base = current.bases[key]
      if (!base && awaitingApproval.has(key) && !approved.has(key)) return false
      return (hashes.get(key) ?? null) !== (base?.hash ?? null)
        || (!hashes.has(key) && !base && Object.prototype.hasOwnProperty.call(mergeDeletions, key))
    })
  }
  /** Returns whether sync ran or hit an error preparing its local snapshot. */
  async function syncProject(onlyIfLocalChanges = false): Promise<boolean> {
    if (running) return running
    if (busy.value || operation || cloudApplyBusy.value || cloudPreferencesBusy.value || !targetReady.value || syncBlockReason.value || !state.value.enabled) return false
    const version = generation
    const auth = selfHosted.value ? null : session.value
    const transport = auth ? officialTransport(auth) : selfHostedTransport(state.value.binding!.endpoint)
    const check = () => {
      signal.throwIfAborted()
      if (generation !== version) throw new Error('同步已停止。')
    }
    if (localWorkBusy()) { phase.value = 'waiting'; return false }
    abort = new AbortController()
    const signal = abort.signal
    let attempted = !onlyIfLocalChanges
    const startSync = () => {
      if (transport.knowledge) void pruneCachedParts()
      phase.value = 'syncing'
      error.value = ''
    }
    running = (async () => {
      busy.value = true
      if (attempted) startSync()
      if (auth) assertBinding(auth)
      await flush()
      check()
      const snapshot = await capture()
      const local = projectDocuments(snapshot)
      const hashes = new Map<string, string | null>()
      for (const [key, payload] of local) hashes.set(key, await hashPayload(payload))
      check()
      const next = JSON.parse(JSON.stringify(state.value)) as SyncState
      if (onlyIfLocalChanges) {
        if (!hasPendingLocalChanges(hashes, next)) return
        attempted = true
        startSync()
      }
      const manifest = await transport.manifest(signal)
      if (manifest.protocol !== 1 || !Array.isArray(manifest.records) || manifest.records.length > 2000) throw new Error('云端同步协议不兼容。')
      if (!manifest.features?.includes('inspiration')) throw new Error('同步服务器尚不支持灵感会话，请先更新服务端。本机内容已保留。')
      const knowledge = manifest.features.includes('knowledge-parts-v1') ? transport.knowledge : undefined
      const remote = new Map(manifest.records.map(raw => {
        const item = checkedRecord(raw)
        return [item.key, item] as const
      }))
      const updates = new Map<string, CloudRecord>()
      const newConflicts: SyncConflict[] = []
      const existing = new Set(pendingConflicts.value.map(item => item.key))
      const approved = new Set(next.approvedUploads || [])
      const acknowledgedBases = new Set(Object.keys(next.bases))
      const pushCandidates: string[] = []
      
      async function fetchRecord(key: string, record?: CloudRecord) {
        const raw = await transferDocument(async () => {
          if (knowledge && key.startsWith('knowledge:') && record?.hash) {
            const payload = local.get(key)
            const title = payload === undefined ? key : documentTitle(key, payload)
            const received = await transferKnowledge(key, title, 'download', progress => knowledge.pull(key, record.version, progress, signal))
            if (received) return received
          }
          return (await transport.pull([key], signal)).records?.[0]
        })
        const item = checkedRecord(raw, true)
        if (item.key !== key || await hashPayload(item.payload ?? null) !== item.hash) throw new Error('云端文档校验失败。')
        if (item.payload !== null) parseCloudDocument(key, item.payload!)
        return item
      }
      function conflict(key: string, item: CloudRecord, localPayload = local.get(key) ?? null) {
        newConflicts.push({ id: crypto.randomUUID(), key,
          title: documentTitle(key, localPayload ?? item.payload ?? null),
          local: localPayload, remote: item.payload ?? null, remoteHash: item.hash,
          remoteVersion: item.version, createdAt: new Date().toISOString() })
      }
      
      const restoring = new Set<string>()
      const readyRestores = new Map<string, RestoreCatalog>()
      function firstRestore(item: CloudRecord) {
        const { key, hash } = item
        return knowledge && key.startsWith('knowledge:') && hash !== null && !local.has(key)
          && !next.bases[key] && !existing.has(key) && !next.knowledgeMergeDeletions?.[key]
          && decideSync(null, item, undefined) === 'pull'
      }
      async function currentRestoreVersion<T>(key: string, action: () => Promise<T>) {
        try { return await action() }
        catch (cause) {
          if (!(cause instanceof CloudApiError) || cause.status !== 409) throw cause
          const restore = restores.get(key)
          if (restore) await removeRestore(restore.catalog)
          restoring.add(key)
        }
      }
      // Discover every restoring library before examining its dependents.
      for (const { catalog } of restores.values()) {
        const item = remote.get(catalog.knowledgeKey)
        if (!item || !firstRestore(item)) await removeRestore(catalog)
      }
      if (knowledge) {
        for (const item of remote.values()) {
          if (!firstRestore(item)) continue
          check()
          const { key, version, hash } = item
          let restore = restores.get(key)
          if (restore?.catalog.version !== version || restore.catalog.fullHash !== hash) {
            const directory = await currentRestoreVersion(key, () => knowledge.catalog(key, version, signal))
            check()
            if (restore) await removeRestore(restore.catalog)
            if (!directory) continue
            const { endpoint, userId } = next.binding!
            const catalog = { ...directory, identity: syncIdentity(endpoint), userId, knowledgeKey: key }
            // 目录存不进本机时不分节恢复，照旧整库下载。
            if (!await saveRestoreCatalog(catalog)) continue
            check()
            restore = addRestore(catalog)
          }
          await getKnowledgeQueue().enqueue(restore.catalog)
          if (knowledgePartRefs(restore.catalog).every(part => restore.statuses.get(part.hash) === 'ready')) {
            readyRestores.set(key, restore.catalog)
          } else restoring.add(key)
        }
      }

      // Fetch ready libraries first so a stale version also defers its dependents.
      for (const key of new Set([...readyRestores.keys(), ...local.keys(), ...Object.keys(next.bases), ...remote.keys()])) {
        check()
        if (localWorkBusy()) throw new Error('AI 或项目任务正在运行，已暂停同步，稍后自动重试。')
        if (existing.has(key) || restoring.has(key)) continue
        const item = remote.get(key)
        const mergeDeletion = next.knowledgeMergeDeletions?.[key]
        if (mergeDeletion && !local.has(key) && !next.bases[key] && item?.hash) {
          if (mergeDeletion.sourceHash !== item.hash) {
            conflict(key, await fetchRecord(key, item))
            continue
          }
          next.bases[key] = { hash: item.hash, version: item.version }
          acknowledgedBases.add(key)
        }
        const decision = decideSync(hashes.get(key) ?? null, item, next.bases[key])
        if (decision === 'same') {
          if (item) next.bases[key] = { hash: item.hash, version: item.version }
          if (mergeDeletion && item?.hash === null && !local.has(key)) delete next.knowledgeMergeDeletions![key]
        } else if (decision === 'push') {
          pushCandidates.push(key)
        } else if (decision === 'pull') {
          const restore = readyRestores.get(key)
          const latest = restore ? await currentRestoreVersion(key, () => fetchRecord(key, item)) : await fetchRecord(key, item)
          if (!latest) continue
          if (restore && latest.hash === null) await removeRestore(restore)
          if (restoring.size && latest.payload && !key.startsWith('knowledge:')) {
            const doc = parseCloudDocument(key, latest.payload)
            const linked = doc.kind === 'novel' ? doc.novel.knowledgeBaseIds : doc.kind === 'inspiration' ? doc.inspiration.knowledgeIds : null
            if (linked?.some(id => restoring.has(`knowledge:${id}`) && !local.has(`knowledge:${id}`))) continue
          }
          const currentDecision = decideSync(hashes.get(key) ?? null, latest, next.bases[key])
          if (currentDecision === 'same') next.bases[key] = { hash: latest.hash, version: latest.version }
          else if (currentDecision === 'pull') updates.set(key, latest)
          else conflict(key, latest)
        } else {
          conflict(key, await fetchRecord(key, item))
        }
      }
      
      deferredKnowledge.value = restoring.size > 0

      // Apply downloads first
      check()
      const canApply = !closing && updates.size > 0 && safeView() && !localWorkBusy()
      if (canApply) cloudApplyBusy.value = true
      try {
        // 没有要下载的内容时不再给整个项目重新拍一次快照。
        const current = updates.size ? (await flush(), check(), await capture()) : snapshot
        const currentDocs = projectDocuments(current)
        const accepted = new Map<string, string | null>()
        if (canApply && safeView() && !localWorkBusy()) {
          for (const [key, item] of updates) {
            if ((currentDocs.get(key) ?? null) !== (local.get(key) ?? null)) conflict(key, item, currentDocs.get(key) ?? null)
            else {
              accepted.set(key, item.payload ?? null)
              next.bases[key] = { hash: item.hash, version: item.version }
            }
          }
        }
        const project = accepted.size ? mergeCloudDocuments(current, accepted) : undefined
        if (project) await retainProjectRestorePoint(JSON.stringify(current))
        check()
        pendingDownloads.value = updates.size - accepted.size
        
        if (accepted.size > 0) {
          await applyCloudProject(next, newConflicts, project)
          state.value = next
          for (const [key, catalog] of readyRestores) {
            if (accepted.has(key)) await removeRestore(catalog)
          }
          conflicts.value = await readCloudConflicts()
        }
      } finally { cloudApplyBusy.value = false }
      
      // Phase 2: Push approved items after downloads applied
      check()
      if (pendingDownloads.value || cloudApplyBusy.value || localWorkBusy() || !safeView()) {
        // Defer push, update pending list
        await flush()
        check()
        const freshSnapshot = await capture()
        const freshLocal = projectDocuments(freshSnapshot)
        const freshHashes = new Map<string, string | null>()
        for (const [key, payload] of freshLocal) freshHashes.set(key, await hashPayload(payload))
        
        const newPending: Array<{ key: string; title: string; kind: 'novel' | 'knowledge' | 'inspiration' }> = []
        let deferredPush = false
        for (const key of pushCandidates) {
          const freshDecision = decideSync(freshHashes.get(key) ?? null, remote.get(key), next.bases[key])
          const optedIn = acknowledgedBases.has(key) || approved.has(key)
          if (freshDecision === 'push' && optedIn) deferredPush = true
          if (freshDecision === 'push' && !optedIn) {
            const payload = freshLocal.get(key) ?? null
            const kind = key.startsWith('novel:') ? 'novel' : key.startsWith('inspiration:') ? 'inspiration' : 'knowledge'
            newPending.push({ key, title: documentTitle(key, payload), kind })
          }
        }
        next.pendingUploads = newPending
        const locallyChanged = [...freshLocal.keys(), ...local.keys()].some(key => freshLocal.get(key) !== local.get(key))
        // 作者没勾选加入同步的本机内容不算未完成：照常记下同步时间，状态栏另外提示待确认上传。
        const complete = !deferredKnowledge.value && !deferredPush && !pendingDownloads.value && !pendingConflicts.value.length && !newConflicts.length && !locallyChanged
        if (complete) next.lastSync = new Date().toISOString()
        check()
        await persistCloudState(next, newConflicts)
        state.value = next
        if (auth && session.value?.user.id === auth.user.id) session.value.user.usedBytes = [...remote.values()].reduce((total, item) => total + item.bytes, 0)
        conflicts.value = await readCloudConflicts()
        phase.value = complete ? 'synced' : 'waiting'
        return
      }
      
      // Actually push approved candidates
      await flush()
      check()
      const freshSnapshot = await capture()
      const freshLocal = projectDocuments(freshSnapshot)
      const freshHashes = new Map<string, string | null>()
      for (const [key, payload] of freshLocal) freshHashes.set(key, await hashPayload(payload))
      
      const newPending: Array<{ key: string; title: string; kind: 'novel' | 'knowledge' | 'inspiration' }> = []
      const pushPriority = (key: string) => next.knowledgeMergeDeletions?.[key] ? 2 : key.startsWith('knowledge:') ? 0 : 1
      pushCandidates.sort((a, b) => pushPriority(a) - pushPriority(b))
      let blockedUpload = false
      for (const key of pushCandidates) {
        check()
        if (localWorkBusy() || !safeView()) { blockedUpload = true; break }
        // 作者还没选择加入同步的内容：直接列入待确认，不为它重新拍项目快照。
        if (!acknowledgedBases.has(key) && !approved.has(key)) {
          const payload = freshLocal.get(key) ?? null
          const kind = key.startsWith('novel:') ? 'novel' : key.startsWith('inspiration:') ? 'inspiration' : 'knowledge'
          newPending.push({ key, title: documentTitle(key, payload), kind })
          continue
        }
        await flush()
        const latestDocs = projectDocuments(await capture())
        freshLocal.clear()
        for (const [id, payload] of latestDocs) freshLocal.set(id, payload)
        freshHashes.set(key, await hashPayload(freshLocal.get(key) ?? null))
        check()
        const freshDecision = decideSync(freshHashes.get(key) ?? null, remote.get(key), next.bases[key])
        if (freshDecision !== 'push') continue
        const mergeDeletion = next.knowledgeMergeDeletions?.[key]
        if (mergeDeletion && !freshLocal.has(key)) {
          const blocked = new Set([...existing, ...newConflicts.map(item => item.key)])
          if (!await canSyncKnowledgeMergeDeletion(mergeDeletion, freshLocal, remote, blocked)) {
            blockedUpload = true
            continue
          }
        }

        const outgoingPayload = freshLocal.get(key) ?? null
        const doc = outgoingPayload === null ? null : parseCloudDocument(key, outgoingPayload)
        if (doc) {
          const linked = doc.kind === 'novel' ? doc.novel.knowledgeBaseIds || [] : doc.kind === 'inspiration' ? doc.inspiration.knowledgeIds || [] : []
          if (linked.some(id => freshLocal.has('knowledge:' + id) && !next.bases['knowledge:' + id]?.hash)) {
            error.value = '部分作品引用的本机知识库尚未加入同步，请先选择相关知识库。'
            blockedUpload = true
            continue
          }
        }
        if ((projectDocuments(await capture()).get(key) ?? null) !== outgoingPayload) { blockedUpload = true; continue }
        check()
        if (localWorkBusy() || !safeView()) { blockedUpload = true; break }
        try {
          const baseVersion = next.bases[key]?.version || 0
          const response = await transferDocument(async () => {
            if (knowledge && doc?.kind === 'knowledge' && outgoingPayload !== null) {
              const result = await transferKnowledge(key, doc.knowledge.name, 'upload',
                progress => knowledge.push({ key, baseVersion, payload: outgoingPayload }, progress, signal))
              if (result) return result
            }
            return transport.push({ key, baseVersion, payload: outgoingPayload }, signal)
          })
          const accepted = checkedRecord(response.record)
          if (accepted.key !== key || accepted.hash !== (freshHashes.get(key) ?? null)) throw new Error('云端写入结果校验失败。')
          next.bases[key] = { hash: accepted.hash, version: accepted.version }
          remote.set(key, accepted)
          if (mergeDeletion && accepted.hash === null) delete next.knowledgeMergeDeletions![key]
        } catch (cause) {
          if (!(cause instanceof CloudApiError) || cause.status !== 409 || cause.data?.detail === 'Knowledge parts are missing') throw cause
          conflict(key, await fetchRecord(key), freshLocal.get(key) ?? null)
        }
      }
      
      next.pendingUploads = newPending
      const locallyChanged = [...freshLocal.keys(), ...local.keys()].some(key => freshLocal.get(key) !== local.get(key))
      const complete = !deferredKnowledge.value && !blockedUpload && !pendingDownloads.value && !pendingConflicts.value.length && !newConflicts.length && !locallyChanged
      if (complete) next.lastSync = new Date().toISOString()
      check()
      await persistCloudState(next, newConflicts)
      state.value = next
      if (auth && session.value?.user.id === auth.user.id) session.value.user.usedBytes = [...remote.values()].reduce((total, item) => total + item.bytes, 0)
      conflicts.value = await readCloudConflicts()
      phase.value = complete ? 'synced' : 'waiting'
    })().catch(async cause => {
      if (generation !== version) return
      attempted = true
      if (auth && await handleSyncRestriction(cause, signal)) {
        phase.value = syncBlockReason.value ? 'paused' : 'waiting'
        return
      }
      error.value = cause instanceof Error ? cause.message : '同步失败，本地内容已保留。'
      phase.value = 'error'
      if (auth && cause instanceof CloudApiError && cause.status === 401) {
        forgetSession()
        try { await writeSession(null) } catch { /* A stale encrypted token cannot authenticate. */ }
      }
    }).finally(() => {
      busy.value = false
      running = null
      abort = null
      if (attempted) lastFinishedAt = Date.now()
    }).then(() => attempted)
    return running
  }
  async function approveUploads(keys: string[]) {
    if (selfHosted.value) requireStorageSync()
    await exclusively(async () => {
      if (!targetReady.value || !state.value.enabled) throw new Error(selfHosted.value ? '请先测试存储连接并启用同步。' : '请先登录并启用云同步。')
      if (!safeView() || localWorkBusy() || cloudApplyBusy.value) throw new Error('请返回书架或设置页，等待 AI 和项目任务结束后批准上传。')
      
      const pending = state.value.pendingUploads || []
      const pendingKeys = new Set(pending.map(item => item.key))
      const invalidKeys = keys.filter(key => !pendingKeys.has(key))
      if (invalidKeys.length) throw new Error(`无效的待上传文档：${invalidKeys.join(', ')}`)
      
      await flush()
      const snapshot = await capture()
      const local = projectDocuments(snapshot)
      
      // Approve dependencies for novels and inspiration before persisting consent.
      const approved = new Set([...(state.value.approvedUploads || []), ...keys])
      
      for (const key of keys) {
        const payload = local.get(key)
        if (!payload) continue
        const doc = parseCloudDocument(key, payload)
        if (doc.kind === 'knowledge') continue
        const linked = doc.kind === 'novel' ? doc.novel.knowledgeBaseIds || [] : doc.inspiration.knowledgeIds || []
        
        for (const kbId of linked) {
          const kbKey = `knowledge:${kbId}`
          if (local.has(kbKey) && !state.value.bases[kbKey]?.hash && !approved.has(kbKey)) {
            const label = doc.kind === 'novel' ? `小说 "${doc.novel.title}"` : `灵感会话 "${doc.inspiration.title}"`
            throw new Error(`${label} 引用了未批准上传的本地知识库。请先批准相关知识库或解除引用。`)
          }
        }
      }
      
      const next = JSON.parse(JSON.stringify(state.value)) as SyncState
      next.approvedUploads = [...new Set([...(next.approvedUploads || []), ...keys])]
      next.pendingUploads = (next.pendingUploads || []).filter(item => !keys.includes(item.key))
      
      await persistCloudState(next)
      state.value = next
      error.value = ''
      phase.value = 'waiting'
    })
    await syncNow()
  }

  async function resolveConflict(id: string, choice: 'local' | 'remote') {
    if (selfHosted.value) requireStorageSync()
    if (busy.value || localWorkBusy() || !safeView()) throw new Error('请在书架或设置页、没有 AI 任务运行时处理冲突。')
    if (!targetReady.value) throw new Error(selfHosted.value ? STORAGE_NOT_VERIFIED : '请先登录。')
    if (syncBlockReason.value) throw new Error(syncBlockReason.value)
    const auth = selfHosted.value ? null : session.value
    if (auth) assertBinding(auth)
    const item = conflicts.value.find(conflict => conflict.id === id && !conflict.resolution)
    if (!item) return
    const transport = auth ? officialTransport(auth) : selfHostedTransport(state.value.binding!.endpoint)
    await exclusively(async () => {
      // exclusively schedules a microtask: recheck before taking ownership, without an await gap.
      if (localWorkBusy() || cloudApplyBusy.value || !safeView()) throw new Error('AI 或项目任务正在运行，请等待结束后再处理冲突。')
      cloudApplyBusy.value = true
      try {
      const latest = await transport.pull([item.key])
      if (closing) return
      const remote = checkedRecord(latest.records[0], true)
      if (remote.key !== item.key || await hashPayload(remote.payload ?? null) !== remote.hash) throw new Error('云端文档校验失败。')
      if (remote.payload !== null) parseCloudDocument(item.key, remote.payload!)
      if (remote.version !== item.remoteVersion) {
        await flush()
        const current = await capture()
        const currentPayload = projectDocuments(current).get(item.key) ?? null
        const latestPayload = remote.payload ?? null
        const refreshed = { ...item, id: crypto.randomUUID(), title: documentTitle(item.key, currentPayload ?? latestPayload),
          local: currentPayload, remote: latestPayload, remoteHash: remote.hash, remoteVersion: remote.version, createdAt: new Date().toISOString() }
        const currentState = JSON.parse(JSON.stringify(state.value)) as SyncState
        if (closing) return
        await persistCloudState(currentState, [{ ...item, resolution: 'superseded' }, refreshed])
        conflicts.value = await readCloudConflicts()
        throw new Error('云端版本又有更新，已刷新冲突记录，请重新选择。')
      }
      await flush()
      const current = await capture()
      const next = JSON.parse(JSON.stringify(state.value)) as SyncState
      next.bases[item.key] = { version: remote.version, hash: remote.hash }
      if (choice === 'remote' && next.knowledgeMergeDeletions?.[item.key]) delete next.knowledgeMergeDeletions[item.key]
      const project = choice === 'remote' ? mergeCloudDocuments(current, new Map([[item.key, remote.payload ?? null]])) : undefined
      if (project) await retainProjectRestorePoint(JSON.stringify(current))
      const currentPayload = projectDocuments(current).get(item.key) ?? null
      const archives: SyncConflict[] = [{ ...item, resolution: choice }]
      if (currentPayload !== item.local) archives.push({ ...item, id: crypto.randomUUID(), local: currentPayload, resolution: choice })
      if (closing) return
      await applyCloudProject(next, archives, project)
      state.value = next
      conflicts.value = await readCloudConflicts()
      error.value = ''
      phase.value = 'waiting'
      } catch (cause) {
        if (auth) await handleSyncRestriction(cause)
        throw cause
      } finally { cloudApplyBusy.value = false }
    })
    schedule()
  }
  async function exportConflict(id: string, side: 'local' | 'remote') {
    const item = conflicts.value.find(conflict => conflict.id === id)
    if (!item) return
    const project = mergeCloudDocuments(await exportProjectSnapshot(), new Map([[item.key, item[side]]]))
    downloadProjectBackup(project, `同步冲突-${side === 'local' ? '本机' : '云端'}-${item.createdAt.slice(0, 10)}.json`)
  }
  async function createInvite(uses = 1) {
    if (!session.value) throw new Error('请先登录。')
    return cloudRequest<{ code: string; uses: number; expiresInDays: number }>(session.value.endpoint, 'admin/invites', {
      token: session.value.token, body: { uses },
    })
  }
  async function recover(username: string, recoveryCode: string, password: string) {
    return cloudRequest<{ recoveryCode: string }>(accountTarget(username), 'auth/recover', { body: { username, recoveryCode, password } })
  }
  async function changePassword(currentPassword: string, password: string) {
    await exclusively(async () => {
      if (!session.value) throw new Error('请先登录。')
      if (password.length < 6 || password.length > 256) throw new Error('新密码需要 6～256 个字符。')
      const auth = session.value
      await cloudRequest(auth.endpoint, 'auth/password', { token: auth.token, body: { currentPassword, password } })
      await clearRevokedSession('密码已修改，旧登录已失效；本机凭据清理失败，请重新登录。')
    })
  }
  async function flushBeforeClose(saveLocal?: () => Promise<void>) {
    closing = true
    const wasScheduled = scheduled !== undefined
    const wasBusy = Boolean(running || operation)
    cancelSync()
    try {
      // An atomic project replacement already writing to disk must finish before the final local save.
      await projectApply?.catch(() => undefined)
      await saveLocal?.()
    } catch (cause) {
      closing = false
      resumeKnowledgeTransfers()
      schedule()
      throw cause
    }
    if (wasBusy || !safeView() || !targetReady.value || syncBlockReason.value || !state.value.enabled) return

    // Give a quick upload a chance on the shelf. Local durability does not depend on it.
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([syncProject(!wasScheduled), new Promise<void>(resolve => {
        timeout = setTimeout(() => { cancelSync(); resolve() }, CLOSE_SYNC_BUDGET_MS)
      })])
    } finally { clearTimeout(timeout) }
  }
  function dispose() {
    clearInterval(timer)
    cancelSync()
    knowledgeQueue?.dispose()
    window.removeEventListener('online', onOnline)
    window.removeEventListener('offline', onOffline)
    window.removeEventListener('focus', schedule)
  }
  return {
    state, session, storageConfig, selfHosted, targetReady, conflicts, initialized, busy, error, pendingDownloads, transferring, phase, endpoint,
    refreshStorageConfig, saveStorageConfig, testStorage, clearStorageConfig, enableSelfHosted, unbindSelfHosted,
    pendingConflicts, pendingUploads, knowledgeTransfer: computed(() => knowledgeTransfer.value),
    restoringLibraries, restoringKnowledgeIds, offline, openRestoringEntry, resumeKnowledgeTransfers,
    statusText, initialize, authenticate, logout, setEnabled, syncNow,
    serverFeatures, emailAccounts: computed(() => serverFeatures.value.includes(EMAIL_ACCOUNTS)), checkServer, account, emailPurpose, syncBlockReason, refreshAccount, handleSyncRestriction,
    registerEmail, sendEmailCode, verifyEmail, forgotPassword, resetPassword, listSessions, revokeSession, requestDeletion, cancelDeletion,
    listKnowledgeDuplicates, getKnowledgeMergePreview, confirmKnowledgeMerge,
    schedule, approveUploads, resolveConflict, exportConflict, createInvite, recover, changePassword, flushBeforeClose, dispose,
  }
})
