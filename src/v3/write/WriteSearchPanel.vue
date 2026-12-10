<template>
  <div class="find-panel">
    <div class="find-q">
      <V3Icon name="search" size="s" />
      <input ref="input" v-model="state.query" class="m-input" type="search" placeholder="查找全书正文，例如人名、物件、口头禅" aria-label="查找全书正文"
        @keydown.enter.prevent="jump(flat[0])">
    </div>
    <div class="find-opts">范围
      <div class="m-seg" role="group" aria-label="查找范围">
        <button type="button" :class="{ on: state.scope === 'book' }" :aria-pressed="state.scope === 'book'" @click="state.scope = 'book'">全书</button>
        <button type="button" :class="{ on: state.scope === 'volume' }" :aria-pressed="state.scope === 'volume'" @click="state.scope = 'volume'">本卷</button>
      </div>
    </div>
    <p class="find-sum" role="status">
      <template v-if="!term">输入后立即查找。</template>
      <template v-else-if="total">找到 <b>{{ total.toLocaleString() }}</b> 处，分布在 <b>{{ groups.length }}</b> 章<template v-if="capped">（每章最多列 {{ PER_CHAPTER }} 处）</template></template>
    </p>
    <div class="find-hits">
      <p v-if="!term" class="find-empty">快捷键 Ctrl+Shift+F 直接打开这里。查到的原句按章列出，点一条跳到那一章并选中。</p>
      <p v-else-if="!total" class="find-empty">{{ state.scope === 'volume' ? '本卷' : '全书' }}正文里没有「{{ term }}」。<template v-if="state.scope === 'volume'">可以切到「全书」再找。</template></p>
      <template v-for="group in groups" v-else :key="group.chapter.id">
        <button type="button" class="find-ch" :aria-expanded="!state.closed.has(group.chapter.id)" @click="toggle(group.chapter.id)">
          <V3Icon :name="state.closed.has(group.chapter.id) ? 'chevR' : 'chevD'" size="s" />
          <span>第 {{ group.chapter.chapterIndex + 1 }} 章 · {{ chapterTitleForDisplay(group.chapter.title, group.chapter.chapterIndex, '未命名') }}</span>
          <small>{{ group.count }} 处</small>
        </button>
        <template v-if="!state.closed.has(group.chapter.id)">
          <button v-for="hit in group.hits" :key="hit.nth" type="button" class="find-hit" :class="{ on: state.active === group.chapter.id + ':' + hit.nth }"
            @click="jump(hit)">{{ hit.before }}<mark>{{ term }}</mark>{{ hit.after }}</button>
        </template>
      </template>
    </div>
    <p class="find-next">只查正文，不含细纲和典籍。</p>
  </div>
</template>

<script setup lang="ts">
// 写作台左栏的「查找」：在全书或本卷的章节正文里查一个词，按章列出原句；点一条，由写作台跳到那一章并选中第 n 处。
// 当前章用编辑器里的实时文字，其他章用已保存的正文。
import { computed, ref } from 'vue'
import type { Chapter } from '@/types/novel'
import V3Icon from '@/v3/components/V3Icon.vue'
import { chapterTitleForDisplay } from './chapterNumber'
import { findState as state, type FindTarget } from './writeFind'

interface Hit extends FindTarget { before: string; after: string }

const PER_CHAPTER = 50
const props = defineProps<{ chapters: Chapter[]; volumeChapterIds: string[]; currentChapterId: string; currentContent: string }>()
const emit = defineEmits<{ jump: [target: FindTarget] }>()

const input = ref<HTMLInputElement>()
const term = computed(() => state.query.trim())


const groups = computed(() => {
  const q = term.value
  if (!q) return []
  const volume = new Set(props.volumeChapterIds)
  return props.chapters.filter(chapter => state.scope === 'book' || volume.has(chapter.id)).flatMap(chapter => {
    const text = chapter.id === props.currentChapterId ? props.currentContent : chapter.content || ''
    const hits: Hit[] = []
    let count = 0
    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) {
      if (count < PER_CHAPTER) {
        // 原句：命中前后各取一段，不跨段落
        const lineStart = text.lastIndexOf('\n', at) + 1
        const lineEnd = text.indexOf('\n', at + q.length)
        const start = Math.max(lineStart, at - 18)
        const end = Math.min(lineEnd < 0 ? text.length : lineEnd, at + q.length + 26)
        hits.push({ chapterId: chapter.id, query: q, nth: count, before: (start > lineStart ? '…' : '') + text.slice(start, at),
          after: text.slice(at + q.length, end) + (end < (lineEnd < 0 ? text.length : lineEnd) ? '…' : '') })
      }
      count++
    }
    return count ? [{ chapter, hits, count }] : []
  })
})
const total = computed(() => groups.value.reduce((sum, group) => sum + group.count, 0))
const capped = computed(() => groups.value.some(group => group.count > PER_CHAPTER))
const flat = computed(() => groups.value.flatMap(group => group.hits))

function toggle(id: string) {
  if (!state.closed.delete(id)) state.closed.add(id)
}
function jump(hit: Hit | undefined) {
  if (!hit) return
  state.active = hit.chapterId + ':' + hit.nth
  emit('jump', { chapterId: hit.chapterId, query: hit.query, nth: hit.nth })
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
.find-sum { margin: 0; color: var(--ink-3); font-size: 12px; }
.find-sum b { color: var(--ink); font: 600 12px var(--f-num); }
.find-hits { flex: 1; min-height: 0; overflow: auto; display: grid; align-content: start; gap: 2px; margin: 0 -4px; }
.find-ch { display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px 4px 4px; border: 0; background: transparent; color: var(--ink-2); font-size: 12.5px; font-weight: 600; text-align: left; cursor: pointer; }
.find-ch span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.find-ch small { margin-left: auto; flex: none; color: var(--ink-4); font: 400 11.5px var(--f-num); }
.find-hit { display: block; width: 100%; padding: 4px 8px 4px 22px; border: 0; border-radius: var(--r-s); background: transparent; color: var(--ink-2); font-size: 12.5px; line-height: 1.65; text-align: left; cursor: pointer; }
.find-hit:hover, .find-hit:focus-visible { background: var(--paper); }
.find-hit.on { background: var(--zhu-soft); }
.find-hit mark { padding: 0 1px; border-radius: 2px; background: var(--jin-soft); color: var(--ink); }
.find-empty { margin: 12px 4px; color: var(--ink-4); font-size: 12.5px; line-height: 1.7; }
.find-next { margin: 0; padding-top: 8px; border-top: 1px dashed var(--line); color: var(--ink-4); font-size: 11.5px; line-height: 1.6; }
</style>
