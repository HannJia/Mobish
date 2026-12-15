// 本次运行里出现过的错误，只留类型、第一行说明和前几行调用位置，并去掉路径、网址、密钥和邮箱。
// 只在内存里，不写盘；作者在关于页勾选后才附进诊断包。调用位置保留行列号，方便对照构建产物。
import { shallowRef } from 'vue'

export interface RecentError { at: string; source: string; type: string; message: string; stack: string[] }

const MAX_ERRORS = 20
export const recentErrors = shallowRef<RecentError[]>([])

/** 去掉可能指向作者本人的信息：网址、本机路径、邮箱、密钥和长令牌。 */
export function redactErrorText(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)'"<>]+?(?=:\d+:\d+|[\s)'"<>]|$)/gi, '<地址>')
    .replace(/\b[A-Za-z]:[\\/][^\s:'"()<>）（，。；、]+/g, '<路径>')
    .replace(/(^|[\s(（'"])\/(?:[\w.@~-]+\/)+[\w.@~-]*/g, '$1<路径>')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<邮箱>')
    .replace(/\bBearer\s+\S+/gi, 'Bearer <密钥>')
    .replace(/\bsk-[\w-]{6,}/g, '<密钥>')
    .replace(/\b[\w-]{32,}\b/g, '<长串>')
}

export function recordError(source: string, error: unknown, now = new Date()) {
  const raw = error instanceof Error ? error : null
  const text = raw ? raw.message : typeof error === 'string' ? error : String(error)
  const stack = (raw?.stack ?? '').split('\n').map(line => line.trim()).filter(line => line.startsWith('at ')).slice(0, 3)
  const entry: RecentError = {
    at: now.toISOString(), source, type: raw?.name || typeof error,
    message: redactErrorText(text.split('\n')[0]).slice(0, 200),
    stack: stack.map(line => redactErrorText(line).slice(0, 160)),
  }
  recentErrors.value = [...recentErrors.value, entry].slice(-MAX_ERRORS)
}

/** 页面层面没接住的错误也记下来。 */
export function captureWindowErrors(target: Window) {
  target.addEventListener('error', event => recordError('页面', event.error ?? event.message))
  target.addEventListener('unhandledrejection', event => recordError('异步任务', event.reason))
}
