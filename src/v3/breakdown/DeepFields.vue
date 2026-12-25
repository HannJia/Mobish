<template>
  <div v-for="card in cards" :key="card.id" class="field-row">
    <b>{{ card.title }}</b>
    <div>
      <template v-if="editing === card.id">
        <V3Field v-if="card.title === '功能'" label="章节功能"><V3Select multiple v-model:value="tags" :options="options" /></V3Field>
        <V3Field v-else :label="'校订' + card.title"><V3Input type="textarea" v-model:value="draft" :maxlength="300" /></V3Field>
        <button type="button" class="m-btn sm" @click="editing = ''">取消</button>
        <button type="button" class="m-btn sm pri" :disabled="disabled || !text" @click="submit(card)">保存校订</button>
      </template>
      <template v-else>
        {{ card.observation }}
        <span v-if="card.edited" class="m-tag qing">已校订</span>
        <span v-if="card.pendingEvidence.length && !card.edited" class="m-tag jin">{{ card.pendingEvidence.join('、') }}</span>
        <button type="button" class="m-btn sm ghost" :disabled="disabled" @click="edit(card)">校订</button>
      </template>
      <button v-for="(e, i) in card.evidence" :key="i" type="button" class="m-link quote" @click="emit('evidence', e)">「{{ e.quote }}」</button>
    </div>
  </div>
</template>
<script setup lang="ts">
import { ref, computed } from 'vue'
import type { BreakdownCard, BreakdownEvidence } from '@/services/bookBreakdownAnalysis'
import { FUNCTIONS } from '@/services/deepBreakdown'
import V3Input from '../components/form/V3Input.vue'
import V3Select from '../components/form/V3Select.vue'
import V3Field from '../components/form/V3Field.vue'
const props = defineProps<{ cards: BreakdownCard[]; disabled: boolean }>()
const emit = defineEmits<{ save: [BreakdownCard]; evidence: [BreakdownEvidence] }>()
const options = FUNCTIONS.map(value => ({ value, label: value }))
const editing = ref(''), draft = ref(''), tags = ref<string[]>([])
const text = computed(() => props.cards.find(c => c.id === editing.value)?.title === '功能' ? tags.value.join('、') : draft.value.trim())
function edit(card: BreakdownCard) {
  draft.value = card.observation
  tags.value = FUNCTIONS.filter(tag => card.observation.split(/[、,，]/).includes(tag))
  editing.value = card.id
}
function submit(card: BreakdownCard) {
  emit('save', { ...card, observation: text.value })
  editing.value = ''
}
</script>
<style scoped>
.field-row { display: grid; grid-template-columns: 7em minmax(0, 1fr); gap: var(--space-sm); align-items: baseline; padding: var(--space-xs) 0; }
.field-row b { color: var(--ink-3); }
.quote { display: block; text-align: left; white-space: normal; min-height: 24px; }
</style>
