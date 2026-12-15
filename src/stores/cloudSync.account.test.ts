// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { AUTO_SYNC_INTERVAL_MS, useCloudSyncStore } from './cloudSync'
import { useCloudPreferencesStore } from './cloudPreferences'
import { emptySyncState, OFFICIAL_SYNC_DOMAIN, syncIdentity, type CloudAccount, type SyncState } from '@/services/cloudSyncModel'
import { parseInspirationSession } from '@/services/inspirationSessions'
import { createProjectBackup } from '@/services/projectBackup'

const EMAIL = 'owner@example.test'
const TOKEN = 'fixture-device-token'
const SESSION_KEY = 'mojian-v3-cloud-session'
const MANIFEST = 'sync/manifest?include=inspiration'
const binding = { endpoint: OFFICIAL_SYNC_DOMAIN, userId: 'owner', username: 'owner' }
const verified: CloudAccount = {
  email: EMAIL, emailVerified: true, emailRequired: true, status: 'active', deleteAt: null, canSync: true,
}
const unverified: CloudAccount = { ...verified, email: null, emailVerified: false, canSync: false }
const deleting: CloudAccount = { ...verified, status: 'deleting', deleteAt: 1800000000000, canSync: false }

let sync: ReturnType<typeof useCloudSyncStore>
let prefs: ReturnType<typeof useCloudPreferencesStore> | undefined
let persisted: SyncState
let project: ReturnType<typeof createProjectBackup>
let features: string[]
let serverAccount: CloudAccount
let userId: string
let requests: { path: string; token?: string; body?: unknown }[]

