<template>
  <section class="style-panel" aria-label="文风体检">
    <div class="panel-title"><strong>文风体检</strong><span class="m-muted m-tiny">本地检查不花钱；AI 逐段检查需要点击才发送</span></div>
    <p class="context-note">只列出可能影响阅读的写法，供你判断。点一条可定位原句，或用「改写此处」生成候选，采纳后才会改正文。</p>
    <p v-if="learning.shouldRemindExtract()" class="style-remind" role="status">自上次提炼已累计 {{ learning.state.effectiveChars.toLocaleString() }} 有效字，可以提炼一次文风档案。<router-link class="m-link" :to="{ path: '/settings', query: { section: 'skills' } }">去提炼 →</router-link></p>
    <p v-if="learning.lastError" class="style-error" role="alert">{{ learning.lastError }}</p>

    <div class="style-actions">
      <button type="button" class="m-btn sm" :disabled="!content.trim()" @click="runLocal">本地体检</button>
      <button type="button" class="m-btn sm" :disabled="!content.trim() || aiBusy || !model" :title="model ? '' : '请先在设置页配置审查或写作模型'" @click="prepareAi">AI 逐段体检…</button>
    </div>

    <details v-if="binding" class="style-words style-binding-compare">
      <summary>对照绑定文风「{{ binding.name }}」</summary>
      <StyleBindingComparison :binding="binding" :content="content" />
    </details>

    <p v-if="stale" class="style-stale" role="status">正文已改，结果可能对不上原句。<button type="button" class="m-link" @click="runLocal">重新体检</button></p>

    <div v-if="aiPlan" class="style-ai-plan" role="group" aria-label="AI 逐段体检确认">
      <p>将检查 <b>{{ aiPlan.paragraphs.length }}</b> 段（{{ aiPlan.scope }}），分 {{ aiPlan.estimate.batches }} 批发送，预计输入约 {{ aiPlan.estimate.inputTokens.toLocaleString() }} Token、输出最多 {{ aiPlan.estimate.outputTokens.toLocaleString() }} Token。模型：{{ model?.name }}；价格未知（软件里没有该模型的单价）。</p>
      <div class="style-actions">
        <button type="button" class="m-btn sm pri" @click="runAi">开始 AI 体检</button>
        <button type="button" class="m-btn sm" @click="aiPlan = undefined">取消</button>
      </div>
    </div>
    <p v-if="aiBusy" class="m-muted m-tiny" role="status">AI 体检中… 第 {{ aiProgress[0] }} / {{ aiProgress[1] }} 批 <button type="button" class="m-link" @click="aiAbort?.abort()">停止</button></p>
    <p v-if="aiError" class="style-error" role="alert">{{ aiError }}</p>

    <template v-if="report">
      <div class="style-counts" aria-label="命中统计">
        <span v-for="(count, category) in report.counts" :key="category" class="m-tag">{{ category }} {{ count }}</span>
        <span v-if="!visibleHits.length && !dialogueHits.length" class="m-muted m-tiny">没有发现需要留意的写法。</span>
      </div>
      <section v-if="!stale" class="style-metrics" aria-label="节奏与表达统计">
        <h4>节奏与表达统计</h4>
        <div class="style-metric-grid">
          <span>平均句长 <b>{{ report.metrics.avgSentenceLength }}</b> 字 <small>波动 {{ report.metrics.sentenceLengthStdDev }}</small></span>
          <span>平均段长 <b>{{ report.metrics.avgParagraphLength }}</b> 字</span>
          <span>对白占比 <b>{{ report.metrics.dialogueRatio.toFixed(1) }}%</b></span>
          <span>抽象词密度 <b>{{ report.metrics.abstractPerThousand }}</b> /千字</span>
          <span>连接词密度 <b>{{ report.metrics.connectorPerThousand }}</b> /千字</span>
        </div>
        <ul v-if="report.metrics.observations.length" class="style-observations">
          <li v-for="observation in report.metrics.observations" :key="observation">{{ observation }}</li>
        </ul>
        <p v-if="previousMetrics" class="style-metric-change">与上次体检：{{ metricChanges }}</p>
      </section>
      <ul class="style-list">
        <li v-for="hit in visibleHits" :key="hitKey(hit)" :class="{ on: selectedKey === hitKey(hit) }">
          <button type="button" class="style-quote" @click="select(hit)">「{{ hit.quote }}」<small>{{ hit.category }}</small></button>
          <p>{{ hit.reason }}</p>
          <p class="m-muted m-tiny">{{ hit.suggestion }}</p>
          <div class="style-item-actions">
            <button type="button" class="m-btn xs" :disabled="rewriteDisabled" @click="emit('rewrite', { start: hit.start, end: hit.end }, hit.suggestion)">改写此处</button>
            <button type="button" class="m-btn xs ghost" @click="ignoreOnce(hit)">忽略本处</button>
            <button v-if="hit.ruleId !== 'personal-replacement'" type="button" class="m-btn xs ghost" @click="ignoreTerm(hit.quote)">本书忽略「{{ hit.quote }}」</button>
          </div>
        </li>
      </ul>
      <details v-if="dialogueHits.length" class="style-dialogue">
        <summary>对白里的命中 {{ dialogueHits.length }} 处（人物口头禅、对白特色可能是有意的，默认折叠）</summary>
        <ul class="style-list">
          <li v-for="hit in dialogueHits" :key="hitKey(hit)">
            <button type="button" class="style-quote" @click="select(hit)">「{{ hit.quote }}」<small>{{ hit.category }}</small></button>
            <p>{{ hit.reason }}</p>
            <div class="style-item-actions">
              <button type="button" class="m-btn xs ghost" @click="ignoreOnce(hit)">忽略本处</button>
              <button type="button" class="m-btn xs ghost" @click="ignoreTerm(hit.quote)">本书忽略「{{ hit.quote }}」</button>
            </div>
          </li>
        </ul>
      </details>
      <details v-if="report.frequentWords.length" class="style-words">
        <summary>本章高频词</summary>
        <p><span v-for="word in report.frequentWords" :key="word.word" class="style-word">{{ word.word }} <small>{{ word.count }} 次 · 每千字 {{ word.perThousand }}</small></span></p>
      </details>
    </template>

    <template v-if="aiResult">
      <h4 class="style-ai-head">AI 逐段体检 · {{ aiResult.findings.length }} 条<span v-if="aiResult.failedBatches.length" class="style-error">，{{ aiResult.failedBatches.length }} 批没有返回可用结果</span></h4>
      <ul class="style-list">
        <li v-for="(finding, index) in aiFindings" :key="'ai' + index" :class="{ on: selectedKey === 'ai' + finding.start + ':' + finding.end }">
          <button type="button" class="style-quote" @click="selectAi(finding)">「{{ finding.quote }}」<small>{{ finding.category }} · 第 {{ finding.paragraphIndex + 1 }} 段</small></button>
          <p>{{ finding.reason }}</p>
          <p class="m-muted m-tiny">{{ finding.suggestion }}</p>
          <div class="style-item-actions">
            <button type="button" class="m-btn xs" :disabled="rewriteDisabled" @click="emit('rewrite', { start: finding.start, end: finding.end }, finding.suggestion)">改写此处</button>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ModelConfig } from '@/stores/config'
