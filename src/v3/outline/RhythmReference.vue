<template>
  <p v-if="failure" class="m-muted rhythm-failure" role="alert">{{ failure }}</p>
  <aside v-if="current" class="m-card rhythm" aria-label="本章节奏参考">
    <header><b>本章节奏参考</b><span v-if="stage" class="m-tag dai">{{ stage.label }}</span>
      <small v-if="stage" class="m-muted">本轮第 {{ stage.position }} / {{ cycle!.chapters.length }} 章</small></header>
    <template v-if="stage">
      <dl>
        <dt>章目标</dt><dd>{{ stage.goal }}</dd>
        <dt>情绪</dt><dd>{{ stage.mood }}</dd>
        <dt>章末钩子</dt><dd>{{ stage.hook }}</dd>
        <template v-if="stage.method"><dt>写法</dt><dd>{{ stage.method }}</dd></template>
      </dl>
      <div class="curve" role="img" :aria-label="curveLabel">
        <i v-for="(item, index) in cycle!.chapters" :key="index" :class="{ on: index + 1 === stage.position }" :style="{ height: item.tension * 20 + '%' }"
          :title="`本轮第 ${index + 1} 章 · ${item.label} · 张力 ${item.tension}/5`" />
      </div>
      <small class="m-muted">本轮情绪曲线，越高越紧张</small>
    </template>
    <p v-for="line in cycle!.principles" :key="line">{{ line }}</p>
    <footer>
      <RouterLink class="m-link" :to="'/breakdown/' + current.job.id">回看结构精拆</RouterLink>
      <button type="button" class="m-btn xs ghost" :disabled="removing" @click="remove">移除参考</button>
    </footer>
  </aside>
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useBookBreakdownStore } from '@/stores/bookBreakdown'
import { receiptRhythm, rhythmCycle } from '@/services/originalRhythm'
import { errorText } from '@/services/userFacingError'
import { useDialog } from '@/v3/feedback'
import { dropRhythm, rhythmFor } from '../breakdown/structureHandoff'
/** chapter 是卷内第几章，每卷从新一轮开始。 */
const props = defineProps<{ novelId: string; chapter: number }>()
const store = useBookBreakdownStore(), dialog = useDialog(), failure = ref(''), removing = ref(false)
const current = computed(() => rhythmFor(store.jobs, props.novelId))
const cycle = computed(() => {
  if (!current.value) return
  const { text, span } = receiptRhythm(current.value.receipt)
  return rhythmCycle(text, span)
})
const stage = computed(() => cycle.value?.at(props.chapter))
const curveLabel = computed(() => '本轮情绪曲线：' + cycle.value?.chapters.map((item, index) => `第 ${index + 1} 章张力 ${item.tension}`).join('，'))
onMounted(() => store.initialize().catch(() => { failure.value = '节奏参考读取失败，请重新打开本页。' }))

function remove() {
  dialog.warning({ title: '移除节奏参考', content: '只移除这本书的参考，章纲、正文和拆书记录都不变。', positiveText: '移除', negativeText: '取消',
    onPositiveClick: async () => {
      removing.value = true
      failure.value = ''
      try { await dropRhythm(props.novelId) } catch (error) { failure.value = errorText(error, '移除失败') } finally { removing.value = false }
    } })
}
</script>
<style scoped>
.rhythm { margin: 0 0 var(--space-md); padding: var(--space-md); font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
.rhythm-failure { margin: 0 0 var(--space-md); font-size: 13px; }
header, footer { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-sm); }
footer { justify-content: space-between; margin-top: var(--space-sm); }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px var(--space-md); margin: var(--space-sm) 0; }
dt { color: var(--ink-3); }
dd, p { margin: 0; }
.curve { display: flex; align-items: flex-end; gap: 3px; height: 40px; }
.curve i { flex: 1; max-width: 24px; border-radius: 2px 2px 0 0; background: var(--line-2); }
.curve i.on { background: var(--zhu); }
</style>
