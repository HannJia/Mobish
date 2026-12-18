<template>
  <div class="find-panel">
    <div class="find-q">
      <V3Icon name="search" size="s" />
      <input ref="input" v-model="state.query" class="m-input" type="search" placeholder="查找全书正文，例如人名、物件、口头禅" aria-label="查找全书正文"
        @keydown.enter.prevent="jump(flat[0])">
    </div>
    <div v-if="state.replacing" class="find-q">
      <V3Icon name="edit" size="s" />
      <input v-model="state.replacement" class="m-input" placeholder="替换为（留空就是删掉）" aria-label="替换为" @keydown.enter.prevent="openPreview">
    </div>
    <div class="find-opts">范围
      <div class="m-seg" role="group" aria-label="查找范围">
        <button type="button" :class="{ on: state.scope === 'book' }" :aria-pressed="state.scope === 'book'" @click="state.scope = 'book'">全书</button>
        <button type="button" :class="{ on: state.scope === 'volume' }" :aria-pressed="state.scope === 'volume'" @click="state.scope = 'volume'">本卷</button>
      </div>
      <button type="button" class="m-btn xs ghost find-toggle" :class="{ on: state.replacing }" :aria-pressed="state.replacing" @click="state.replacing = !state.replacing">替换</button>
    </div>
    <p class="find-sum" role="status">
      <template v-if="!term">输入后立即查找。</template>
      <template v-else-if="total">找到 <b>{{ total.toLocaleString() }}</b> 处，分布在 <b>{{ groups.length }}</b> 章<template v-if="capped">（每章最多列 {{ PER_CHAPTER }} 处）</template><template v-if="state.replacing">，勾选了 <b>{{ picked.toLocaleString() }}</b> 处</template></template>
    </p>
    <div v-if="state.lastReplace" class="find-done" role="status">
      <span>已把「{{ state.lastReplace.query }}」{{ state.lastReplace.replacement ? `替换为「${state.lastReplace.replacement}」` : '删掉' }}，共 {{ state.lastReplace.count.toLocaleString() }} 处。</span>
      <button type="button" class="m-link" :disabled="undoing" :aria-busy="undoing" @click="undo">{{ undoing ? '正在撤销…' : '撤销这次替换' }}</button>
    </div>
    <div ref="hitsBox" class="find-hits" :data-hits="listedHits" @focusin="onFocusin" @focusout="onFocusout">
      <p v-if="!term" class="find-empty">快捷键 Ctrl+Shift+F 直接打开这里。查到的原句按章列出，点一条跳到那一章并选中。</p>
      <p v-else-if="!total" class="find-empty">{{ state.scope === 'volume' ? '本卷' : '全书' }}正文里没有「{{ term }}」。<template v-if="state.scope === 'volume'">可以切到「全书」再找。</template></p>
      <template v-else>
        <template v-for="{ row, index, gap } in view.items" :key="row.key">
          <div v-if="gap" :style="{ height: gap + 'px' }" />
          <div class="find-slot" :data-row="index" :data-row-key="row.key">
            <div v-if="row.type === 'chapter'" class="find-row">
              <label v-if="state.replacing" class="m-check find-pick" :title="row.group.locked ? '已锁定的章不替换' : undefined">
                <input type="checkbox" :checked="isPicked(row.group)" :indeterminate="isPicked(row.group) && skippedOf(row.group) > 0" :disabled="row.group.locked"
                  :aria-label="`替换第 ${row.group.chapter.chapterIndex + 1} 章的 ${row.group.count} 处`" @change="toggleChapter(row.group.chapter.id)">
              </label>
              <button type="button" class="find-ch" :aria-expanded="!state.closed.has(row.group.chapter.id)" @click="toggle(row.group.chapter.id)">
                <V3Icon :name="state.closed.has(row.group.chapter.id) ? 'chevR' : 'chevD'" size="s" />
                <span>第 {{ row.group.chapter.chapterIndex + 1 }} 章 · {{ chapterTitleForDisplay(row.group.chapter.title, row.group.chapter.chapterIndex, '未命名') }}</span>
                <small>{{ state.replacing && row.group.locked ? '已锁定' : `${row.group.count} 处` }}</small>
              </button>
            </div>
            <div v-else-if="row.type === 'hit'" class="find-row">
              <label v-if="state.replacing" class="m-check find-pick hit">
                <input type="checkbox" :checked="hitPicked(groupOf(row.hit), row.hit)" :disabled="!isPicked(groupOf(row.hit))" aria-label="替换这一处" @change="toggleHit(row.hit)">
              </label>
              <button type="button" class="find-hit" :class="{ on: state.active === row.hit.chapterId + ':' + row.hit.nth }" @click="jump(row.hit)">
                {{ row.hit.before }}<template v-if="state.replacing && hitPicked(groupOf(row.hit), row.hit)"><del>{{ term }}</del><ins v-if="state.replacement">{{ state.replacement }}</ins></template><mark v-else>{{ term }}</mark>{{ row.hit.after }}
              </button>
            </div>
            <p v-else class="find-more">另有 {{ (row.group.count - row.group.hits.length).toLocaleString() }} 处没有列出，随本章一起替换。</p>
          </div>
        </template>
        <div v-if="view.tail" :style="{ height: view.tail + 'px' }" />
      </template>
    </div>
    <div v-if="state.replacing" class="find-act">
      <button type="button" class="m-btn sm pri block" :disabled="!canPreview" :title="previewBlocked" @click="openPreview">预览替换{{ picked && canPreview ? `（${picked.toLocaleString()} 处）` : '' }}</button>
    </div>
    <p v-else class="find-next">只查正文，不含细纲和典籍。</p>

    <V3Modal v-model:show="previewOpen" size="wide" title="预览替换" :description="previewDescription" :closable="!applying">
      <ul class="rp-notes">
        <li v-if="finishedCount">其中 {{ finishedCount }} 章已完成或已定稿：替换后状态不变，但原来的审校结果不再算数，需要时可以重新审校。</li>
        <li v-if="lockedCount">已锁定的 {{ lockedCount }} 章不替换。</li>
        <li>每章替换前都会留一份「全书替换前版本」，可以在该章的「版本历史」里恢复；也可以在查找栏点「撤销这次替换」一起恢复。</li>
      </ul>
      <p v-if="applyError" class="rp-error" role="alert">{{ applyError }}</p>
      <WriteReplacePreview :chapters="previewChapters" :paragraph-limit="PREVIEW_PARAGRAPHS" />
      <template #footer>
        <button type="button" class="m-btn" :disabled="applying" @click="previewOpen = false">取消</button>
        <button type="button" class="m-btn zhu" :disabled="applying || !plans.length" :aria-busy="applying" @click="confirmReplace">{{ applying ? '正在替换…' : `替换 ${planTotal.toLocaleString()} 处` }}</button>
      </template>
    </V3Modal>
  </div>
