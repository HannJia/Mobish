<template>
  <section v-if="job.deep" class="deep">
    <div class="m-card block">
      <div class="actions">
        <span class="m-tag" :class="running ? 'dai' : complete ? 'qing' : 'jin'">{{ stateLabel }}</span>
        <b>{{ full ? '全书分析' : '样本速析' }}</b>
        <span>已调用 {{ job.attempts }} / {{ job.calls }} 次 · {{ job.usage.charged.toLocaleString() }} / {{ job.tokens.toLocaleString() }} Token{{ job.usage.estimated ? '（含预留）' : '' }}</span>
        <button v-if="running" type="button" class="m-btn sm" @click="store.pause()">暂停</button>
      </div>
      <p v-if="job.error" class="error" role="alert">{{ job.error }}</p>
      <p v-if="changed" class="error">原文已变化，当前显示的是保存时的版本。</p>
      <template v-if="!running">
        <button v-if="changed" type="button" class="m-btn" @click="emit('refresh')">更新原文并保留有效结果</button>
        <label v-else-if="job.source.origin.kind === 'file'">更新原文 <input type="file" accept=".txt,.md,.markdown,.html,.htm,.docx,.epub,.pdf" :disabled="busy" @change="emit('upload', $event)"></label>
        <div class="m-form-grid">
          <V3Field label="累计调用上限"><V3Number v-model:value="calls" :min="1" :precision="0" /></V3Field>
          <V3Field label="累计 Token 上限"><V3Number v-model:value="tokens" :min="1" :precision="0" /></V3Field>
        </div>
        <p v-if="!changed && exhausted" class="m-muted">{{ full && complete ? '分析已经完成。想复核某一章时，再提高累计上限。' : '剩余额度不足。请提高累计上限后继续。' + (full ? '' : '下方可按全书估算填写。') }}</p>
        <p class="m-muted">更新原文会按新文件重新分章。自定义目录如需保留，请另建一条记录。</p>
        <button v-if="!complete" type="button" class="m-btn pri" :disabled="busy || exhausted" @click="run('resume')">从中断处继续</button>
      </template>
    </div>

    <section class="m-card block">
      <h3>样本速析</h3>
      <p>{{ sampleNames }}</p>
      <div class="metrics">
        <span>平均句长 <b>{{ prose.avgSentenceLength }}</b> 字</span>
        <span>平均段长 <b>{{ prose.avgParagraphLength }}</b> 字</span>
        <span>对白占比 <b>{{ prose.dialogueRatio }}%</b></span>
      </div>
      <p class="m-muted">展开下方章节，核对视角、节奏、悬念、目标、首次冲突与兑现。</p>
      <template v-if="!full && complete && !changed">
        <p>已停在样本。全书共 {{ source.sections.length }} 处目录，复用样本后预计再调用 {{ estimate.calls }} 次，预留约 {{ estimate.tokens.toLocaleString() }} Token。</p>
        <div class="actions">
          <button type="button" class="m-btn sm" :disabled="busy" @click="fill">按估算填写总上限</button>
          <button type="button" class="m-btn zhu" :disabled="busy || exhausted" @click="confirmFull">确认分析全书</button>
        </div>
      </template>
    </section>

    <section v-if="full" class="m-card block">
      <h3>三 · 全局结构档案</h3>
      <p v-if="!job.deep.summaries.length" class="m-muted">读完各章后，按卷汇总，再合成全书档案。</p>
      <details v-for="s in [...job.deep.summaries].reverse()" :key="s.id" @toggle="toggle($event, s.id)">
        <summary>{{ s.label }} · 目录 {{ s.from }}–{{ s.to }} <small class="m-muted">{{ s.cards.filter(c => c.pendingEvidence.length && !c.edited).length }} 项待核对</small></summary>
        <DeepFields v-if="expanded.has(s.id)" :cards="s.cards" :disabled="busy" @evidence="showQuote" @save="save" />
      </details>
    </section>
    <section class="m-card block">
      <div class="actions">
        <h3>{{ full ? '四 · 逐章功能定位' : '样本章节' }}</h3>
        <label><input type="checkbox" v-model="onlyIssues"> 只看疑点</label>
      </div>
      <p v-if="store.runningId" class="m-muted" role="status">{{ running ? '分析还在进行' : '另一份拆书正在分析' }}，暂停后才能校订。</p>
      <p v-if="!visible.length" class="m-muted">没有符合条件的章节。</p>
      <details v-for="row in visible.slice(0, limit)" :key="row.section.key" @toggle="toggle($event, row.section.key)">
        <summary>
          {{ row.section.volume }} {{ row.section.title }}
          <span class="m-tag" :class="row.issues.length ? 'jin' : 'line'">{{ !row.section.blocks.length ? '空章' : row.cards.find(c => c.title === '功能')?.observation || '还没分析' }}</span>
          <span v-if="row.issues.length" class="m-muted"> · {{ row.issues.length }} 项待核对</span>
        </summary>
        <p v-if="row.issues.length" class="error">{{ row.issues.join('、') }}</p>
        <DeepFields v-if="expanded.has(row.section.key)" :cards="row.cards" :disabled="busy" @evidence="showQuote" @save="save" />
        <button v-if="row.section.blocks.length && !running && (row.issues.length || row.cards.length)" type="button" class="m-btn sm"
          :disabled="busy || exhausted" :title="exhausted ? '请先提高累计上限' : '占用当前任务预算，保留已校订字段'" @click="retry(row.section.key)">复核本章并更新相关汇总</button>
      </details>
      <button v-if="visible.length > limit" class="m-btn sm" type="button" @click="limit += 30">再看 30 章</button>
    </section>
    <section class="m-card block">
      <h3>{{ full ? '五 · 质量校准' : '样本校准' }}</h3>
      <p>已核对目录、字段和引文位置。{{ problems.length }} 章有疑点，{{ empty }} 章为空。重跑会占用当前预算。</p>
      <p v-if="problems.length" class="m-muted">上方勾选「只看疑点」可逐章定位。你也可以直接改正判断。</p>
      <details v-if="job.archive.length">
        <summary>原文更新前保留的校订 · {{ job.archive.length }} 项</summary>
        <p v-for="item in job.archive" :key="item.card.id + item.version">{{ item.card.title }} · {{ item.card.observation }}</p>
      </details>
    </section>
    <OriginalPanel v-if="analysed && !running && !changed" :source="source" :job="job" />
    <V3Modal v-model:show="quoteOpen" title="回看原句">
      <template v-if="quote">
        <small class="m-muted">{{ quote.heading }} · 段落 {{ quote.paragraph }} · 当前拆书保存的原文</small>
        <p class="excerpt m-serif">{{ quote.before }}<mark>{{ quote.text }}</mark>{{ quote.after }}</p>
      </template>
    </V3Modal>
  </section>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'