import { checkChapterStyle, splitStyleParagraphs, type StyleHit, type StyleReport, type StyleProseMetrics } from '@/services/styleCheck'
import { estimateStyleAiCheck, runStyleAiCheck, type StyleAiEstimate, type StyleAiFinding } from '@/services/styleAiCheck'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { errorText } from '@/services/userFacingError'
import type { EditorMark } from '@/v3/editor/PlainTextEditor.vue'
import { styleMarks } from './marks'
import { useStyleLearningStore } from '@/stores/styleLearning'
import type { StyleBinding } from '@/types/styleProfile'
import StyleBindingComparison from './StyleBindingComparison.vue'

const learning = useStyleLearningStore()

const props = defineProps<{
  novelId: string
  chapterId: string
  /** 停笔后的正文快照，与标注偏移一致 */
  content: string
  model: ModelConfig | null
  styleRules: string
  replacements: readonly { from: string; to: string }[]
  selection: { start: number; end: number }
  rewriteDisabled: boolean
  /** 本书绑定的文风档案；有绑定时可以本地对照 */
  binding?: StyleBinding
}>()
const emit = defineEmits<{
  locate: [range: { start: number; end: number }]
  rewrite: [range: { start: number; end: number }, instruction: string]
  marks: [marks: EditorMark[]]
}>()

