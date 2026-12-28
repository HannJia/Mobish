<template>
  <div class="fbb" :class="{ running, warn: batch?.error }" role="status">
    <p class="fbb-text">{{ text }}<span v-if="running" class="fbb-time" aria-live="off"> 已过 <span class="m-num">{{ elapsed }}</span>。</span></p>
    <div v-if="running" class="m-prog" role="progressbar" aria-label="改法进度" :aria-valuenow="batch!.completed" aria-valuemin="0" :aria-valuemax="batch!.total">
      <i :style="{ width: batch!.total ? batch!.completed / batch!.total * 100 + '%' : '0' }" />
    </div>
    <div class="fbb-actions">
      <button v-if="!batch" type="button" class="m-btn sm pri" :disabled="disabled" @click="emit('start')"><V3Icon name="spark" size="s" />一起修改</button>
      <button v-if="batch && !inDialog" type="button" class="m-btn sm" :class="{ pri: !running }" @click="emit('open')">{{ running ? '看清单' : '打开清单' }}</button>
      <button v-if="running" type="button" class="m-btn sm" @click="emit('stop')">停止</button>
      <button v-else-if="left" type="button" class="m-btn sm" :disabled="disabled" @click="emit('resume')">接着写</button>
    </div>
  </div>
</template>

<script setup lang="ts">
// 「一起修改」的进度条：审校面板里是入口，清单弹窗顶部显示同一份进度。
import { computed } from 'vue'
import V3Icon from '@/v3/components/V3Icon.vue'
import type { FindingBatch } from './findingBatch'
import { useElapsed } from './useElapsed'

const props = defineProps<{ batch?: FindingBatch; /** 还能接着写的处数。 */ left: number; fixable: number; disabled: boolean; inDialog?: boolean }>()
const emit = defineEmits<{ start: []; open: []; stop: []; resume: [] }>()

const running = computed(() => props.batch?.status === 'running')
const elapsed = useElapsed(() => running.value ? props.batch!.startedAt : undefined)
/** 会思考的模型常要几分钟才写第一个字，说清楚现在在等什么。 */
const PHASES = { waiting: '已经发给模型，等它回复。', thinking: '模型在思考，还没动笔，常要几分钟。', writing: '' } as const
const text = computed(() => {
  const batch = props.batch
  if (!batch) return `批注指到的原文有 ${props.fixable} 处，AI 可以一次写好改法，你逐处看过再采纳。`
  if (running.value) return `${PHASES[batch.phase]}${batch.completed} / ${batch.total} 处有结果了，写好一处显示一处；停止会留下已经写好的。`
  const ready = batch.items.length ? `清单里有 ${batch.items.length} 处改法` : '清单里没有写好的改法'
  const rest = props.left ? `，还有 ${props.left} 处要写` : ''
  return ready + rest + (batch.error ? `。停在这里：${batch.error}` : '。')
})
</script>

<style scoped>
.fbb { display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--panel-2); }
.fbb.warn { border-color: var(--zhu-mid); }
.fbb-text { margin: 0; font-size: 13px; line-height: 1.65; color: var(--ink-2); overflow-wrap: anywhere; }
/* 文字长短随进度变，写的过程中放到最下面，「停止」不会跟着跳。 */
.fbb.running .fbb-text { order: 1; }
.fbb-time { color: var(--ink-3); }
.fbb-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.fbb-actions:empty { display: none; }
</style>
