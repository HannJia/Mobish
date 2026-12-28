<template>
  <V3Modal :show="true" class="fb-modal" size="wide" title="一起修改" description="左边是原来的整句，右边是换上去的整句。右边点一下就能直接改；取消勾选的保留原文。" :closable="!busy" @update:show="emit('close')">
    <FindingBatchBar v-if="running || left" in-dialog class="fb-bar" :batch="batch" :left="left" :fixable="0" :disabled="busy || locked" @stop="emit('stop')" @resume="emit('resume')" />

    <article v-for="(row, index) in rows" :key="row.item.id" class="fb-item" :class="{ off: !row.usable || !row.item.checked }" :aria-label="`第 ${index + 1} 处`">
      <header class="fb-head">
        <label class="m-check"><input type="checkbox" :checked="row.usable && row.item.checked" :disabled="busy || !row.usable" @change="emit('check', row.item.id, ($event.target as HTMLInputElement).checked)">第 {{ index + 1 }} 处</label>
        <span v-if="row.note" class="m-tag" :class="row.state === 'same' ? '' : 'zi'">{{ row.note }}</span>
      </header>
      <div v-for="finding in row.findings" :key="finding.id" class="fb-why">
        <span class="m-tag" :class="findingTagClass(finding.severity)">{{ severityLabel[finding.severity] }}</span>
        <p><b>{{ findingTitle(finding) }}</b>{{ findingReason(finding) }}</p>
      </div>
      <div class="fb-pair">
        <div class="fb-col">
          <div class="fb-label">原文</div>
          <p class="fb-text fb-before"><template v-for="(piece, at) in row.diff.del" :key="at"><del v-if="piece.kind === 'del'">{{ piece.text }}</del><template v-else>{{ piece.text }}</template></template></p>
        </div>
        <div class="fb-col">
          <div class="fb-label">改后<button v-if="row.item.text !== row.item.suggested && !busy" type="button" class="m-link" @click="emit('edit', row.item.id, row.item.suggested)">恢复 AI 写的</button></div>
          <textarea v-if="editingId === row.item.id" class="m-textarea fb-edit" rows="3" :value="row.item.text" :disabled="busy" :aria-label="`第 ${index + 1} 处改后的文字`"
            @input="emit('edit', row.item.id, ($event.target as HTMLTextAreaElement).value)" @keydown.esc.stop.prevent="editingId = ''" @blur="editingId = ''" />
          <button v-else type="button" class="fb-text fb-after" :disabled="busy" title="点一下直接改" @click="startEdit(row.item.id, $event)">
            <span v-if="row.item.text"><span class="m-sr">改第 {{ index + 1 }} 处的文字：</span><template v-for="(piece, at) in row.diff.ins" :key="at"><ins v-if="piece.kind === 'ins'">{{ piece.text }}</ins><template v-else>{{ piece.text }}</template></template></span>
            <span v-else class="fb-gone">这一处会删掉</span>
          </button>
        </div>
      </div>
    </article>

    <div v-if="!rows.length" class="m-empty"><b>{{ running ? '正在写改法' : '没有写好的改法' }}</b><p>{{ running ? '写好一处就会列在这里，关掉窗口也会继续写。' : '下面列了每一处的原因，可以在审校面板逐条处理。' }}</p></div>

    <section v-if="rest.length" class="fb-rest" aria-label="没有改法的批注">
      <h4 class="m-h">这些要你自己处理</h4>
      <ul>
        <li v-for="row in rest" :key="row.id"><span class="m-tag" :class="findingTagClass(row.finding.severity)">{{ severityLabel[row.finding.severity] }}</span><p><b>{{ findingTitle(row.finding) }}</b>{{ row.reason }}</p></li>
      </ul>
    </section>

    <template #footer>
      <label v-if="usable.length" class="m-check fb-all"><input type="checkbox" :checked="picked.length === usable.length" :indeterminate="picked.length > 0 && picked.length < usable.length" :disabled="busy" @change="checkAll(($event.target as HTMLInputElement).checked)">全选（{{ usable.length }} 处）</label>
      <button class="m-btn ghost danger" type="button" :disabled="busy" @click="emit('discard')">放弃清单</button>
      <button class="m-btn" type="button" :disabled="busy" @click="emit('close')">先收起</button>
      <button class="m-btn zhu" type="button" :disabled="busy || locked || running || !picked.length" :aria-busy="busy" :title="acceptHint" @click="emit('accept')">{{ busy ? '正在采纳…' : `采纳勾选的 ${picked.length} 处` }}</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
// 「一起修改」清单：两边都是整句，左边是原文（标出删掉的字），右边是改后（标出换上的字，点一下就地改）。
// 右边的文字会整个换掉左边的，所以左边只能显示会被换掉的字，不带前后文。
// 清单本身由 findingBatch 按章保存，这里只显示和上报勾选、改字；采纳由写作台统一提交。
import { computed, nextTick, ref } from 'vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import { findingReason, findingTitle } from '@/services/reconstructionFindings'
import type { ReviewFinding } from '@/types/reconstruction'
import FindingBatchBar from './FindingBatchBar.vue'
import { resolveFindingBatchItem, type FindingBatch } from './findingBatch'
import { findingTagClass, severityLabel } from './findingLabels'
import { charDiff } from './revisionDiff'

