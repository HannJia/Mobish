<template>
  <div class="character-change">
    <p v-if="!rows.length && !gender">和人物卡现在的内容一样，采纳后没有变化。</p>
    <dl v-else>
      <template v-for="row in rows" :key="row.key">
        <dt>{{ row.label }}</dt>
        <dd v-if="row.action === 'fill'">补上：{{ row.after }}</dd>
        <dd v-else-if="row.action === 'replace'">{{ row.before }} <span aria-label="换成">→</span> <b>{{ row.after }}</b></dd>
        <dd v-else>保留你写的：{{ row.before }}<small>本章提取到：{{ row.after }}</small></dd>
      </template>
      <template v-if="gender"><dt>性别</dt><dd>补上：{{ gender }}</dd></template>
    </dl>
    <label v-if="keptLabels" class="m-check">
      <input type="checkbox" :checked="append" :disabled="disabled" @change="emit('update:append', ($event.target as HTMLInputElement).checked)" />
      把提取到的也接在{{ keptLabels }}后面
    </label>
  </div>
</template>

<script setup lang="ts">
// 已有人物的变化：逐项写明采纳后换掉什么、保留什么，免得作者写好的设定不知不觉被换掉。
import { computed } from 'vue'
import type { Character } from '@/types/novel'
import type { CandidateChange } from '@/types/reconstruction'
import { parseEditableCandidate } from '@/services/candidateEditing'
import { planCharacterFields } from '@/services/characterCandidateMerge'

const props = defineProps<{ existing: Character; candidate: CandidateChange; append: boolean; disabled?: boolean }>()
const emit = defineEmits<{ 'update:append': [on: boolean] }>()
const rows = computed(() => planCharacterFields(props.existing, props.candidate.proposedValue))
const gender = computed(() => {
  const value = parseEditableCandidate(props.candidate).gender
  return props.existing.gender ? '' : value === 'male' ? '男' : value === 'female' ? '女' : ''
})
const keptLabels = computed(() => rows.value.filter(row => row.action === 'keep').map(row => row.label).join('、'))
</script>

<style scoped>
.character-change { font: 12px/1.65 var(--f-ui); color: var(--ink-2); overflow-wrap: anywhere; }
.character-change p { margin: 4px 0; }
.character-change dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 10px; margin: 6px 0; }
.character-change dt { color: var(--ink-3); }
.character-change dd { margin: 0; }
.character-change dd small { display: block; color: var(--ink-3); font-size: 12px; }
.character-change .m-check { margin: 2px 0 6px; font-size: 12px; }
</style>
