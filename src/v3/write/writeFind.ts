import { reactive } from 'vue'

export interface FindTarget { chapterId: string; query: string; nth: number }

/** 上一次全书替换，供「撤销这次替换」用。只在本次打开软件期间保留；之后用各章「版本历史」里的「全书替换前版本」恢复。 */
export interface ReplaceRecord {
  query: string
  replacement: string
  count: number
  chapters: Array<{ chapterId: string; before: string; after: string }>
}

/** 写作台的查找状态。写作台每换一章都会重新挂载，所以放在模块里，换章后查找词、结果和待选中的位置都还在；换书时清空。 */
export const findState = reactive({
  novelId: '',
  open: false,
  query: '',
  scope: 'book' as 'book' | 'volume',
  closed: new Set<string>(),
  active: '',
  /** 点了别的章的结果：换章、正文载入后选中第 nth 处 */
  pending: undefined as FindTarget | undefined,
  /** 替换：是否展开「替换为」，替换成什么，取消勾选的章和第几处（hitKey） */
  replacing: false,
  replacement: '',
  skipChapters: new Set<string>(),
  skipHits: new Set<string>(),
  lastReplace: undefined as ReplaceRecord | undefined,
})

export function useFindState(novelId: string) {
  if (findState.novelId !== novelId) {
    Object.assign(findState, { novelId, open: false, query: '', scope: 'book', closed: new Set(), active: '', pending: undefined,
      replacing: false, replacement: '', skipChapters: new Set(), skipHits: new Set(), lastReplace: undefined })
  }
  return findState
}

/** 第 nth 处（从 0 数，不重叠）在正文里的位置；没有时返回 -1。和查找结果的数法一致。 */
export function nthIndex(text: string, query: string, nth: number): number {
  let at = text.indexOf(query)
  for (let index = 0; index < nth && at >= 0; index++) at = text.indexOf(query, at + query.length)
  return at
}
