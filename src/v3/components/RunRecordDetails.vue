<template>
  <details class="run-details m-card" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary>{{ record.kind }}记录 · 已完成 {{ completed }} / {{ record.steps.length }} 步
      <span v-if="record.tokens != null"> · {{ record.tokens.toLocaleString() }} Token</span>
    </summary>
    <template v-if="open">
      <p v-if="usage" class="m-muted">{{ usage }}</p>
      <p v-if="record.advice">{{ record.advice }}</p>
      <ol>
        <li v-for="step in record.steps.slice(start, start + size)" :key="step.id">
          <span>{{ step.label }}</span>
          <span :class="['m-tag', labels[step.status][1]]">{{ labels[step.status][0] }}</span>
          <span v-if="step.tokens != null" class="m-num">{{ step.tokens.toLocaleString() }} Token</span>
        </li>
      </ol>
      <div v-if="record.steps.length > size" class="pager">
        <button type="button" class="m-btn sm" :disabled="!start" @click="start -= size">上一页</button>
        <button type="button" class="m-btn sm" :disabled="start + size >= record.steps.length" @click="start += size">下一页</button>
      </div>
    </template>
  </details>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RunRecord } from '@/services/runRecord'
const props = defineProps<{ record: RunRecord }>()
const labels = { done: ['完成', 'qing'], ready: ['待处理', 'line'], running: ['执行中', 'dai'],
  failed: ['需核对', 'zhu'], skipped: ['已跳过', 'jin'] }
const open = ref(false), start = ref(0), size = 12
watch([() => props.record.id, open], () => {
  const { steps, checkpoint } = props.record
  const saved = steps.findIndex(s => s.id === checkpoint)
  const next = saved >= 0 ? saved : steps.findIndex(s => ['ready', 'failed', 'running'].includes(s.status))
  start.value = Math.max(0, Math.floor((next < 0 ? props.record.steps.length - 1 : next) / size) * size)
})
const completed = computed(() => props.record.steps.filter(s => s.status === 'done').length)
const usage = computed(() => {
  const { calls, callLimit, tokens, tokenLimit } = props.record
  return [calls != null && callLimit != null && '已调用 ' + calls + ' / ' + callLimit + ' 次',
    tokens != null && tokenLimit != null && '已用 ' + tokens.toLocaleString() + ' / ' + tokenLimit.toLocaleString() + ' Token'].filter(Boolean).join(' · ')
})
</script>

<style scoped>
.run-details { padding: var(--space-sm) var(--space-md); color: var(--ink-2); font-size: 13px; min-width: 0; overflow-wrap: anywhere; }
summary { cursor: pointer; line-height: 24px; }
ol { padding: 0; }
.pager { display: flex; gap: var(--space-sm); }
li { display: flex; gap: var(--space-sm); align-items: center; flex-wrap: wrap; line-height: 2; }
li span:first-child { flex: 1; }
</style>