const IGNORE_KEY = 'mojian-style-ignored-terms-v1'
function readIgnored(): Record<string, string[]> {
  try { return JSON.parse(localStorage.getItem(IGNORE_KEY) || '{}') as Record<string, string[]> } catch { return {} }
}
const ignoredTerms = ref<string[]>(readIgnored()[props.novelId] || [])
const ignoredOnce = ref(new Set<string>())
const report = ref<StyleReport>()
const previousMetrics = ref<StyleProseMetrics>()
const selectedKey = ref('')
const aiPlan = ref<{ paragraphs: number[]; scope: string; estimate: StyleAiEstimate }>()
const aiBusy = ref(false)
const aiProgress = ref<[number, number]>([0, 0])
const aiError = ref('')
const aiResult = ref<{ sourceVersionId: string; findings: StyleAiFinding[]; failedBatches: number[] }>()
let aiAbort: AbortController | undefined

const version = computed(() => buildAnalysisSourceVersionId(props.content))
const stale = computed(() => !!(report.value && report.value.sourceVersionId !== version.value)
  || !!(aiResult.value && aiResult.value.sourceVersionId !== version.value))
const hitKey = (hit: StyleHit) => `${hit.ruleId}:${hit.start}:${hit.end}`
const liveHits = computed(() => stale.value ? [] : (report.value?.hits || []).filter(hit => !ignoredOnce.value.has(hitKey(hit))))
const visibleHits = computed(() => liveHits.value.filter(hit => !hit.inDialogue))
const dialogueHits = computed(() => liveHits.value.filter(hit => hit.inDialogue))
const aiFindings = computed(() => stale.value ? [] : aiResult.value?.findings || [])

function runLocal() {
  if (report.value && report.value.sourceVersionId !== version.value) previousMetrics.value = report.value.metrics
  report.value = checkChapterStyle(props.chapterId, props.content, { ignoredTerms: ignoredTerms.value, replacements: props.replacements })
  ignoredOnce.value = new Set()
  selectedKey.value = ''
}
const metricChanges = computed(() => {
  const before = previousMetrics.value
  const after = report.value?.metrics
  if (!before || !after) return ''
  const format = (value: number) => value.toFixed(1)
  const changes = [
    before.abstractPerThousand !== after.abstractPerThousand ? `抽象词 ${format(before.abstractPerThousand)} → ${format(after.abstractPerThousand)}/千字` : '',
    before.connectorPerThousand !== after.connectorPerThousand ? `连接词 ${format(before.connectorPerThousand)} → ${format(after.connectorPerThousand)}/千字` : '',
    before.avgSentenceLength !== after.avgSentenceLength ? `平均句长 ${format(before.avgSentenceLength)} → ${format(after.avgSentenceLength)} 字` : '',
    before.dialogueRatio !== after.dialogueRatio ? `对白占比 ${format(before.dialogueRatio)}% → ${format(after.dialogueRatio)}%（${after.dialogueRatio > before.dialogueRatio ? '+' : ''}${format(after.dialogueRatio - before.dialogueRatio)} 个百分点）` : '',
  ].filter(Boolean)
  return changes.length ? changes.join('；') : '主要统计没有变化。'
})
function select(hit: StyleHit) { selectedKey.value = hitKey(hit); emit('locate', { start: hit.start, end: hit.end }) }
function selectAi(finding: StyleAiFinding) { selectedKey.value = 'ai' + finding.start + ':' + finding.end; emit('locate', { start: finding.start, end: finding.end }) }
function ignoreOnce(hit: StyleHit) { ignoredOnce.value = new Set([...ignoredOnce.value, hitKey(hit)]) }
function ignoreTerm(term: string) {
  ignoredTerms.value = [...new Set([...ignoredTerms.value, term])]
  const all = readIgnored()
  all[props.novelId] = ignoredTerms.value
  localStorage.setItem(IGNORE_KEY, JSON.stringify(all))
  runLocal()
}

