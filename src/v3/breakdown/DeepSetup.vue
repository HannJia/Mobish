<template>
  <section class="m-card setup">
    <h3>一 · 分章体检</h3>
    <p class="m-muted">{{ check.volumes || '未分' }} 卷 · {{ check.rows.length }} 章 · 共 {{ check.total.toLocaleString() }} 字 · 平均每章 {{ check.average }} 字</p>
    <details>
      <summary>{{ issues.length ? issues.length + ' 处目录需要留意' : '目录未发现异常' }} · 核对分章与卷归属</summary>
      <div class="directory">
        <button v-for="row in check.rows" :key="row.section.key" type="button" class="m-btn ghost sm"
          :aria-pressed="index === row.index" @click="index = row.index">
          {{ row.section.title }} · {{ row.length }} 字 <span v-if="row.issues.length" class="m-tag jin">{{ row.issues.join('、') }}</span>
        </button>
      </div>
      <template v-if="current">
        <div class="m-form-grid">
          <V3Field label="章名"><V3Input v-model:value="title" :maxlength="100" /></V3Field>
          <V3Field label="卷名"><V3Input v-model:value="volume" :maxlength="100" /></V3Field>
        </div>
        <div class="directory">
          <p v-if="!current.blocks.length" class="m-muted">本章没有正文，分析时保留空位。</p>
          <p v-for="(block, i) in current.blocks" :key="block.start" class="m-serif">
            <button v-if="i" type="button" class="m-link" @click="adjust({ split: i })">从这里分章</button>
            {{ draft.text.slice(block.start, block.end) }}
          </p>
        </div>
        <div class="actions">
          <button type="button" class="m-btn sm" @click="adjust({})">更新章名与卷名</button>
          <button v-if="index + 1 < check.rows.length" type="button" class="m-btn sm" @click="adjust({ merge: true })">与下一章合并</button>
          <button v-if="draft !== source" type="button" class="m-btn ghost sm" @click="undo">撤销上次调整</button>
        </div>
        <small class="m-muted">这里只调整本次拆书的目录，原文件与作品保持不变。</small>
      </template>
    </details>
    <h3>二 · 样本速析</h3>
    <p class="m-muted">先看开篇和中段的冲突、兑现与文风。速析结束后会停在这里，你可以只保留样本。</p>
    <div class="directory">
      <label v-for="row in check.rows" :key="row.section.key">
        <input type="checkbox" v-model="sample" :value="row.section.key" :disabled="!row.length">
        {{ row.section.volume }} {{ row.section.title }} <small class="m-muted">{{ row.length }} 字</small>
      </label>
    </div>
    <p>已选 {{ sample.length }} 章 · 预计调用 {{ estimate.calls }} 次，预留约 {{ estimate.tokens.toLocaleString() }} Token</p>
    <div class="m-form-grid">
      <V3Field label="调用上限"><V3Number v-model:value="calls" :min="1" :precision="0" /></V3Field>
      <V3Field label="Token 上限"><V3Number v-model:value="tokens" :min="1" :precision="0" /></V3Field>
    </div>
    <p class="m-muted">上限比预计多留两成。模型回复格式不合格时，会在上限内自动重试一次。</p>
    <p v-if="!store.model" class="m-muted">请先在设置里配置大纲或默认对话模型。</p>
    <button type="button" class="m-btn zhu" :disabled="!!disabled" :title="disabled" :aria-busy="saving" @click="start">
      {{ saving ? '正在建立记录…' : '只分析所选样本' }}
    </button>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { withRetryMargin } from '@/services/runRecord'
import { adjustDirectory, defaultSample, inspectDirectory } from '@/services/deepBreakdown'
import type { BreakdownSource } from '@/services/bookBreakdownSource'
import { useBookBreakdownStore } from '@/stores/bookBreakdown'
import V3Field from '../components/form/V3Field.vue'
import V3Number from '../components/form/V3Number.vue'
import V3Input from '../components/form/V3Input.vue'
const props = defineProps<{ source: BreakdownSource }>()
const emit = defineEmits<{ error: [unknown] }>()
const router = useRouter(), store = useBookBreakdownStore()
const draft = shallowRef(props.source), edits: BreakdownSource[] = []
const index = ref(0), title = ref(''), volume = ref('')
const check = computed(() => inspectDirectory(draft.value))
const current = computed(() => draft.value.sections[index.value])
const issues = computed(() => check.value.rows.filter(row => row.issues.length))
const sample = ref(defaultSample(props.source)), saving = ref(false)
const calls = ref(1), tokens = ref(1)
const estimate = computed(() => store.estimateStructure(draft.value, sample.value))
const disabled = computed(() => saving.value || store.runningId || store.busy ? '已有任务进行中'
  : !store.model ? '请先配置模型' : !estimate.value.calls ? '请先选择包含正文的样本' : '')
watch(estimate, next => { calls.value = withRetryMargin(next.calls) || 1; tokens.value = withRetryMargin(next.tokens) || 1 }, { immediate: true })
watch(current, row => { title.value = row?.title || ''; volume.value = row?.volume || '' }, { immediate: true })
function adjust(change: { split?: number; merge?: boolean }) {
  try {
    const next = adjustDirectory(draft.value, index.value, { ...change, title: title.value, volume: volume.value })
    edits.push(draft.value)
    draft.value = next
    sample.value = sample.value.filter(key => next.sections.some(s => s.key === key && s.blocks.length))
  } catch (error) { emit('error', error) }
}
function undo() {
  draft.value = edits.pop() || props.source
  index.value = Math.min(draft.value.sections.length - 1, index.value)
  sample.value = defaultSample(draft.value)
}
async function start() {
  if (disabled.value) return
  saving.value = true
  try {
    const job = await store.create(draft.value, 'selected', sample.value, null, '网文结构精拆', calls.value, tokens.value, true)
    await router.push('/breakdown/' + job.id)
    await store.resume(job, job.calls, job.tokens)
  } catch (error) { emit('error', error) }
  finally { saving.value = false }
}
</script>

<style scoped>
.setup { display: grid; gap: var(--space-md); padding: var(--space-md); font-size: 13px; line-height: 1.7; }
h3, p { margin: 0; }
summary, label { cursor: pointer; }
.directory { display: grid; gap: var(--space-xs); max-height: 220px; overflow: auto; padding: var(--space-sm); background: var(--panel); border-radius: var(--r-s); }
.directory button { justify-content: flex-start; white-space: normal; height: auto; min-height: 28px; }
.directory button[aria-pressed=true] { color: var(--zhu); background: var(--zhu-soft); }
.directory label { min-height: 24px; }
.actions { display: flex; gap: var(--space-sm); flex-wrap: wrap; margin-block: var(--space-sm); }
.setup > button { justify-self: end; }
details[open] { display: grid; gap: var(--space-sm); }
</style>
