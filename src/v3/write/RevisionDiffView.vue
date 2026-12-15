<template>
  <div class="rd" role="group" aria-label="改前改后对照">
    <template v-for="(row, index) in diff.rows" :key="index">
      <p v-if="row.kind === 'same'" class="rd-line rd-same">{{ row.text }}</p>
      <p v-else-if="row.kind === 'gap'" class="rd-gap">中间 {{ row.count }} 段没有改动</p>
      <template v-else>
        <label v-if="selectable && firstOfBlock(index)" class="m-check rd-pick">
          <input type="checkbox" :checked="!skipped.has(row.block)" @change="emit('toggle', row.block)">
          第 {{ row.block + 1 }} 处{{ skipped.has(row.block) ? '：保留原文' : '' }}
        </label>
        <p class="rd-line" :class="['rd-' + row.kind, { 'rd-off': skipped.has(row.block), 'rd-part': row.pieces.length > 1 }]">
          <span class="m-sr">{{ row.kind === 'del' ? '改前：' : '改后：' }}</span>
          <template v-for="(piece, at) in row.pieces" :key="at"><del v-if="piece.kind === 'del'">{{ piece.text }}</del><ins v-else-if="piece.kind === 'ins'">{{ piece.text }}</ins><template v-else>{{ piece.text }}</template></template>
          <span v-if="!row.pieces.length" class="m-muted">（空行）</span>
        </p>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { RevisionDiff } from './revisionDiff'

const props = defineProps<{ diff: RevisionDiff; skipped?: ReadonlySet<number>; selectable?: boolean }>()
const emit = defineEmits<{ toggle: [block: number] }>()
const skipped = computed(() => props.skipped ?? new Set<number>())

/** 每处改动的第一行上方放勾选框。 */
function firstOfBlock(index: number) {
  const row = props.diff.rows[index], prev = props.diff.rows[index - 1]
  return 'block' in row && !(prev && 'block' in prev && prev.block === row.block)
}
</script>

<style scoped>
.rd { font: 14px/1.8 var(--f-serif); color: var(--ink-2); }
.rd-line { margin: 0; padding: 2px 8px; white-space: pre-wrap; overflow-wrap: anywhere; border-left: 2px solid transparent; }
.rd-same { color: var(--ink-3); }
.rd-gap { margin: 2px 0; padding: 0 8px; font: 12px/1.6 var(--f-ui); color: var(--ink-3); }
.rd-del { border-left-color: var(--zhu); background: var(--zhu-soft); }
.rd-ins { border-left-color: var(--qing); background: var(--qing-soft); color: var(--ink); }
/* 整段增删只靠颜色和删除线；段内改动再把改到的字标出来。 */
.rd-del del { color: var(--zhu); text-decoration: line-through; }
.rd-ins ins { color: var(--qing); text-decoration: none; }
.rd-part.rd-del del { background: var(--zhu-mid); }
.rd-part.rd-ins ins { text-decoration: underline; text-decoration-color: var(--qing); text-underline-offset: 3px; }
.rd-off.rd-ins { opacity: .45; }
.rd-off.rd-del { background: transparent; border-left-color: var(--line); }
.rd-off.rd-del del { text-decoration: none; background: transparent; color: var(--ink-2); }
.rd-pick { margin: 10px 0 4px; font-size: 12px; }
</style>