import type { BreakdownCard, BreakdownEvidence, BreakdownJob } from '@/services/bookBreakdownAnalysis'
import { withRetryMargin } from '@/services/runRecord'
import { quoteContext, type BreakdownSource } from '@/services/bookBreakdownSource'
import { chapterRows } from '@/services/deepBreakdown'
import { sampleMetrics } from '@/services/originalRhythm'
import { useBookBreakdownStore } from '@/stores/bookBreakdown'
import { useDialog, useMessage } from '../feedback'
import V3Field from '../components/form/V3Field.vue'
import V3Number from '../components/form/V3Number.vue'
import V3Modal from '../components/V3Modal.vue'
import DeepFields from './DeepFields.vue'
import OriginalPanel from './OriginalPanel.vue'
const props = defineProps<{ source: BreakdownSource; job: BreakdownJob; changed: boolean }>()
const emit = defineEmits<{ refresh: []; upload: [Event]; error: [unknown] }>()
const store = useBookBreakdownStore(), dialog = useDialog(), message = useMessage()
const calls = ref(props.job.calls), tokens = ref(props.job.tokens)
const running = computed(() => store.runningId === props.job.id)
const saving = ref(false), busy = computed(() => !!store.runningId || saving.value || store.busy || props.changed)
const expanded = ref(new Set<string>())
function toggle(event: Event, key: string) {
  if ((event.target as HTMLDetailsElement).open) expanded.value.add(key)
  else expanded.value.delete(key)
}
const exhausted = computed(() => calls.value <= props.job.attempts || tokens.value <= props.job.usage.charged)
const full = computed(() => props.job.deep?.phase === 'full')
const complete = computed(() => props.job.status === 'complete')
// 节奏参考只用逐章结果，全书汇总没做完也能先带走。
const analysed = computed(() => props.job.units.every(unit => unit.cards))
const stateLabel = computed(() => running.value ? '正在分析' : ({
  ready: '待分析', running: '中断，可续跑', paused: '已暂停', budget: '到达预算', failed: '待重试', complete: '已完成',
})[props.job.status])
// 更新来源或切换任务时父组件用版本键重建，样本不随请求检查点变化。
const sample = new Set(props.job.deep!.sample)
const sampleNames = props.source.sections.filter(s => sample.has(s.key)).map(s => s.title).join('、')
const { prose } = sampleMetrics(props.source, [...sample])
const estimate = computed(() => store.estimateStructure(props.source, props.source.sections.map(s => s.key), true, props.job))
const onlyIssues = ref(false), limit = ref(30)
const rows = computed(() => chapterRows(props.source, props.job).filter(row => full.value || sample.has(row.section.key)))
const problems = computed(() => rows.value.filter(r => r.issues.length))
const visible = computed(() => onlyIssues.value ? problems.value : rows.value)
const empty = computed(() => rows.value.filter(r => !r.section.blocks.length).length)
const quoteOpen = ref(false), quote = ref<{ heading: string; paragraph: number; before: string; text: string; after: string }>()
function showQuote(e: BreakdownEvidence) {
  const s = props.source
  const section = s.sections.find(row => row.key === e.sectionKey)
  if (!section || s.text.slice(e.start, e.end) !== e.quote || !section.blocks.some(b => b.paragraph === e.paragraph && b.start <= e.start && b.end >= e.end)) return message.warning('引文已变化，请重新核对。')
  quote.value = { heading: section.title, paragraph: e.paragraph, text: e.quote, ...quoteContext(s, e, 180) }
  quoteOpen.value = true
}
function fill() {
  calls.value = props.job.attempts + withRetryMargin(estimate.value.calls)
  tokens.value = props.job.usage.charged + withRetryMargin(estimate.value.tokens)
}
function confirmFull() {
  dialog.warning({ title: '开始全书分析？', content: '将读取其余章节并生成结构档案，最多累计调用 ' + calls.value
    + ' 次、使用 ' + tokens.value.toLocaleString() + ' Token。达到上限时暂停。', positiveText: '开始全书分析', negativeText: '只保留样本',
    onPositiveClick: () => { void run('full') } })
}
function retry(key: string) {
  dialog.warning({ title: '复核这一章？', content: '仅重读本章并更新依赖它的汇总。会消耗剩余额度，保留你的校订。', positiveText: '确认复核', negativeText: '取消',
    onPositiveClick: () => { void run('review', key) } })
}
async function run(action: 'full' | 'resume' | 'review', key?: string) {
  if (busy.value) return
  saving.value = true
  try {
    if (action === 'resume') await store.resume(props.job, calls.value, tokens.value)
    else await store.confirmStructure(props.job, calls.value, tokens.value, key)
  } catch (error) { emit('error', error) }
  finally { saving.value = false }
}
async function save(card: BreakdownCard) {
  if (busy.value) return
  saving.value = true
  try { await store.editCard(props.job, card); message.success('已保存校订') }
  catch (error) { emit('error', error) }
  finally { saving.value = false }
}
</script>
<style scoped>
.deep, .block { display: grid; gap: var(--space-sm); font-size: 13px; line-height: 1.7; min-width: 0; overflow-wrap: anywhere; }
.deep { margin-block: var(--space-md); gap: var(--space-md); }
.block { padding: var(--space-md); }
.block > button { justify-self: start; }
h3, p { margin: 0; }
h3 { font-size: 17px; }
.actions, .metrics { display: flex; gap: var(--space-sm); align-items: center; flex-wrap: wrap; }
.metrics { padding: var(--space-md); background: var(--panel); border-radius: var(--r-s); gap: var(--space-lg); }
.metrics b { font: 600 18px var(--f-num); color: var(--dai); }
.error { color: var(--zhu); }
details { border-top: 1px solid var(--line); padding-block: var(--space-sm); }
summary { cursor: pointer; min-height: 24px; }
.excerpt { font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.9; }
mark { background: var(--zhu-mid); color: var(--ink); }
</style>
