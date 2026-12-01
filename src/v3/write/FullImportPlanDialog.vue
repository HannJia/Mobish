<template>
  <V3Modal :show="show" title="完整导入" size="wide" description="让 AI 读一遍导入的章节，反推人物、设定、大纲和伏笔。结果都先是待确认项，你确认后才写入。"
    @update:show="emit('update:show', $event)">
    <div class="fi-plan">
      <fieldset class="fi-items">
        <legend class="m-h">要反推哪些</legend>
        <label v-for="item in ITEMS" :key="item.key" class="fi-item" :class="{ on: items.includes(item.key) }">
          <input v-model="items" type="checkbox" :value="item.key" @change="refresh">
          <span><b>{{ item.label }}</b><small>{{ item.hint }}</small></span>
        </label>
      </fieldset>

      <div class="fi-row">
        <fieldset class="fi-scope" :disabled="!readsOriginal">
          <legend class="m-h">读取原文的范围</legend>
          <label class="m-check"><input v-model="scope" type="radio" value="all" @change="refresh">全部 {{ chapterCount }} 章</label>
          <label class="m-check"><input v-model="scope" type="radio" value="recent" @change="refresh">只读最近
            <input v-model.number="recentCount" class="m-in fi-num" type="number" min="1" :max="chapterCount" aria-label="最近章数" :disabled="scope !== 'recent'" @change="refresh">章</label>
        </fieldset>
        <label class="fi-field">同时处理
          <select v-model.number="concurrency" class="m-in" aria-label="同时处理的请求数" @change="refresh"><option :value="2">2 个请求</option><option :value="3">3 个请求</option></select>
        </label>
        <label class="fi-field">Token 上限
          <input v-model.number="budget" class="m-in fi-budget" type="number" min="0" step="10000" aria-label="Token 上限">
        </label>
      </div>

      <p v-if="error" class="fi-error" role="alert">{{ error }}</p>
      <section v-else-if="estimate" class="fi-estimate" aria-label="费用预估">
        <p class="fi-warn" role="note"><V3Icon name="info" size="s" />
          <span v-if="readsOriginal">会读取 <b class="m-num">{{ estimate.originalChapters }}</b> 章的原文，花费较多。</span>
          <span v-else>只读取章节摘要，不发送原文。</span>
        </p>
        <dl class="fi-stats">
          <div><dt>请求</dt><dd><b class="m-num">{{ estimate.requests.toLocaleString() }}</b> 次</dd></div>
          <div><dt>发送</dt><dd>最多约 <b class="m-num">{{ estimate.sendChars.toLocaleString() }}</b> 字</dd></div>
          <div><dt>Token</dt><dd>输入最多约 <b class="m-num">{{ estimate.inputTokens.toLocaleString() }}</b>，输出最多 <b class="m-num">{{ estimate.outputTokens.toLocaleString() }}</b></dd></div>
          <div><dt>耗时</dt><dd>约 <b class="m-num">{{ estimate.minutes[0] }}–{{ estimate.minutes[1] }}</b> 分钟</dd></div>
        </dl>
        <p v-if="items.includes('outline') && estimate.missingSummaries" class="m-muted m-tiny">有 {{ estimate.missingSummaries }} 章还没有摘要，写大纲时会跳过它们。可以先回到导入条把摘要补完。</p>
        <p class="m-muted m-tiny">{{ estimate.requestOverhead ? `已按这个模型最近的实际用量校正：服务商每次请求额外计入约 ${estimate.requestOverhead.toLocaleString()} Token，已算进上面的输入。` : '部分中转站每次请求会额外计入一段 Token。跑过一次后，软件会按实际用量自动校正预估。' }}</p>
        <p class="m-muted m-tiny">合并人物和伏笔时按最长输出估算，实际通常更少。价格未知：软件里没有该模型的单价，请按服务商价格自行估算。用到上限会自动停下，已完成的部分保留；关掉软件后重开点「继续」接着处理。</p>
      </section>
    </div>
    <template #footer>
      <button type="button" class="m-btn" @click="emit('update:show', false)">取消</button>
      <button type="button" class="m-btn zhu" :disabled="!plan || budget <= 0 || starting" :aria-busy="starting" @click="start">{{ starting ? '正在准备…' : '开始完整导入' }}</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Icon from '@/v3/components/V3Icon.vue'
import { useManuscriptImportStore } from '@/stores/manuscriptImport'
import type { FullImportItem, FullImportOptions } from '@/services/manuscriptFullImport'
import { errorText } from '@/services/userFacingError'

