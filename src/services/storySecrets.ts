import type { EventLogEntry, Novel, StorySecret, StorySecretSetting } from '@/types/novel'
import type { KnowledgeVisibility } from '@/types/knowledge'

/**
 * 作者写给自己的答案（伏笔真相等）。和知识条目不同，这里没有「始终发送」：
 * 缺省、格式不对或没有当前章号时一律不发给 AI；「从第 N 章起」只在写作、审校、对话所在章号 ≥ N 时放行。
 */
export function canSendStorySecret(secret: StorySecret | undefined, chapterNumber?: number): secret is StorySecret {
  if (!secret || typeof secret.content !== 'string' || !secret.content.trim()) return false
  const visibility = secret.visibility
  return visibility?.mode === 'from-chapter' && Number.isSafeInteger(visibility.chapter) && visibility.chapter > 0
    && chapterNumber !== undefined && chapterNumber >= visibility.chapter
}

/** 发给 AI 的伏笔真相片段；不能发时为空串。chapterNumber 从 1 数。 */
export function foreshadowTruthNote(event: Pick<EventLogEntry, 'truth'>, chapterNumber?: number): string {
  return canSendStorySecret(event.truth, chapterNumber) ? `（作者设定的真相：${event.truth.content.trim()}）` : ''
}

/** 作者在界面上看到的权限说明。 */
export function storySecretVisibilityLabel(visibility: KnowledgeVisibility | undefined): string {
  return visibility?.mode === 'from-chapter' ? `第 ${visibility.chapter} 章起告诉 AI` : '不告诉 AI'
}

/** 编辑校验：内容为空就整项去掉；权限只能是「不告诉」或「第几章起」。 */
export function normalizeStorySecret(value: unknown): StorySecret | undefined {
  if (value === undefined || value === null) return undefined
  const secret = value as Partial<StorySecret>
  if (typeof secret !== 'object' || typeof secret.content !== 'string') throw new Error('保密内容格式无效。')
  const content = secret.content.trim()
  if (!content) return undefined
  const visibility = secret.visibility
  if (visibility?.mode === 'never') return { content, visibility: { mode: 'never' } }
  if (visibility?.mode === 'from-chapter' && Number.isSafeInteger(visibility.chapter) && visibility.chapter > 0) {
    return { content, visibility: { mode: 'from-chapter', chapter: visibility.chapter } }
  }
  throw new Error('请选择什么时候告诉 AI：不告诉，或从第几章起。')
}

/** 本章（从 1 数）允许发给 AI 的保密设定；没有就是空串。 */
export function formatSecretSettingsContext(novel: Pick<Novel, 'secretSettings'>, chapterNumber?: number, maxCharacters = 2000): string {
  const lines: string[] = []
  let used = 0
  for (const item of novel.secretSettings || []) {
    if (!canSendStorySecret(item, chapterNumber)) continue
    const line = '• ' + item.content.trim().replace(/\s*\n\s*/g, '；').slice(0, 600)
    if (used + line.length > maxCharacters) break
    lines.push(line); used += line.length
  }
  return lines.length ? `【作者保密设定（作者允许从本章起使用；按剧情需要自然呈现，不要一次说破）】\n${lines.join('\n')}` : ''
}

/** 保存前整理整组保密设定：去掉空条目，编号不能重复，权限必须有效。 */
export function normalizeSecretSettings(items: ReadonlyArray<{ id: string; content: string; visibility: StorySecret['visibility'] }>,
  previous: readonly StorySecretSetting[], now: string): StorySecretSetting[] {
  const seen = new Set<string>()
  const result: StorySecretSetting[] = []
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) throw new Error('保密设定的编号无效，请重新打开再保存。')
    seen.add(item.id)
    const secret = normalizeStorySecret(item)
    if (!secret) continue
    const old = previous.find(row => row.id === item.id)
    const same = old && old.content === secret.content && JSON.stringify(old.visibility) === JSON.stringify(secret.visibility)
    result.push({ id: item.id, ...secret, updatedAt: same ? old.updatedAt : now })
  }
  return result
}
