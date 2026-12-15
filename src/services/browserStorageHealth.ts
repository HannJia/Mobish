// 网页版的作品只存在浏览器里：申请「持久保存」，避免存储紧张时被浏览器清掉；读用量给设置页显示。

export interface BrowserStorageState {
  usage: number | null
  quota: number | null
  /** null：浏览器不支持持久保存。 */
  persisted: boolean | null
}

export async function readBrowserStorage(): Promise<BrowserStorageState> {
  const storage = navigator.storage
  const [estimate, persisted] = await Promise.all([
    storage?.estimate ? storage.estimate().catch(() => null) : null,
    storage?.persisted ? storage.persisted().catch(() => null) : null,
  ])
  return { usage: estimate?.usage ?? null, quota: estimate?.quota ?? null, persisted }
}

/** 已经是持久保存时不再申请；返回申请后的状态，null 表示浏览器不支持。 */
export async function requestPersistentStorage(): Promise<boolean | null> {
  const storage = navigator.storage
  if (!storage?.persist || !storage.persisted) return null
  try {
    return await storage.persisted() || await storage.persist()
  } catch {
    return false
  }
}

const BACKUP_DAYS = 7
const DAY = 86_400_000

/** 书架上的网页版备份提醒文案；不需要提醒时返回空串。 */
export function backupReminder(input: { lastBackup: string; hasWork: boolean; hasSavedChapter: boolean; snoozedUntil: number; now: number; iosSafari: boolean }) {
  if (!input.hasWork || input.now < input.snoozedUntil) return ''
  const last = Date.parse(input.lastBackup)
  let text: string
  if (Number.isNaN(last)) {
    if (!input.hasSavedChapter) return ''
    text = '网页版的作品只存在这个浏览器里，清除浏览器数据或换一台设备就找不到了。建议现在备份一份。'
  } else {
    const days = Math.floor((input.now - last) / DAY)
    if (days < BACKUP_DAYS) return ''
    text = `已经 ${days} 天没备份了。网页版的作品只存在这个浏览器里，清除浏览器数据就会丢失。`
  }
  return input.iosSafari
    ? text + 'iPhone、iPad 的 Safari 7 天没打开这个网站时可能清掉它的数据，建议添加到主屏幕再用，并经常备份。'
    : text
}

/** iPhone、iPad 上的 Safari 网页（不是添加到主屏幕后打开的）。 */
export function isIosSafariTab() {
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  return ios && !(navigator as Navigator & { standalone?: boolean }).standalone
}
