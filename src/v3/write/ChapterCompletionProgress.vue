<template>
  <section class="ccp" aria-label="完成进度">
    <p class="ccp-total">已用 <span class="m-num">{{ total }}</span>。{{ run.step === 'save' ? '正在保存，马上就好。' : '可以关掉窗口去写别的章，做完会存好并告诉你。' }}</p>
    <ol>
      <li v-for="(step, index) in run.steps" :key="step" :class="state(index)" :aria-current="index === current ? 'step' : undefined">
        <span class="ccp-mark"><V3Icon v-if="index < current" name="check" size="s" /></span>
        <b>{{ COMPLETION_STEPS[step].label }}</b>
        <small v-if="index < current">做完了</small>
        <small v-else-if="index === current" class="ccp-now">进行中 · <span class="m-num">{{ elapsed }}</span></small>
        <small v-else>未开始</small>
        <p v-if="index === current && (detail || COMPLETION_STEPS[step].note)">{{ detail || COMPLETION_STEPS[step].note }}</p>
      </li>
    </ol>
  </section>
</template>

<script lang="ts">
import type { ChapterCompletionStep } from './chapterCompletionRuns'

/** 每一步在界面上的叫法；会等得久的写明原因。 */
export const COMPLETION_STEPS: Record<ChapterCompletionStep, { label: string; note: string }> = {
  summary: { label: '写本章总结', note: '' },
  ending: { label: '检查结尾', note: '' },
  review: { label: '全章审校', note: '把整章读一遍，长章节要一两分钟。' },
  changes: { label: '提取故事变化', note: '这一步最慢：找出本章带来的人物、伏笔、时间变化，长章节要一两分钟。' },
  save: { label: '保存', note: '' },
}
</script>

<script setup lang="ts">
// 核对窗口里「完成本章」的进度：做到哪一步、这一步和一共用了多久。
import { computed } from 'vue'
import V3Icon from '@/v3/components/V3Icon.vue'
import type { ChapterCompletionRun } from './chapterCompletionRuns'
import { useElapsed } from './useElapsed'

const props = defineProps<{ run: ChapterCompletionRun; /** 这一步更细的进度，例如审到第几段。 */ detail?: string }>()
const current = computed(() => props.run.steps.indexOf(props.run.step))
const total = useElapsed(() => props.run.startedAt)
const elapsed = useElapsed(() => props.run.stepStartedAt)
function state(index: number) { return index < current.value ? 'done' : index === current.value ? 'now' : 'next' }
</script>

<style scoped>
.ccp { padding: 4px 0 8px; }
.ccp-total { margin: 0 0 10px; color: var(--ink-2); font-size: 13px; line-height: 1.65; }
.ccp ol { margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--panel); }
.ccp li { display: grid; grid-template-columns: 20px 1fr auto; align-items: center; gap: 2px 8px; padding: 10px 12px; color: var(--ink-3); font-size: 13px; }
.ccp li + li { border-top: 1px dashed var(--line); }
.ccp li b { font-weight: 500; }
.ccp li.done, .ccp li.now { color: var(--ink); }
.ccp li.now b { font-weight: 650; }
.ccp li small { color: var(--ink-3); font-size: 12px; }
.ccp li small.ccp-now { color: var(--dai); }
.ccp li p { grid-column: 2 / -1; margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.ccp-mark { display: grid; place-items: center; width: 16px; height: 16px; border: 1px solid var(--line-2); border-radius: 50%; }
.done .ccp-mark { border-color: var(--qing); color: var(--qing); }
.now .ccp-mark { border-color: var(--dai); }
.now .ccp-mark::after { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--dai); animation: m-pulse 1.6s infinite; }
</style>
