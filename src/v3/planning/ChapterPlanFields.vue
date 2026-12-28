<template>
  <div class="plan-fields">
    <input ref="titleInput" v-model="plan.title" class="pf-title" :placeholder="isNew ? '章纲标题，例如：第一条渔船' : '章纲标题'" aria-label="章纲标题" />
    <label><span>目标</span>
      <textarea v-model="plan.objective" class="pf-area" rows="2" placeholder="这几章要推进什么" aria-label="这几章的目标"></textarea></label>
    <template v-if="!plan.hasOutline">
      <label><span>剧情概要 <small>可以不填</small></span>
        <textarea v-model="plan.summary" class="pf-area" :rows="plan.summary.length > 80 ? 6 : 2" placeholder="这一章依次发生什么" aria-label="剧情概要"></textarea></label>
      <label><span>要点 <small>每行一条，可以不填</small></span>
        <textarea v-model="plan.beatsText" class="pf-area" :rows="Math.max(2, plan.beatsText.split('\n').length)" placeholder="这一章必须写到的事" aria-label="要点，每行一条"></textarea></label>
      <p v-if="!isNew" class="pf-note">AI 起草和审校会照概要和要点核对。改了目标，这两处也要对得上。</p>
    </template>
    <p v-else class="pf-note">这一章已经写了细纲，AI 起草和审校照细纲核对。剧情和关键事件请到「逐章细纲」或写作台右栏的「细纲」里改。</p>
  </div>
</template>

<script setup lang="ts">
// 分卷页编辑一条章纲：标题、目标、剧情概要和要点。
import { ref } from 'vue'

const plan = defineModel<{ title: string; objective: string; summary: string; beatsText: string; hasOutline?: boolean }>({ required: true })
defineProps<{ isNew?: boolean }>()
const titleInput = ref<HTMLInputElement>()
defineExpose({ focus: () => titleInput.value?.focus() })
</script>

<style scoped>
.plan-fields { display: grid; gap: 7px; min-width: 0; }
.plan-fields label { display: grid; gap: 3px; }
.plan-fields label > span, .plan-fields small { color: var(--ink-3); font-size: 12px; }
.pf-title, .pf-area { width: 100%; border: 1px solid var(--line-2); border-radius: var(--r-s); background: var(--paper); color: var(--ink); outline: none; }
.pf-title { height: 28px; padding: 0 8px; font: 600 14px var(--f-serif); }
.pf-area { min-height: 54px; padding: 6px 8px; font: 13px/1.65 var(--f-serif); resize: vertical; }
.pf-title:focus, .pf-area:focus { border-color: var(--ink-3); }
.pf-note { margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
</style>