vi.mock('@/services/db/cloudSync', () => ({
  readCloudState: async () => structuredClone(persisted),
  readCloudConflicts: async () => [],
  persistCloudState: async (state: SyncState) => { persisted = structuredClone(state) },
}))
vi.mock('@/services/projectSnapshot', () => ({
  captureProjectSnapshot: async () => project,
  flushProjectState: async () => {},
  adoptProjectSnapshot: vi.fn(),
}))
vi.mock('@/services/cloudSyncApi', async importOriginal => {
  const api = await importOriginal<typeof import('@/services/cloudSyncApi')>()
  return { ...api, confirmOfficialSyncTarget: vi.fn(), cloudRequest: async (
    _endpoint: string, path: string, options: { token?: string; body?: unknown } = {},
  ) => {
    requests.push({ path, token: options.token, body: options.body })
    const user = { id: userId, username: userId, role: 'user', quotaBytes: 100000000, usedBytes: 0 }
    const session = { token: userId === binding.userId ? TOKEN : 'different-account-token', user, expiresAt: Date.now() + 86400000 }
    switch (path) {
      case 'health': return { features }
      case 'auth/login': return session
      case 'auth/register': return { ...session, recoveryCode: 'legacy-recovery' }
      case 'auth/logout': return { ok: true }
      case 'account/login': return { ...session, account: serverAccount }
      case 'account/register':
        serverAccount = unverified
        return { ...session, account: serverAccount, recoveryCode: 'registration-recovery', mailSent: true }
      case 'account/me': return { user, ...serverAccount }
      case 'account/email/send':
      case 'account/password/forgot': return { accepted: true }
      case 'account/email/verify': return serverAccount = verified
      case 'account/password/reset': return { ok: true, recoveryCode: 'new-recovery' }
      case 'account/delete':
        serverAccount = deleting
        return { status: 'deleting', deletionAt: deleting.deleteAt }
      case 'account/delete/cancel':
        serverAccount = verified
        return { status: 'active' }
      case 'account/sessions': return { sessions: [
        { id: 'current', kind: 'device', deviceName: '墨笔生花 网页版', createdAt: 0, expiresAt: session.expiresAt, current: true },
        { id: 'other', kind: 'web', deviceName: null, createdAt: 0, expiresAt: session.expiresAt, current: false },
      ] }
      case 'account/sessions/revoke': return { ok: true }
      case MANIFEST: return { protocol: 1, features: ['inspiration'], records: [] }
      case 'sync/push':
        if (serverAccount.status === 'deleting') throw new api.CloudApiError(403, '账号正在注销中，只能查看，不能写入。', { detail: 'ACCOUNT_DELETING' })
        break
    }
    throw new Error(`Unexpected API: ${path}`)
  } }
})

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('crypto', webcrypto)
  sessionStorage.clear()
  localStorage.clear()
  window.location.hash = '#/'
  persisted = emptySyncState()
  project = createProjectBackup({ novels: [], knowledgeBases: [], chapterRevisions: [], inspirationSessions: [], reconstructionWorkspaces: [] })
  features = ['email-account-v1', 'preferences-v1', 'preferences-account-key-v1']
  serverAccount = verified
  userId = binding.userId
  requests = []
  prefs = undefined
  setActivePinia(createPinia())
  sync = useCloudSyncStore()
  await sync.initialize()
})
afterEach(() => {
  prefs?.dispose()
  sync.dispose()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const paths = () => requests.map(item => item.path)
const login = () => sync.authenticate('login', binding.username, 'fixture-password')
async function loginAndEnable() {
  await login()
  await sync.setEnabled(true)
}

describe('统一账号', () => {
  it('旧服务端继续用旧登录与注册接口', async () => {
    features = []
    await login()
    expect(sync.account).toBeNull()
    await sync.logout()
    expect(await sync.authenticate('register', 'owner', 'fixture-password', 'fixture-invite')).toBe('legacy-recovery')
    expect(sync.account).toBeNull()
    expect(sync.serverFeatures).toEqual([])
    expect(paths()).toEqual(['health', 'auth/login', 'auth/logout', 'health', 'auth/register'])
  })

  it.each(['owner', EMAIL])('以 %s 登录新服务端并加载账号', async identifier => {
    await sync.authenticate('login', identifier, 'fixture-password')
    expect(paths()).toEqual(['health', 'account/login'])
    expect(requests[1].body).toEqual({ identifier, password: 'fixture-password', deviceName: '墨笔生花 网页版' })
    expect(sync.account).toEqual(verified)
    expect(sync.serverFeatures).toEqual(features)
  })

  it('恢复会话时重新读取账号权限', async () => {
    await loginAndEnable()
    sync.dispose()
    serverAccount = deleting
    requests = []
    setActivePinia(createPinia())
    sync = useCloudSyncStore()
    await sync.initialize()
    expect(sync.session?.token).toBe(TOKEN)
    await vi.waitFor(() => expect(sync.account).toEqual(deleting))
    expect(paths()).toEqual(['health', 'account/me'])
  })

  it('拒绝串号邮箱登录并撤销刚创建的令牌', async () => {
    await loginAndEnable()
    await sync.logout()
    userId = 'different-user'
    requests = []
    await expect(sync.authenticate('login', EMAIL, 'fixture-password')).rejects.toThrow('已绑定账号')
    expect(paths()).toEqual(['health', 'account/login', 'auth/logout'])
    expect(requests[2].token).toBe('different-account-token')
    expect(sync.session).toBeNull()
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull()
    expect(sync.state.binding).toEqual(binding)
  })

  it('邮箱注册返回恢复码和发信结果', async () => {
    expect(await sync.registerEmail('owner', EMAIL, 'fixture-password', 'fixture-invite')).toEqual({
      recoveryCode: 'registration-recovery', mailSent: true,
    })
    expect(paths()).toEqual(['health', 'account/register'])
    expect(requests[1].body).toEqual({ username: 'owner', email: EMAIL, password: 'fixture-password', invite: 'fixture-invite', deviceName: '墨笔生花 网页版' })
    expect(sync.account).toEqual(unverified)
    expect(sync.emailPurpose).toBe('verify')
  })

  it('验证前拒绝开启同步，验证后可以同步', async () => {
    serverAccount = unverified
    await login()
    expect(sync.statusText).toBe('验证邮箱后才能同步')
    await expect(sync.setEnabled(true)).rejects.toThrow('验证邮箱后才能同步')
    expect(sync.state.enabled).toBe(false)
    await sync.sendEmailCode(EMAIL, sync.emailPurpose)
    expect(requests.slice(-1)[0]).toMatchObject({ path: 'account/email/send', body: { email: EMAIL, purpose: 'verify' } })
    await sync.verifyEmail(EMAIL, sync.emailPurpose, '123456')
    expect(paths().slice(-1)).toEqual(['account/email/verify'])
    expect(sync.emailPurpose).toBe('change')
    await sync.setEnabled(true)
    expect(paths()).toContain(MANIFEST)
    expect(sync.statusText).toBe('已同步')
  })

  it('已启用的同步在注销期间暂停，撤销后恢复', async () => {
    await loginAndEnable()
    await sync.requestDeletion('fixture-password')
    expect(paths().slice(-2)).toEqual(['account/delete', 'account/me'])
    expect(sync.account).toEqual(deleting)
    expect(sync.statusText).toBe('账号正在注销，暂停同步')
    await expect(sync.setEnabled(true)).rejects.toThrow('账号正在注销，暂停同步')
    requests = []
    await sync.syncNow()
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_INTERVAL_MS + 1000)
    expect(paths()).toEqual([])
    await sync.cancelDeletion()
    expect(paths()).toEqual(['account/delete/cancel', 'account/me'])
    await sync.syncNow()
    expect(paths().slice(-1)[0]).toBe(MANIFEST)
    expect(sync.state.binding).toEqual(binding)
  })

  it('已启用的同步在未验证时跳过手动、定时和关窗网络请求', async () => {
    await loginAndEnable()
    serverAccount = unverified
    await sync.refreshAccount()
    requests = []
    await sync.syncNow()
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_INTERVAL_MS + 1000)
    const saveLocal = vi.fn(async () => {})
    await sync.flushBeforeClose(saveLocal)
    expect(saveLocal).toHaveBeenCalledOnce()
    expect(paths()).toEqual([])
  })

  it('写入遇到 ACCOUNT_DELETING 时停止本轮并刷新权限', async () => {
    await loginAndEnable()
    project.inspirationSessions = ['first', 'second'].map(id => parseInspirationSession({
      id, title: id, updatedAt: '2026-12-15T00:00:00.000Z', messages: [],
    }))
    await sync.syncNow()
    serverAccount = deleting
    requests = []
    await sync.approveUploads(['inspiration:first', 'inspiration:second'])
    expect(paths()).toEqual([MANIFEST, 'sync/push', 'account/me'])
    expect(sync.account).toEqual(deleting)
    expect(sync.error).toBe('')
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_INTERVAL_MS + 1000)
    expect(paths()).toEqual([MANIFEST, 'sync/push', 'account/me'])
  })

  it('邮箱重置密码返回新恢复码并清除本机凭据', async () => {
    await loginAndEnable()
    await sync.forgotPassword(EMAIL)
    expect(await sync.resetPassword(EMAIL, '123456', 'new-password')).toEqual({ recoveryCode: 'new-recovery' })
    expect(paths().slice(-2)).toEqual(['account/password/forgot', 'account/password/reset'])
    expect(sync.session).toBeNull()
    expect(sync.account).toBeNull()
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull()
    expect(persisted.binding).toEqual(binding)
  })

  it('只在撤销当前设备时清除本机登录', async () => {
    await loginAndEnable()
    const [current, other] = await sync.listSessions()
    await sync.revokeSession(other)
    expect(sync.session?.token).toBe(TOKEN)
    await sync.revokeSession(current)
    expect(requests.slice(-1)[0]).toMatchObject({ path: 'account/sessions/revoke', token: TOKEN, body: { sessionId: 'current' } })
    expect(sync.session).toBeNull()
    expect(sync.account).toBeNull()
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull()
    expect(persisted.binding).toEqual(binding)
  })

  it('配置同步已启用时，受限账号也不会上传', async () => {
    serverAccount = unverified
    await login()
    const scope = JSON.stringify([syncIdentity(OFFICIAL_SYNC_DOMAIN), binding.userId])
    localStorage.setItem('mojian-v3-cloud-preferences:' + scope, JSON.stringify({ enabled: true, version: 0, hash: '', localDigest: '', schema: 2 }))
    prefs = useCloudPreferencesStore()
    requests = []
    await prefs.initialize()
    expect(prefs.enabled).toBe(true)
    expect(prefs.status).toBe('验证邮箱后才能同步')
    await prefs.syncNow()
    await expect(prefs.upload()).rejects.toThrow('验证邮箱后才能同步')
    await expect(prefs.setEnabled(true)).rejects.toThrow('验证邮箱后才能同步')
    expect(paths()).toEqual([])
  })
})
