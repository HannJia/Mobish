<template>
  <div v-if="items.length" ref="root" class="recovery-notice" @keydown.esc.stop="close(true)">
    <Transition name="recovery-chip" appear>
      <button ref="chip" type="button" class="recovery-chip" :class="{ open }" :aria-expanded="open" aria-controls="write-recovery-pop"
        :title="open ? '收起' : '查看上次没保存的正文'" @click="toggle">
        <i class="recovery-dot" aria-hidden="true" /><V3Icon name="clock" size="s" />
        <span>可恢复草稿</span><b class="m-num">{{ items.length }}</b>
      </button>
    </Transition>
    <Transition name="recovery-pop">
      <section v-if="open" id="write-recovery-pop" ref="pop" class="recovery-pop" role="dialog" aria-label="可恢复草稿" tabindex="-1">
        <header class="recovery-head">
          <strong>上次没保存的正文</strong>
          <button type="button" class="m-ibtn" aria-label="收起" @click="close(true)"><V3Icon name="x" size="s" /></button>
        </header>
        <p class="recovery-note">载入后替换编辑区里的正文，保存后才生效。</p>
        <ul class="recovery-list">
          <li v-for="item in items" :key="item.draft.id" class="recovery-item">
            <div class="recovery-meta">
              <span>{{ item.time }}</span>
              <span class="m-num">{{ item.words.toLocaleString() }} 字</span>
              <span class="recovery-delta" :class="{ more: item.delta > 0 }">{{ deltaLabel(item.delta) }}</span>
            </div>
            <p class="recovery-excerpt" :title="item.excerpt.changed ? '标出的是与编辑区不同的部分' : undefined"><span>{{ item.excerpt.lead }}<mark v-if="item.excerpt.changed">{{ item.excerpt.changed }}</mark>{{ item.excerpt.tail }}</span></p>
            <details v-if="item.content.length > EXCERPT" class="recovery-full">
              <summary>查看全文</summary>
              <div class="recovery-text">{{ item.content }}</div>
            </details>
            <div class="recovery-actions">
              <button type="button" class="m-btn sm ghost danger" :disabled="busy" @click="discard(item.draft)">丢弃</button>
              <button type="button" class="m-btn sm pri" :disabled="busy" @click="restore(item.draft)">载入编辑区</button>
            </div>
          </li>
        </ul>
      </section>
    </Transition>
  </div>
</template>

<script setup lang="ts">
defineOptions({ name: 'WriteRecoveryNotice' })
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import V3Icon from '@/v3/components/V3Icon.vue'
import { useDialog } from '@/v3/feedback'
import type { EditorDraft } from '@/types/editorRecovery'

const props = defineProps<{ drafts: EditorDraft[]; current: string; busy?: boolean }>()
const emit = defineEmits<{ restore: [draft: EditorDraft]; discard: [draft: EditorDraft] }>()

const EXCERPT = 90, LEAD = 24
const dialog = useDialog()
const open = ref(false)
const root = ref<HTMLElement>(), chip = ref<HTMLButtonElement>(), pop = ref<HTMLElement>()

const currentWords = computed(() => countWords(props.current))
const items = computed(() => [...props.drafts]
  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  .map(draft => {
    const content = typeof draft.payload?.content === 'string' ? draft.payload.content : ''
    const words = countWords(content)
    return { draft, content, words, delta: words - currentWords.value, time: formatTime(draft.updatedAt), excerpt: excerptOf(content, props.current) }
  }))

watch(() => items.value.length, length => { if (!length) open.value = false })

function countWords(text: string): number { return text.replace(/\s/g, '').length }

