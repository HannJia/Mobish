// 长列表只挂载看得见的行（1.3.1 丙）。行高不固定：没量过的按类型估计，挂载后量实际高度；
// 前缀和用树状数组，改一行、查一行的位置、按滚动位置找行都是 O(log n)，几万行滚动时不用整列重算。
// 行数不超过 threshold 时全部渲染。聚焦中的行连同前后两行一直留着，Tab 走下去不会丢焦点。
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, shallowRef, watch, type Ref } from 'vue'

export interface VirtualRow { key: string; type: string }

/** 一批行高的前缀和。 */
export class RowOffsets {
  readonly heights: Float64Array
  private readonly tree: Float64Array
  total = 0

  constructor(heights: ArrayLike<number>) {
    this.heights = Float64Array.from(heights)
    this.tree = new Float64Array(this.heights.length + 1)
    for (let index = 1; index <= this.heights.length; index++) {
      this.tree[index] += this.heights[index - 1]
      this.total += this.heights[index - 1]
      const next = index + (index & -index)
      if (next <= this.heights.length) this.tree[next] += this.tree[index]
    }
  }

  get length() { return this.heights.length }

  set(index: number, height: number) {
    const change = height - this.heights[index]
    if (!change) return
    this.heights[index] = height
    this.total += change
    for (let at = index + 1; at <= this.heights.length; at += at & -at) this.tree[at] += change
  }

  /** 第 index 行的顶部位置；index 等于行数时是总高度。 */
  top(index: number) {
    let sum = 0
    for (let at = index; at > 0; at -= at & -at) sum += this.tree[at]
    return sum
  }

  /** offset 落在第几行；超出范围时取第一行或最后一行。 */
  indexAt(offset: number) {
    let index = 0, rest = offset
    for (let step = 1 << Math.floor(Math.log2(this.heights.length || 1)); step; step >>= 1) {
      const next = index + step
      if (next <= this.heights.length && this.tree[next] <= rest) { index = next; rest -= this.tree[next] }
    }
    return Math.min(index, Math.max(0, this.heights.length - 1))
  }
}

export interface VirtualItem<Row> { row: Row; index: number; /** 这一行前面要留多高的空白 */ gap: number }

const PIN_AROUND = 2
/** 没有布局信息（量不到高度）时按这么高的可视区域算。 */
const FALLBACK_VIEWPORT = 800

/**
 * box 是列表本身；组件里每个挂载的行外面包一层 data-row="行号" data-row-key="行键" 的元素，量的就是它。
 * 滚动的是 box 自己时不用给 scroller；滚动的是外层容器（例如弹窗主体）时用 scroller 指出来，它里面 box 之前还可以有别的内容。
 * 把返回的 onFocusin、onFocusout 绑在 box 上（列表里没有可聚焦的东西可以不绑）；滚动事件这里自己监听。
 */
