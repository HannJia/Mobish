import { reactive } from 'vue'

export interface FindTarget { chapterId: string; query: string; nth: number }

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
})

export function useFindState(novelId: string) {
  if (findState.novelId !== novelId) Object.assign(findState, { novelId, open: false, query: '', scope: 'book', closed: new Set(), active: '', pending: undefined })
  return findState
}

/** 第 nth 处（从 0 数，不重叠）在正文里的位置；没有时返回 -1。和查找结果的数法一致。 */
export function nthIndex(text: string, query: string, nth: number): number {
  let at = text.indexOf(query)
  for (let index = 0; index < nth && at >= 0; index++) at = text.indexOf(query, at + query.length)
  return at
}
