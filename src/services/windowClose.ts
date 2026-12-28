import { useDialog } from '@/v3/feedback'

export interface WindowCloseContext {
  dirty: boolean
  inspiration: boolean
  /** 还在后台完成的章节，如「第 3 章」 */
  completing?: string
}

const guards = new Set<() => Partial<WindowCloseContext>>()

export function registerWindowCloseGuard(read: () => Partial<WindowCloseContext>): () => void {
  guards.add(read)
  return () => { guards.delete(read) }
}

export function windowCloseContext(path: string): WindowCloseContext | undefined {
  const contexts = [...guards].map(read => read())
  const names = contexts.flatMap(context => context.completing || [])
  const completing = names.length ? { completing: names.join('、') } : {}
  // 书架上没有要保存的内容，只有后台还在完成章节时才问。
  if (path === '/') return names.length ? { dirty: false, inspiration: false, ...completing } : undefined
  return { dirty: contexts.some(context => context.dirty === true),
    inspiration: path.startsWith('/breakdown/discuss/') || contexts.some(context => context.inspiration === true), ...completing }
}

export interface WindowCloseDecision {
  proceed: boolean
  /** 作者在确认框里选了「退出」；书架等无需确认的页面为 false。 */
  confirmed: boolean
}

/** 点窗口 X 时在软件内弹出退出确认（与其他确认框同一套样式）；书架上没有章节在完成时直接退出。 */
export function decideWindowClose(path: string): Promise<WindowCloseDecision> {
  const context = windowCloseContext(path)
  if (!context) return Promise.resolve({ proceed: true, confirmed: false })
  const detail = context.dirty ? '继续退出会丢弃这些修改。已保存的灵感对话和输入框草稿可从历史会话恢复。'
    : context.inspiration ? '灵感对话草稿已保存，可从「历史会话」找回。' : ''
  const completing = context.completing ? `${context.completing}还在完成，退出就会停下。做完的步骤会留着，下次打开再点「完成本章」接着做。` : ''
  return new Promise(resolve => {
    useDialog().warning({
      title: '退出墨笔生花？',
      content: [completing, context.dirty ? '当前页面还有未保存的修改。' : completing ? '' : '确定退出墨笔生花吗？', detail].filter(Boolean).join(''),
      positiveText: '退出', negativeText: '继续编辑',
      onPositiveClick: () => resolve({ proceed: true, confirmed: true }),
      onNegativeClick: () => resolve({ proceed: false, confirmed: false }),
      onClose: () => resolve({ proceed: false, confirmed: false }),
    })
  })
}