/** 摘录草稿里与编辑区不同的那一段，前面带一点上文；完全相同或只是更短时摘录结尾。 */
function excerptOf(content: string, current: string): { lead: string; changed: string; tail: string } {
  if (!content.trim()) return { lead: '（空白正文）', changed: '', tail: '' }
  let start = 0
  while (start < content.length && content[start] === current[start]) start++
  if (start >= content.length) {
    const text = content.trim()
    return { lead: text.length > EXCERPT ? '…' + text.slice(-EXCERPT) : text, changed: '', tail: '' }
  }
  const leadFrom = Math.max(0, start - LEAD)
  const changedEnd = Math.min(content.length, start + EXCERPT - LEAD)
  return { lead: (leadFrom ? '…' : '') + content.slice(leadFrom, start), changed: content.slice(start, changedEnd), tail: changedEnd < content.length ? '…' : '' }
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return `今天 ${time}`
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`
}

function deltaLabel(delta: number): string {
  if (!delta) return '与当前字数相同'
  return delta > 0 ? `比当前多 ${delta.toLocaleString()} 字` : `比当前少 ${(-delta).toLocaleString()} 字`
}

function onPointerDown(event: PointerEvent) {
  if (root.value && !root.value.contains(event.target as Node)) close(false)
}

function toggle() {
  if (open.value) { close(true); return }
  open.value = true
  document.addEventListener('pointerdown', onPointerDown, true)
  void nextTick(() => pop.value?.focus())
}

function close(returnFocus: boolean) {
  if (!open.value) return
  open.value = false
  document.removeEventListener('pointerdown', onPointerDown, true)
  if (returnFocus) chip.value?.focus()
}

function restore(draft: EditorDraft) {
  close(false)
  emit('restore', draft)
}

function discard(draft: EditorDraft) {
  dialog.warning({
    title: '丢弃这份草稿？', content: '丢弃后不能再载入。编辑区里的正文不受影响。', positiveText: '丢弃', negativeText: '保留',
    onPositiveClick: () => { emit('discard', draft) },
  })
}

onBeforeUnmount(() => document.removeEventListener('pointerdown', onPointerDown, true))
</script>

<style scoped>
/* 浮在写作区右上角，不占文档流：出现、收起都不会推动正文。 */
.recovery-notice { position: absolute; z-index: 30; top: 4px; right: 16px; display: flex; flex-direction: column; align-items: flex-end; pointer-events: none; }
.recovery-notice > * { pointer-events: auto; }
.recovery-chip { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px 0 9px; border: 1px solid var(--line); border-radius: 13px; background: var(--paper); color: var(--ink-2); font: 500 12px var(--f-ui); box-shadow: var(--shadow-1); cursor: pointer; transition: border-color var(--motion-fast), color var(--motion-fast), background var(--motion-fast); }
.recovery-chip:hover, .recovery-chip.open { border-color: var(--jin); color: var(--ink); }
.recovery-chip.open { background: var(--jin-soft); }
.recovery-chip .icon { color: var(--jin); }
.recovery-chip b { min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--jin-soft); color: var(--jin); font-size: 11px; line-height: 16px; text-align: center; }
.recovery-chip.open b { background: var(--paper); }
.recovery-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--jin); }
.recovery-chip.open .recovery-dot { display: none; }

.recovery-pop { margin-top: 8px; width: min(340px, calc(100vw - 48px)); max-height: min(440px, 62vh); display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); box-shadow: var(--shadow-2); outline: none; overflow: hidden; }
.recovery-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 8px 0 14px; }
.recovery-head strong { font: 600 14px var(--f-serif); color: var(--ink); }
.recovery-note { margin: 2px 14px 10px; font-size: 12px; line-height: 1.6; color: var(--ink-3); }
.recovery-list { margin: 0; padding: 0; list-style: none; overflow: auto; border-top: 1px solid var(--line); }
.recovery-item { padding: 12px 14px; }
.recovery-item + .recovery-item { border-top: 1px dashed var(--line); }
.recovery-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 12px; color: var(--ink-3); }
.recovery-delta.more { color: var(--jin); }
.recovery-excerpt { margin: 8px 0 0; padding: 8px 10px; border-left: 2px solid var(--line-2); background: var(--panel); border-radius: 0 var(--r-s) var(--r-s) 0; font: 13px/1.7 var(--f-serif); color: var(--ink-2); overflow-wrap: anywhere; }
.recovery-excerpt > span { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.recovery-excerpt mark { background: var(--jin-soft); color: var(--ink); border-radius: 2px; padding: 0 1px; }
.recovery-full { margin-top: 6px; font-size: 12px; }
.recovery-full summary { cursor: pointer; color: var(--dai); width: max-content; }
.recovery-text { margin-top: 6px; max-height: 180px; overflow: auto; padding: 8px 10px; border: 1px solid var(--line); border-radius: var(--r-s); font: 13px/1.75 var(--f-serif); color: var(--ink-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.recovery-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }

.recovery-chip-enter-active { transition: opacity var(--motion-normal), transform var(--motion-normal); }
.recovery-chip-enter-from { opacity: 0; transform: translateY(-4px); }
.recovery-pop-enter-active, .recovery-pop-leave-active { transition: opacity var(--motion-fast), transform var(--motion-fast); transform-origin: top right; }
.recovery-pop-enter-from, .recovery-pop-leave-to { opacity: 0; transform: translateY(-4px) scale(.98); }
</style>
