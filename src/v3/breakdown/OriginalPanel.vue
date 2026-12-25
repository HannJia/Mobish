<template>
  <section v-if="job.deep" class="m-card original">
    <h3>原创借鉴 · 脱敏预览</h3>
    <p class="m-muted">只带走样本统计和你核对过的写法。书名、专名、引文和具体情节留在这里。</p>
    <p v-if="base.error" class="error" role="alert">{{ base.error }}</p>
    <template v-else>
      <V3Field label="节奏与角色功能"><V3Select multiple :value="choices" :options="options" @update:value="pick" /></V3Field>
      <V3Field label="参考文字（可以改写）"><V3Input v-model:value="text" type="textarea" :rows="6" :maxlength="1500" show-count /></V3Field>
      <button v-if="text !== suggested" class="m-btn sm reset" type="button" @click="text = suggested">恢复初稿</button>
      <p class="m-muted">一行一种方法，写成「名称 · 写法」。铺垫、升级这类阶段按行的顺序排进每一轮，可以重复；其余的行每章都适用。</p>
      <p class="m-muted">{{ base.reference!.names.length ? `已认出 ${base.reference!.names.length} 个原书专名，写进来会提醒你改掉。没认出的人名地名请自己再看一遍。` : '这份分析没有记下原书专名，请自己核对人名和地名。' }}</p>
      <p v-if="preview.error" class="error" role="alert">{{ preview.error }}</p>
      <template v-else-if="preview.result">
        <div class="m-form-grid">
          <V3Field label="使用去向"><V3Select v-model:value="kind" :options="destinations" /></V3Field>
          <V3Field v-if="kind === 'plan'" label="目标作品"><V3Select v-model:value="target" :options="novels" placeholder="请选择作品" /></V3Field>
          <V3Field v-if="cyclic && stageCount" label="每轮章数"><V3Number :value="length" :min="stageCount" :max="MAX_RHYTHM_SPAN" :precision="0" @update:value="span = $event ?? 0" /></V3Field>
        </div>
        <p v-if="kind === 'create'" class="m-muted">先存为灵感，再打开新建作品。作品建好后，这份节奏会出现在它的逐章细纲里。</p>
        <p class="preview">{{ kind === 'plan' ? preview.result.plan : kind === 'create' ? preview.result.idea : kind === 'skill' ? preview.result.skill : preview.result.text }}</p>
        <button class="m-btn zhu" type="button" :aria-busy="saving" :disabled="saving || (kind === 'plan' && !target)" @click="submit">
          {{ saving ? '正在保存…' : '确认并' + destinationNames[kind] }}
        </button>
      </template>
    </template>
    <p v-if="failure" class="error" role="alert">{{ failure }}</p>
    <details v-if="job.deep.receipts.length">
      <summary>使用记录 · {{ job.deep.receipts.length }} 项</summary>
      <p v-for="r in job.deep.receipts" :key="r.id">
        <RouterLink class="m-link" :to="structureDestination(r)">{{ destinationNames[r.kind] }}</RouterLink>
        · {{ r.createdAt.slice(0, 10) }} · {{ r.choices.join('、') || '自己写的方法' }}{{ r.version !== job.source.version ? '（旧版）' : '' }}
      </p>
    </details>
  </section>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { MAX_RHYTHM_SPAN, mergeRhythm, originalReference, receiptRhythm, rhythmCycle, rhythmLabels, rhythmOptions, suggestedRhythm } from '@/services/originalRhythm'
import type { DeepReceipt } from '@/services/deepBreakdown'
import type { BreakdownJob } from '@/services/bookBreakdownAnalysis'
import type { BreakdownSource } from '@/services/bookBreakdownSource'
import { useNovelStore } from '@/stores/novel'
import { destinationNames, publishStructure, structureDestination } from './structureHandoff'
import V3Select from '../components/form/V3Select.vue'
import V3Field from '../components/form/V3Field.vue'
import V3Input from '../components/form/V3Input.vue'
import V3Number from '../components/form/V3Number.vue'
const props = defineProps<{ job: BreakdownJob; source: BreakdownSource }>()
const router = useRouter(), books = useNovelStore()
const kind = ref<DeepReceipt['kind']>('style'), target = ref(''), saving = ref(false), failure = ref('')
const options = rhythmOptions.map(value => ({ value, label: value }))
// 参考文字是唯一依据，方法选择只是帮忙增减行。
// 带到一个去向后再回来，接着用上次确认过的那份，不必重写。
const suggested = computed(() => suggestedRhythm(props.job, props.source))
const last = props.job.deep?.receipts.slice(-1)[0], used = last && receiptRhythm(last)
const text = ref(used?.text || suggested.value), span = ref(used?.span || 0)
const choices = computed(() => rhythmLabels(text.value))
const cyclic = computed(() => kind.value === 'plan' || kind.value === 'create')
const stageCount = computed(() => rhythmCycle(text.value, 0).chapters.length)
const length = computed(() => rhythmCycle(text.value, span.value).chapters.length)
const destinations = Object.entries(destinationNames).map(([value, label]) => ({ value, label }))
const novels = computed(() => books.novels.filter(n => n.status !== 'trash').map(n => ({ value: n.id, label: n.title })))
const base = computed(() => {
  try { return { reference: originalReference(props.job, props.source) } }
  catch (error) { return { error: (error as Error).message } }
})
const preview = computed(() => {
  try { return { result: base.value.reference!.preview(text.value, span.value) } }
  catch (error) { return { error: (error as Error).message } }
})
function pick(value: string[]) { text.value = mergeRhythm(text.value, value) }
async function submit() {
  if (saving.value || !preview.value.result) return
  saving.value = true
  failure.value = ''
  try {
    const receipt = await publishStructure(props.job, kind.value, text.value, length.value, target.value)
    await router.push(structureDestination(receipt))
  } catch (error) { failure.value = (error as Error).message }
  finally { saving.value = false }
}
</script>
<style scoped>
.original { display: grid; gap: var(--space-sm); padding: var(--space-md); }
h3, p { margin: 0; }
.preview { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--panel); padding: var(--space-md); border-radius: var(--r-s); }
.error { color: var(--zhu); white-space: pre-line; }
button { justify-self: end; }
.reset { justify-self: start; }
summary { cursor: pointer; }
</style>