function prepareAi() {
  const paragraphs = splitStyleParagraphs(props.content)
  const { start, end } = props.selection
  const chosen = end > start
    ? paragraphs.filter(item => item.text.trim() && item.end > start && item.start < end).map(item => item.index)
    : paragraphs.filter(item => item.text.trim()).map(item => item.index)
  aiPlan.value = { paragraphs: chosen, scope: end > start ? '选中的段落' : '全章', estimate: estimateStyleAiCheck(props.content, chosen, props.styleRules) }
  aiError.value = ''
}
async function runAi() {
  const plan = aiPlan.value!
  aiPlan.value = undefined
  aiBusy.value = true; aiError.value = ''; aiProgress.value = [0, plan.estimate.batches]
  aiAbort = new AbortController()
  try {
    aiResult.value = await runStyleAiCheck({ model: props.model!, chapterId: props.chapterId, content: props.content, paragraphIndexes: plan.paragraphs,
      styleRules: props.styleRules, signal: aiAbort.signal, onBatch: (done, total) => { aiProgress.value = [done, total] } })
  } catch (cause) {
    aiError.value = errorText(cause, 'AI 体检失败')
  } finally { aiBusy.value = false; aiAbort = undefined }
}

watch([visibleHits, dialogueHits, aiFindings], () => {
  emit('marks', styleMarks([
    ...[...visibleHits.value, ...dialogueHits.value].map(hit => ({ id: hitKey(hit), start: hit.start, end: hit.end, severity: hit.severity, ruleId: hit.ruleId })),
    ...aiFindings.value.map((finding, index) => ({ id: 'ai' + index, start: finding.start, end: finding.end, severity: finding.severity, ruleId: 'ai' })),
  ]))
}, { immediate: true })
watch(() => props.chapterId, () => { report.value = undefined; previousMetrics.value = undefined; aiResult.value = undefined; aiPlan.value = undefined; ignoredTerms.value = readIgnored()[props.novelId] || [] })
</script>

<style scoped>
.style-panel { display: grid; gap: 10px; }
/* 写作台的 .panel-title / .context-note 是父组件作用域样式，子组件里单独声明一份。 */
.style-panel .panel-title { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 4px 10px; margin: 0; }
.style-panel .context-note { margin: 0; font-size: 13px; color: var(--ink-3); line-height: 1.7; }
.style-actions, .style-item-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.style-remind { margin: 0; padding: 6px 10px; border-radius: 6px; background: var(--panel); color: var(--ink-2); font-size: 12px; }
.style-stale { margin: 0; padding: 6px 10px; border-radius: 6px; background: var(--jin-soft); color: var(--ink-2); font-size: 12px; }
.style-error { color: var(--zhu); font-size: 12px; }
.style-ai-plan { display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--panel); font-size: 12px; line-height: 1.7; color: var(--ink-2); }
.style-ai-plan p { margin: 0; }
.style-counts { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.style-metrics { display: grid; gap: 6px; padding: 9px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: var(--ink-2); font-size: 12px; }
.style-metrics h4 { margin: 0; color: var(--ink); font-size: 13px; }
.style-metric-grid { display: flex; flex-wrap: wrap; gap: 5px 12px; line-height: 1.6; }
.style-metric-grid b { color: var(--ink); font-family: var(--f-num); }
.style-metric-grid small { color: var(--ink-3); }
.style-observations { display: grid; gap: 3px; margin: 0; padding-left: 18px; line-height: 1.6; }
.style-metric-change { margin: 0; color: var(--ink-3); }
.style-list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.style-list li { display: grid; gap: 4px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); font-size: 12.5px; line-height: 1.6; }
.style-list li.on { border-color: var(--jin); }
.style-list p { margin: 0; color: var(--ink-2); }
.style-quote { display: flex; gap: 8px; align-items: baseline; justify-content: space-between; width: 100%; text-align: left; color: var(--ink); font: 600 13px var(--f-serif); }
.style-quote small { color: var(--ink-3); font: 11px var(--f-ui); white-space: nowrap; }
.style-dialogue summary, .style-words summary { cursor: pointer; font-size: 12px; color: var(--ink-2); }
.style-dialogue .style-list { margin-top: 8px; }
.style-word { display: inline-block; margin: 0 10px 4px 0; font-size: 12px; }
.style-word small { color: var(--ink-3); }
.style-ai-head { margin: 6px 0 0; font-size: 13px; }
</style>
