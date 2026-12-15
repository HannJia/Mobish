import { isOfficialSyncEndpoint, LEGACY_SYNC_ENDPOINT, normalizeSyncEndpoint, OFFICIAL_SYNC_DOMAIN } from './cloudSyncModel'

export class CloudApiError extends Error {
  constructor(public status: number, message: string, public data?: { detail: string; missing?: string[] }) { super(message) }
}

export class CloudNetworkError extends Error {}

const errors: Record<string, string> = {
  INVALID_CREDENTIALS: '用户名、邮箱或密码不正确。',
  INVALID_CODE: '验证码不对或已过期，请重新获取。',
  INVALID_INPUT: '填写的内容格式不对，请检查后再试。',
  WRONG_PASSWORD: '当前密码不正确。',
  EMAIL_IN_USE: '这个邮箱已经绑定了别的账号。',
  MAIL_UNAVAILABLE: '暂时发不出邮件，请稍后再试。',
  RATE_LIMITED: '操作太频繁，请稍后再试。',
  INVALID_INVITE: '邀请码无效、已用完或已过期。',
  USERNAME_TAKEN: '这个用户名已被注册。',
  CAPACITY: '当前注册名额已满。',
  SESSION_NOT_FOUND: '这个登录已经不在了。',
  EMAIL_VERIFICATION_REQUIRED: '验证邮箱后才能同步。',
  ACCOUNT_DELETING: '账号正在注销中，只能查看，不能写入。',
  INVALID_STATUS: '账号状态已经变化，请刷新后再试。',
  DELETE_EXPIRED: '注销等待期已过，无法撤销。',
  'Invalid password': '密码需要 6～256 个字符。',
  'Invalid currentPassword': '请输入当前密码。',
  'Current password is incorrect': '当前密码不正确。',
  'New password must be different': '新密码不能与当前密码相同。',
  'Please sign in again': '登录状态已变化，请重新登录。',
  'Incorrect username or password': '账号或密码不正确。',
  'Invalid or expired invitation': '邀请码无效、已用完或已过期。',
  'Username already exists': '这个账号已被注册。',
  'Session expired': '登录已过期，请重新登录。',
  'Sign in required': '请先登录同步账号。',
  'Invalid recovery details': '账号或恢复码不正确。',
  'Document changed on another device': '另一台设备更新了这份内容，稍后将重新比较版本。',
  'Preferences changed on another device': '另一台设备更新了模型配置，请重新比较后再同步。',
  'Preferences key unavailable; restore the matching server key backup': '云端配置加密密钥暂不可用，请由管理员恢复匹配的服务器密钥备份。本机配置已保留。',
  'Account storage quota exceeded': '云端账户空间不足。本地内容已保留，请联系管理员。',
  'Server storage quota reached': '服务器空间已达上限，本地内容已保留。',
  'Document exceeds 50 MiB': '单本小说或单个知识库超过 50 MiB 同步上限。',
  'Knowledge library is not indexed': '该知识库暂不支持按节同步。',
  'Knowledge library not found': '云端知识库不存在。',
  'Knowledge part not found': '未找到云端知识库片段。',
  'Knowledge parts are missing': '云端缺少知识库片段，请重新同步。',
  'Knowledge part hash mismatch': '知识库片段校验失败。',
  'Knowledge upload storage quota exceeded': '云端暂存空间不足，请稍后再同步。',
  'Document hash mismatch': '知识库整库校验失败。',
  'Knowledge payload did not round-trip': '知识库整库校验失败。',
  'Invalid or duplicate knowledge entry ID': '知识库条目编号无效或重复。',
  'Too many requests; try later': '请求过于频繁，请稍后重试。',
  'Registration capacity reached': '当前注册名额已满。',
  'Administrator required': '只有管理员可以创建邀请码。',
  'Username must use 3-32 letters, numbers, underscores or hyphens': '账号需为 3～32 位英文字母、数字、下划线或短横线。',
}

let officialSyncTarget = LEGACY_SYNC_ENDPOINT

export async function confirmOfficialSyncTarget(fetchImpl: typeof fetch = fetch): Promise<string> {
  officialSyncTarget = LEGACY_SYNC_ENDPOINT
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)

  async function probe(endpoint: string): Promise<string | null> {
    try {
      const response = await fetchImpl(`${endpoint}/v1/health`, {
        signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
      })
      if (!response.ok) return null
      const health: { ok?: unknown; protocol?: unknown; instanceId?: unknown } | null = await response.json()
      return health?.ok === true && health.protocol === 1
        && typeof health.instanceId === 'string' && health.instanceId.length > 0
        ? health.instanceId : null
    } catch {
      return null
    }
  }

  const [legacyId, domainId] = await Promise.all([probe(LEGACY_SYNC_ENDPOINT), probe(OFFICIAL_SYNC_DOMAIN)])
  clearTimeout(timer)
  officialSyncTarget = legacyId !== null && legacyId === domainId ? OFFICIAL_SYNC_DOMAIN : LEGACY_SYNC_ENDPOINT
  return officialSyncTarget
}

export async function cloudRequest<T>(endpoint: string, path: string, options: {
  token?: string; body?: unknown; signal?: AbortSignal; upload?: ArrayBuffer; binaryResponse?: boolean
} = {}): Promise<T> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, 60000)
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) controller.abort()
  try {
    const target = isOfficialSyncEndpoint(endpoint) ? officialSyncTarget : normalizeSyncEndpoint(endpoint)
    const response = await fetch(`${target}/v1/${path}`, {
      method: options.upload !== undefined ? 'PUT' : options.body === undefined ? 'GET' : 'POST',
      headers: { ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.upload !== undefined ? { 'Content-Type': 'application/octet-stream' }
          : options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: options.upload ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
      signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
    })
    const binary = response.ok && options.binaryResponse
    const chunks: Uint8Array[] = []
    const reader = response.body?.getReader()
    let text = ''
    let bytes = 0
    if (reader) {
      const decoder = new TextDecoder()
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > 64 * 1024 * 1024) throw new Error('同步响应过大，已停止接收。')
          if (binary) chunks.push(chunk.value)
          else text += decoder.decode(chunk.value, { stream: true })
        }
        if (!binary) text += decoder.decode()
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
    } else if (!binary) text = await response.text()
    if (binary) {
      const data = new Uint8Array(bytes)
      let offset = 0
      for (const chunk of chunks) {
        data.set(chunk, offset)
        offset += chunk.byteLength
      }
      return data.buffer as T
    }
    let body
    try { body = JSON.parse(text) } catch { throw new CloudApiError(response.status, '同步服务器返回了无效数据，请稍后重试。') }
    if (!response.ok) {
      throw new CloudApiError(response.status, errors[body?.detail] || `同步请求失败（${response.status}）。本地内容未丢失。`,
        response.status === 409 || response.status === 403 ? { detail: body?.detail, missing: body?.missing } : undefined)
    }
    return body as T
  } catch (error) {
    if (error instanceof CloudApiError) throw error
    if (controller.signal.aborted) {
      const RequestError = options.signal?.aborted ? Error : CloudNetworkError
      throw new RequestError('同步已取消或连接超时，本地内容已保留。')
    }
    if (error instanceof TypeError) throw new CloudNetworkError('无法连接同步服务器，请检查网络。软件仍会在本地保存。')
    throw error
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', abort)
  }
}