export function useVirtualRows<Row extends VirtualRow>(rows: Readonly<Ref<readonly Row[]>>, box: Readonly<Ref<HTMLElement | undefined>>,
  options: { estimate: (row: Row) => number; threshold?: number; overscan?: number; scroller?: (box: HTMLElement) => HTMLElement | null }) {
  const threshold = options.threshold ?? 200, overscan = options.overscan ?? 400
  const measured = new Map<string, number>()
  const scrollTop = ref(0), viewport = ref(0), pinned = ref<string>()
  /** 行高原地改过一次加一；宽度变了，量过的高度全部作废时 epoch 加一 */
  const version = ref(0), epoch = ref(0)
  const offsets = computed(() => {
    void epoch.value
    return new RowOffsets(rows.value.map(row => measured.get(row.key) ?? options.estimate(row)))
  })
  const positions = computed(() => new Map(rows.value.map((row, index) => [row.key, index])))

  const view = shallowRef<{ items: VirtualItem<Row>[]; tail: number }>({ items: [], tail: 0 })
  watch([rows, offsets, version, scrollTop, viewport, pinned], () => {
    const list = rows.value
    if (list.length <= threshold) {
      view.value = { items: list.map((row, index) => ({ row, index, gap: 0 })), tail: 0 }
      return
    }
    const table = offsets.value, height = viewport.value || FALLBACK_VIEWPORT
    const first = table.indexAt(Math.max(0, scrollTop.value - overscan))
    const last = table.indexAt(scrollTop.value + height + overscan)
    const wanted: number[] = []
    for (let index = first; index <= last; index++) wanted.push(index)
    const focus = pinned.value === undefined ? undefined : positions.value.get(pinned.value)
    if (focus !== undefined) {
      for (let index = Math.max(0, focus - PIN_AROUND); index <= Math.min(list.length - 1, focus + PIN_AROUND); index++) {
        if (index < first || index > last) wanted.push(index)
      }
      wanted.sort((a, b) => a - b)
    }
    let end = 0
    const items = wanted.map(index => {
      const top = table.top(index), item = { row: list[index], index, gap: Math.max(0, top - end) }
      end = top + table.heights[index]
      return item
    })
    view.value = { items, tail: Math.max(0, table.total - end) }
  }, { immediate: true })

  let scroller: HTMLElement | undefined
  /** 列表顶上已经滚过去多少（列表还在可视区域下面时是负数） */
  const scrolled = (element: HTMLElement) => scroller === element || !scroller ? element.scrollTop
    : scroller.getBoundingClientRect().top - element.getBoundingClientRect().top

  /** 量挂载着的行；高度和记的不一样就更新，并让可视区域顶上那一行停在原处。 */
  function measure() {
    const element = box.value
    if (!element || !scroller || rows.value.length <= threshold) return
    const table = offsets.value
    const before = Math.max(0, scrolled(element))
    const anchor = table.indexAt(before), within = before - table.top(anchor)
    let changed = false
    for (const slot of element.querySelectorAll<HTMLElement>('[data-row]')) {
      const index = Number(slot.dataset.row), height = slot.offsetHeight
      const key = slot.dataset.rowKey!
      if (!height || rows.value[index]?.key !== key) continue
      measured.set(key, height)
      if (table.heights[index] !== height) { table.set(index, height); changed = true }
    }
    if (!changed) return
    version.value++
    const delta = table.top(anchor) + within - before
    if (Math.abs(delta) >= 1) void nextTick(() => { if (scroller) { scroller.scrollTop += delta; onScroll() } })
  }

  function onScroll() { if (box.value) scrollTop.value = scrolled(box.value) }
  const rowKeyOf = (target: EventTarget | null) => (target as Element | null)?.closest?.<HTMLElement>('[data-row-key]')?.dataset.rowKey
  function onFocusin(event: FocusEvent) { pinned.value = rowKeyOf(event.target) }
  function onFocusout(event: FocusEvent) { if (!box.value?.contains(event.relatedTarget as Node | null)) pinned.value = undefined }

  let observer: ResizeObserver | undefined
  let width = 0
  function detach() {
    observer?.disconnect()
    scroller?.removeEventListener('scroll', onScroll)
    observer = scroller = undefined
  }
  function attach() {
    const element = box.value
    if (!element) return
    scroller = options.scroller?.(element) ?? element
    scroller.addEventListener('scroll', onScroll, { passive: true })
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        viewport.value = scroller?.clientHeight ?? 0
        // 换了宽度，换行位置都变了，量过的高度不能再用
        if (width && element.clientWidth !== width) { measured.clear(); epoch.value++ }
        width = element.clientWidth
        void nextTick(measure)
      })
      observer.observe(element)
      if (scroller !== element) observer.observe(scroller)
    }
    measure()
  }
  onMounted(attach)
  onUpdated(measure)
  onBeforeUnmount(detach)

  return { view, onFocusin, onFocusout }
}