</template>

<script setup lang="ts">
// 写作台左栏的「查找」：在全书或本卷的章节正文里查一个词，按章列出原句；点一条，由写作台跳到那一章并选中第 n 处。
// 当前章用编辑器里的实时文字，其他章用已保存的正文。
// 打开「替换」后可以按章、按条勾选，先预览差异再替换；替换和撤销由写作台保存（见 WriteView 的 applyBookReplace）。
// 结果再多也只挂载看得见的几十行（useVirtualRows）；查找、勾选、替换仍按全部结果算。
import { computed, ref, shallowRef, watch } from 'vue'
import type { Chapter } from '@/types/novel'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import { useMessage } from '@/v3/feedback'
import { errorText } from '@/services/userFacingError'
import { chapterTitleForDisplay } from './chapterNumber'
import { clearFindCache, findInChapter, findState as state, forgetMissingChapters, type FindHit, type FindTarget } from './writeFind'
import { FINISHED_STATUSES, hitKey, planBookReplace, type BookReplaceRequest, type ChapterReplacePlan } from './bookReplace'
import { useVirtualRows } from './useVirtualRows'
import WriteReplacePreview from './WriteReplacePreview.vue'

type Hit = FindHit

const PER_CHAPTER = 50
const PREVIEW_PARAGRAPHS = 20
const props = defineProps<{
  chapters: Chapter[]; volumeChapterIds: string[]; currentChapterId: string; currentContent: string
  /** 保存替换；正文已变化等情况会抛出说明 */
  applyReplace?: (request: BookReplaceRequest) => Promise<void>
  /** 撤销上一次替换：restored 是恢复的章数，skipped 是之后又改过、没有恢复的章数 */
  undoReplace?: () => Promise<{ restored: number; skipped: number }>
}>()
const emit = defineEmits<{ jump: [target: FindTarget] }>()
const message = useMessage()