const props = defineProps<{ show: boolean; summaryJobId: string; chapterCount: number }>()
const emit = defineEmits<{ 'update:show': [value: boolean]; started: [] }>()
const store = useManuscriptImportStore()

const ITEMS: Array<{ key: FullImportItem; label: string; hint: string }> = [
  { key: 'characters', label: '人物', hint: '主要人物的身份、性格、外貌和状态，进审校中心逐条确认' },
  { key: 'settings', label: '世界设定', hint: '世界观、力量体系、核心冲突，已填的内容不会被直接覆盖' },
  { key: 'outline', label: '前文大纲', hint: '用章节摘要写分卷概要和全书总纲，不读原文' },
  { key: 'foreshadowing', label: '未回收伏笔', hint: '找出截至最后一章还没回收的线索，进审校中心确认' },
]

const items = ref<FullImportItem[]>(['characters', 'settings', 'outline', 'foreshadowing'])
const scope = ref<'all' | 'recent'>('all')
const recentCount = ref(Math.min(30, props.chapterCount))
const concurrency = ref<2 | 3>(2)
const budget = ref(0)
const plan = ref<ReturnType<typeof store.estimateFull>>()
const error = ref('')
const starting = ref(false)

const readsOriginal = computed(() => items.value.some(item => item !== 'outline'))
const estimate = computed(() => plan.value)

function options(): FullImportOptions {
  return { items: [...items.value], concurrency: concurrency.value, budgetTokens: budget.value,
    ...(scope.value === 'recent' && readsOriginal.value ? { recentCount: Math.max(1, Math.min(props.chapterCount, recentCount.value || 1)) } : {}) }
}

function refresh() {
  if (!items.value.length) { plan.value = undefined; error.value = '至少勾选一项。'; return }
  try {
    plan.value = store.estimateFull(props.summaryJobId, options())
    error.value = ''
    const total = plan.value.inputTokens + plan.value.outputTokens
    // 默认上限：预估总量的 1.2 倍，向上取整到万。
    budget.value = Math.ceil(total * 1.2 / 10000) * 10000
  } catch (cause) { plan.value = undefined; error.value = errorText(cause, '无法预估') }
}

watch(() => props.show, open => { if (open) refresh() }, { immediate: true })

async function start() {
  starting.value = true
  try {
    const job = await store.createFull(props.summaryJobId, options(), plan.value!.units)
    emit('update:show', false)
    emit('started')
    void store.startFull(job.id)
  } catch (cause) { error.value = errorText(cause, '无法开始完整导入') }
  finally { starting.value = false }
}
</script>

<style scoped>
.fi-plan { display: grid; gap: 16px; font-size: 13px; color: var(--ink-2); }
.fi-items { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 0; padding: 0; border: 0; }
.fi-items legend, .fi-scope legend { grid-column: 1 / -1; margin-bottom: 6px; padding: 0; }
.fi-item { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-s); background: var(--paper); cursor: pointer; transition: border-color var(--motion-fast), background var(--motion-fast); }
.fi-item:hover { background: var(--hover); }
.fi-item.on { border-color: var(--zhu); background: var(--zhu-soft); }
.fi-item input { margin-top: 3px; accent-color: var(--zhu); }
.fi-item b { display: block; color: var(--ink); font-size: 13px; }
.fi-item small { display: block; margin-top: 2px; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.fi-row { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: flex-end; }
.fi-scope { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 0; padding: 0; border: 0; }
.fi-scope:disabled { opacity: .55; }
.fi-field { display: grid; gap: 4px; color: var(--ink-3); font-size: 12px; }
.fi-num { width: 64px; margin: 0 4px; }
.fi-budget { width: 130px; }
.fi-estimate { display: grid; gap: 8px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--panel); }
.fi-estimate p { margin: 0; }
.fi-warn { display: flex; gap: 6px; align-items: center; color: var(--jin); font-size: 13px; }
.fi-warn b { color: var(--ink); }
.fi-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px 16px; margin: 0; }
.fi-stats dt { color: var(--ink-3); font-size: 12px; }
.fi-stats dd { margin: 2px 0 0; color: var(--ink-2); font-size: 13px; }
.fi-stats dd b { color: var(--ink); font-weight: 600; }
.fi-error { margin: 0; color: var(--zhu); font-size: 13px; }
@media (max-width: 760px) { .fi-items { grid-template-columns: minmax(0, 1fr); } }
</style>