const props = defineProps<{
  batch: FindingBatch; content: string; findings: ReviewFinding[]
  manual: Array<{ finding: ReviewFinding; reason: string }>; busy: boolean; locked: boolean
  /** 还能接着写的处数：没轮到的、AI 漏掉的，加上原句改过要重写的。 */
  left: number
}>()
const emit = defineEmits<{ close: []; accept: []; stop: []; resume: []; discard: []; check: [id: string, checked: boolean]; edit: [id: string, text: string] }>()

const NOTES = { ready: '', same: '和原文一样，不会改', moved: '原文已经改过，这一处不能采纳', handled: '这条批注已经处理过' } as const

const running = computed(() => props.batch.status === 'running')
const findingMap = computed(() => new Map(props.findings.map(item => [item.id, item])))
const findingsOf = (ids: string[]) => ids.flatMap(id => findingMap.value.get(id) ?? [])
const rows = computed(() => props.batch.items.map(item => {
  const { state } = resolveFindingBatchItem(props.content, props.findings, item)
  return {
    item, state, usable: state === 'ready', note: NOTES[state], findings: findingsOf(item.findingIds),
    diff: charDiff(item.before, item.text),
  }
}))
const usable = computed(() => rows.value.filter(row => row.usable))
const picked = computed(() => usable.value.filter(row => row.item.checked))
/** 没有改法的批注：AI 没改的（写完才列，免得同一条的另一处还在写时先闪一下），加上本来就对不上原文的。漏掉的不算，点「接着写」会补上；引用几句的批注只要有一处给了改法就不算。 */
const rest = computed(() => {
  const written = new Set(props.batch.items.flatMap(item => item.findingIds))
  const listed = new Set([...props.batch.items, ...props.batch.skipped].flatMap(item => item.findingIds))
  const skipped = new Map(props.batch.skipped.filter(item => !item.retry && !running.value)
    .flatMap(item => findingsOf(item.findingIds).filter(finding => finding.status === 'open' && !written.has(finding.id))
      .map(finding => [finding.id, { id: finding.id, finding, reason: item.reason }] as const)))
  return [...skipped.values(), ...props.manual.filter(item => !listed.has(item.finding.id)).map(item => ({ id: item.finding.id, ...item }))]
})
const acceptHint = computed(() => running.value ? '写完或停止后再采纳' : picked.value.length ? '一次写进正文，版本历史里只记一条，可以整体退回' : '至少勾选一处')

function checkAll(checked: boolean) { for (const row of usable.value) emit('check', row.item.id, checked) }

const editingId = ref('')
async function startEdit(id: string, event: MouseEvent) {
  const column = (event.currentTarget as HTMLElement).parentElement
  editingId.value = id
  await nextTick()
  column?.querySelector('textarea')?.focus()
}
</script>

<style scoped>
/* 顶边固定，写好一处只往下长；进度条留在顶上，「停止」不会跑。 */
.fb-modal :deep(.m-modal) { align-self: start; margin-top: 40px; }
.fb-bar { position: sticky; top: 0; z-index: 1; margin-bottom: 14px; }
.fb-item { padding: 14px 0; border-top: 1px solid var(--line); }
.fb-item:first-of-type { border-top: 0; padding-top: 0; }
.fb-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.fb-why { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 6px; }
.fb-why .m-tag, .fb-rest .m-tag { flex: none; }
.fb-why p, .fb-rest p { margin: 0; font-size: 13px; line-height: 1.65; color: var(--ink-3); overflow-wrap: anywhere; }
.fb-why b, .fb-rest b { margin-right: 8px; color: var(--ink); }
.fb-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin-top: 8px; }
.fb-label { display: flex; align-items: center; justify-content: space-between; min-height: 24px; font-size: 12px; color: var(--ink-3); }
.fb-text { width: 100%; margin: 0; padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--r-s); font: 15px/1.8 var(--f-serif); color: var(--ink); text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; }
.fb-before { background: var(--panel-2); }
.fb-before del { color: var(--zhu); background: var(--zhu-soft); text-decoration: line-through; }
.fb-after { display: grid; align-content: start; min-height: 64px; background: var(--paper); cursor: text; }
.fb-after:hover:not(:disabled) { border-color: var(--ink-3); }
.fb-after ins { color: var(--qing); background: var(--qing-soft); text-decoration: none; }
.fb-gone { color: var(--zhu); }
textarea.fb-edit { display: block; padding: 8px 12px; font: 15px/1.8 var(--f-serif); field-sizing: content; resize: none; }
.fb-item.off .fb-pair { opacity: .55; }
.fb-rest { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--line-2); }
.fb-rest ul { display: grid; gap: 8px; margin: 10px 0 0; padding: 0; list-style: none; }
.fb-rest li { display: flex; align-items: flex-start; gap: 8px; }
.fb-all { margin-right: auto; }
@media (max-width: 760px) { .fb-pair { grid-template-columns: minmax(0, 1fr); gap: 6px; } }
</style>