const input = ref<HTMLInputElement>()
const term = computed(() => state.query.trim())
const textOf = (chapter: Chapter) => chapter.id === props.currentChapterId ? props.currentContent : chapter.content || ''
const scoped = computed(() => {
  const volume = new Set(props.volumeChapterIds)
  return props.chapters.filter(chapter => state.scope === 'book' || volume.has(chapter.id))
})

// 查找结果只跟查找词、范围和各章正文有关；每章的结果按正文缓存（见 writeFind 的 findInChapter），
// 所以改当前章只重查这一章。勾选状态另算（isPicked、skippedOf），勾选不会重新查找。
const groups = computed(() => {
  const q = term.value
  if (!q) return []
  forgetMissingChapters(new Set(props.chapters.map(chapter => chapter.id)))
  return scoped.value.flatMap(chapter => {
    const { hits, count } = findInChapter(chapter.id, textOf(chapter), q, PER_CHAPTER)
    return count ? [{ chapter, hits, count, locked: chapter.status === 'locked' }] : []
  })
})
type Group = typeof groups.value[number]
const total = computed(() => groups.value.reduce((sum, group) => sum + group.count, 0))
const capped = computed(() => groups.value.some(group => group.count > PER_CHAPTER))
const flat = computed(() => groups.value.flatMap(group => group.hits))
/** 每章取消勾选了几处（只数列出来的那些）。勾选变了只重算这里。 */
const skipped = computed(() => {
  const listed = new Map(groups.value.map(group => [group.chapter.id, group.hits.length]))
  const counts = new Map<string, number>()
  for (const key of state.skipHits) {
    const at = key.lastIndexOf(':'), id = key.slice(0, at), nth = Number(key.slice(at + 1))
    if (nth < (listed.get(id) ?? 0)) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts
})
function isPicked(group: Group) { return !group.locked && !state.skipChapters.has(group.chapter.id) }
function skippedOf(group: Group) { return skipped.value.get(group.chapter.id) ?? 0 }
const picked = computed(() => groups.value.reduce((sum, group) => sum + (isPicked(group) ? group.count - skippedOf(group) : 0), 0))

// 结果摊平成行：章名一行、每处一行、「另有几处没有列出」一行。原句行按章缓存（查找缓存返回同一个数组就复用），
// 改当前章不用把几万行都重建。
type Row = { key: string; type: 'chapter' | 'more'; group: Group } | { key: string; type: 'hit'; hit: Hit }
const hitRows = new WeakMap<Hit[], Row[]>()
function rowsOfHits(hits: Hit[]) {
  let rows = hitRows.get(hits)
  if (!rows) hitRows.set(hits, rows = hits.map(hit => ({ key: `h:${hit.chapterId}:${hit.nth}`, type: 'hit', hit })))
  return rows
}
const groupById = computed(() => new Map(groups.value.map(group => [group.chapter.id, group])))
const groupOf = (hit: Hit) => groupById.value.get(hit.chapterId)!
const rows = computed(() => {
  const list: Row[] = []
  for (const group of groups.value) {
    const id = group.chapter.id
    list.push({ key: 'c:' + id, type: 'chapter', group })
    if (state.closed.has(id)) continue
    for (const row of rowsOfHits(group.hits)) list.push(row)
    if (state.replacing && group.count > group.hits.length && isPicked(group)) list.push({ key: 'm:' + id, type: 'more', group })
  }
  return list
})
const listedHits = computed(() => rows.value.reduce((sum, row) => sum + (row.type === 'hit' ? 1 : 0), 0))
const hitsBox = ref<HTMLElement>()
const ROW_HEIGHT: Record<Row['type'], number> = { chapter: 30, hit: 50, more: 24 }
const { view, onFocusin, onFocusout } = useVirtualRows(rows, hitsBox, { estimate: row => ROW_HEIGHT[row.type] })

// 换了查找词或范围，第几处就对不上了，勾选从头来
watch([term, () => state.scope], () => { state.skipChapters.clear(); state.skipHits.clear() })
// 清空查找词时结果列表不再计算，缓存在这里清
watch(term, query => { if (!query) clearFindCache() })

function toggle(id: string) {
  if (!state.closed.delete(id)) state.closed.add(id)
}
function jump(hit: Hit | undefined) {
  if (!hit) return
  state.active = hit.chapterId + ':' + hit.nth
  emit('jump', { chapterId: hit.chapterId, query: hit.query, nth: hit.nth })
}
function hitPicked(group: Group, hit: Hit) { return isPicked(group) && !state.skipHits.has(hitKey(hit.chapterId, hit.nth)) }
function toggleChapter(id: string) {
  if (state.skipChapters.delete(id)) {
    for (const key of [...state.skipHits]) if (key.startsWith(id + ':')) state.skipHits.delete(key)
  } else state.skipChapters.add(id)
}
function toggleHit(hit: Hit) {
  const key = hitKey(hit.chapterId, hit.nth)
  if (!state.skipHits.delete(key)) state.skipHits.add(key)
}

const sameText = computed(() => term.value === state.replacement)
const canPreview = computed(() => !!props.applyReplace && picked.value > 0 && !sameText.value)
const previewBlocked = computed(() => !term.value ? '先输入要查找的文字' : sameText.value ? '替换内容和查找内容相同'
  : !picked.value ? '没有勾选要替换的位置' : undefined)

const previewOpen = ref(false)
// shallowRef：几十万个差异片段只读不改，不需要逐个做成响应式
const plans = shallowRef<ChapterReplacePlan[]>([])
const applying = ref(false)
const applyError = ref('')
const planTotal = computed(() => plans.value.reduce((sum, plan) => sum + plan.count, 0))
const chapterById = computed(() => new Map(props.chapters.map(chapter => [chapter.id, chapter])))
const previewChapters = computed(() => plans.value.map(plan => {
  const chapter = chapterById.value.get(plan.chapterId)
  return { plan, label: chapter ? `第 ${chapter.chapterIndex + 1} 章 · ${chapterTitleForDisplay(chapter.title, chapter.chapterIndex, '未命名')}` : '已删除的章节' }
}))
const finishedCount = computed(() => plans.value.filter(plan => FINISHED_STATUSES.includes(chapterById.value.get(plan.chapterId)?.status ?? 'draft')).length)
const lockedCount = computed(() => groups.value.filter(group => group.locked).length)
const previewDescription = computed(() => {
  const range = `共 ${planTotal.value.toLocaleString()} 处，涉及 ${plans.value.length} 章。`
  return state.replacement ? `把「${term.value}」替换为「${state.replacement}」，${range}` : `删掉勾选的「${term.value}」，${range}`
})

// 关掉预览就放掉差异片段（高频词时有几十万个）
watch(previewOpen, open => { if (!open) plans.value = [] })

function openPreview() {
  if (!canPreview.value) return
  const skips = { chapters: state.skipChapters, hits: state.skipHits }
  plans.value = planBookReplace(scoped.value.map(chapter => ({ id: chapter.id, status: chapter.status, content: textOf(chapter) })),
    term.value, state.replacement, skips)
  applyError.value = ''
  previewOpen.value = true
}
async function confirmReplace() {
  if (!props.applyReplace || applying.value || !plans.value.length) return
  applying.value = true; applyError.value = ''
  try {
    const count = planTotal.value, chapters = plans.value.length
    await props.applyReplace({ query: term.value, replacement: state.replacement, plans: plans.value })
    previewOpen.value = false
    state.skipChapters.clear(); state.skipHits.clear()
    message.success(`已替换 ${count.toLocaleString()} 处，涉及 ${chapters} 章`)
  } catch (cause) {
    applyError.value = errorText(cause, '替换没有保存，请重新预览后再试。')
  } finally { applying.value = false }
}

const undoing = ref(false)
async function undo() {
  if (!props.undoReplace || undoing.value) return
  undoing.value = true
  try {
    const { restored, skipped } = await props.undoReplace()
    if (skipped) message.warning(`已恢复 ${restored} 章；另有 ${skipped} 章在替换后又改过，没有恢复，可以在该章「版本历史」里找「全书替换前版本」。`)
    else message.success(`已撤销替换，恢复了 ${restored} 章`)
  } catch (cause) {
    message.error(errorText(cause, '撤销没有完成，请重试。'))
  } finally { undoing.value = false }
}

function focus() { input.value?.focus(); input.value?.select() }
defineExpose({ focus })
</script>

<style scoped>
.find-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; padding: 4px 10px 10px; }
.find-q { position: relative; }
.find-q > :first-child { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: var(--ink-4); pointer-events: none; }
.find-q .m-input { width: 100%; padding-left: 28px; }
.find-opts { display: flex; align-items: center; gap: 6px; color: var(--ink-3); font-size: 12px; }
.find-toggle { margin-left: auto; }
.find-toggle.on { background: var(--zhu-soft); color: var(--zhu); }
.find-sum { margin: 0; color: var(--ink-3); font-size: 12px; }
.find-sum b { color: var(--ink); font: 600 12px var(--f-num); }
.find-done { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; padding: 6px 8px; border-radius: var(--r-s); background: var(--qing-soft); color: var(--ink-2); font-size: 12px; line-height: 1.6; }
.find-hits { flex: 1; min-height: 0; overflow: auto; overflow-anchor: none; margin: 0 -4px; }
/* 每行外面一层：量行高用，行距和行内的外边距都算在里面 */
.find-slot { display: flow-root; padding-bottom: 2px; }
.find-row { display: flex; align-items: flex-start; min-width: 0; }
.find-row > button { flex: 1; min-width: 0; }
.find-pick { flex: none; padding: 6px 2px 0 4px; }
.find-pick.hit { padding-left: 20px; }
.find-ch { display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px 4px 4px; border: 0; background: transparent; color: var(--ink-2); font-size: 12.5px; font-weight: 600; text-align: left; cursor: pointer; }
.find-ch span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.find-ch small { margin-left: auto; flex: none; color: var(--ink-4); font: 400 11.5px var(--f-num); }
.find-hit { display: block; width: 100%; padding: 4px 8px 4px 22px; border: 0; border-radius: var(--r-s); background: transparent; color: var(--ink-2); font-size: 12.5px; line-height: 1.65; text-align: left; cursor: pointer; }
.find-pick + .find-hit { padding-left: 6px; }
.find-hit:hover, .find-hit:focus-visible { background: var(--paper); }
.find-hit.on { background: var(--zhu-soft); }
.find-hit mark { padding: 0 1px; border-radius: 2px; background: var(--jin-soft); color: var(--ink); }
.find-hit del { color: var(--zhu); }
.find-hit ins { padding: 0 1px; border-radius: 2px; background: var(--qing-soft); color: var(--qing); text-decoration: none; }
.find-more { margin: 0 0 4px 46px; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.find-empty { margin: 12px 4px; color: var(--ink-4); font-size: 12.5px; line-height: 1.7; }
.find-next { margin: 0; padding-top: 8px; border-top: 1px dashed var(--line); color: var(--ink-4); font-size: 11.5px; line-height: 1.6; }
.find-act { padding-top: 8px; border-top: 1px dashed var(--line); }
.rp-notes { margin: 0 0 12px; padding-left: 18px; color: var(--ink-3); font-size: 12.5px; line-height: 1.7; }
.rp-error { margin: 0 0 12px; padding: 8px 12px; border: 1px solid var(--zhu); border-radius: var(--r-s); background: var(--zhu-soft); color: var(--zhu); font-size: 13px; }
</style>
