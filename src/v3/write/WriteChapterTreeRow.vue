<template>
  <div class="tree-row" @contextmenu.prevent="emit('menu', $event, chapter.id)">
    <button type="button" class="tree-item" :class="{ on: active, pending }" :aria-current="live ? 'page' : undefined"
      :aria-busy="pending || undefined" @click="emit('open', chapter.id)">
      <span class="tree-number">{{ chapter.chapterIndex + 1 }}</span><span class="tree-dot" :class="dot" />
      <span class="tree-label">{{ chapterTitleForDisplay(live ? live.title : chapter.title, chapter.chapterIndex, '未命名') }}</span><small v-if="pending" class="tree-pending" role="status">正在保存…</small>
      <small v-else-if="completing" class="tree-pending" role="status">完成中…</small>
      <small v-else-if="TREE_STATUS[dot]" class="tree-st" :class="dot">{{ TREE_STATUS[dot] }}</small>
      <small v-else class="m-num">{{ (live ? live.wordCount : chapter.wordCount).toLocaleString() }}</small>
    </button>
    <button type="button" class="tree-del" :title="`删除第 ${chapter.chapterIndex + 1} 章`" :aria-label="`删除第 ${chapter.chapterIndex + 1} 章`" :disabled="deleteDisabled"
      @click="emit('delete', chapter.id)"><V3Icon name="trash" size="s" /></button>
  </div>
</template>

<script lang="ts">
/** 正在写的那一章的实时标题、字数和状态点。只有这一行读它，所以打字时其余行不重画。 */
export interface ChapterTreeLive { title: string; wordCount: number; dot: string }
</script>

<script setup lang="ts">
import { computed } from 'vue'
import V3Icon from '../components/V3Icon.vue'
import { chapterDot } from '../selectors/chapterWorkflow'
import { chapterTitleForDisplay } from './chapterNumber'
import type { Chapter } from '@/types/novel'

const props = defineProps<{ chapter: Chapter; live?: ChapterTreeLive; active: boolean; pending: boolean; /** 正在后台「完成本章」 */ completing: boolean; /** 因为别处的改动退回了「写作中」，正文没变 */ reopened: boolean; deleteDisabled: boolean }>()
const emit = defineEmits<{ open: [id: string]; delete: [id: string]; menu: [event: MouseEvent, id: string] }>()
/** 当前章用实时状态，其余章用保存的状态；待修订、需重审、可重审、待写直接写在章名后面。 */
const TREE_STATUS: Record<string, string> = { revision: '待修订', stale: '需重审', recheck: '可重审', empty: '待写' }
const dot = computed(() => props.live ? props.live.dot : props.reopened ? 'stale' : chapterDot(props.chapter))
</script>

<style scoped>
.tree-item { width: 100%; display: flex; align-items: center; gap: 8px; padding: 5px 8px 5px 12px; border-radius: 6px; text-align: left; color: var(--ink-2); font-size: 13px; }
/* 目录外看不见的行跳过排版和绘制：长书的目录有上千行，不跳过的话每打一个字都要连它们一起排。
   占位高度要等于一行的实际高度，滚动条和定位到当前章才不会跳；外扩 4px 不裁掉焦点框和当前章的阴影。 */
.tree-row { position: relative; content-visibility: auto; contain-intrinsic-block-size: auto 30.8px; overflow-clip-margin: 4px; }.tree-row .tree-item { padding-right: 30px; }
.tree-del { position: absolute; right: 4px; top: 50%; translate: 0 -50%; width: 22px; height: 22px; border-radius: 5px; display: grid; place-items: center; color: var(--ink-3); opacity: 0; }
.tree-row:hover .tree-del, .tree-del:focus-visible { opacity: 1; }.tree-row:hover .tree-item small { visibility: hidden; }.tree-del:hover { background: var(--hover); color: var(--zhu); }.tree-del:disabled { opacity: 0; }
.tree-item:hover { background: var(--hover); }.tree-item.on { background: var(--paper); color: var(--ink); box-shadow: var(--shadow-1); font-weight: 600; }
.tree-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--line-2); }.tree-dot.empty { background: transparent; border: 1px solid var(--ink-4); }
.tree-dot.done, .tree-dot.recheck { background: var(--qing); }.tree-dot.ok { background: var(--qing); box-shadow: inset 0 0 0 1px var(--paper); border: 1px solid var(--qing); }.tree-dot.work { background: var(--dai); }.tree-dot.lock { background: var(--ink-2); }.tree-dot.revision { background: var(--zhu-solid); }.tree-dot.stale { background: var(--zi); }
.tree-number { width: 22px; flex: none; font: 11px var(--f-num); color: var(--ink-3); }.tree-label { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.tree-item small { color: var(--ink-3); font-size: 12px; font-weight: 400; }
.tree-item.pending .tree-label { color: var(--dai); }.tree-item small.tree-pending { color: var(--dai); white-space: nowrap; }
.tree-item small.tree-st { white-space: nowrap; }.tree-st.revision { color: var(--zhu); }.tree-st.stale, .tree-st.recheck { color: var(--zi); }.tree-st.empty { color: var(--ink-4); }
</style>
