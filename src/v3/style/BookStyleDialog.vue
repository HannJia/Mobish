<template>
  <V3Modal :show="true" title="本书文风" :closable="!saving" @update:show="emit('close')">
    <p v-if="binding">当前使用「{{ binding.name }}」。<span v-if="updated">文风档案已修改，可更新到本书。</span></p>
    <p v-else>本书尚未绑定文风档案。</p>
    <V3Field label="文风档案"><V3Select v-model:value="selected" :options="options" :disabled="saving" /></V3Field>
    <p v-if="profile">{{ profile.description }}</p>
    <router-link class="m-link" :to="{ name: 'V3Style', query: { novelId: book.id, returnTo: route.fullPath } }">去文风库</router-link>
    <p v-if="error" role="alert">{{ error }}</p>
    <template #footer>
      <button v-if="binding" type="button" class="m-btn" :disabled="saving" @click="apply(false)">解除绑定</button>
      <button type="button" class="m-btn pri" :disabled="saving || !changed" @click="apply(true)">
        {{ saving ? '保存中…' : updated && selected === binding?.profileId ? '更新到本书' : '用于本书' }}
      </button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import type { Novel } from '@/types/novel'
import { bindStyleProfile } from '@/services/styleArchive'
import { errorText } from '@/services/userFacingError'
import { useNovelStore } from '@/stores/novel'
import { useStyleArchiveStore } from '@/stores/styleArchive'
import { useMessage } from '@/v3/feedback'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Select from '@/v3/components/form/V3Select.vue'

const props = defineProps<{ book: Novel }>()
const emit = defineEmits<{ close: [] }>()
const archive = useStyleArchiveStore(), novels = useNovelStore(), route = useRoute(), message = useMessage()
const binding = computed(() => props.book.writingStyle.styleBinding)
const selected = ref(binding.value?.profileId || '')
const options = computed(() => archive.profiles.map(item => ({ value: item.id, label: item.name })))
const profile = computed(() => archive.profiles.find(item => item.id === selected.value))
const updated = computed(() => !!binding.value && archive.profiles.some(item => item.id === binding.value?.profileId
  && item.updatedAt > binding.value.profileUpdatedAt))
const changed = computed(() => !!profile.value && (selected.value !== binding.value?.profileId || updated.value))
const saving = ref(false), error = ref('')

async function apply(bind: boolean) {
  if (saving.value || (bind && !changed.value)) return
  const current = binding.value
  const next = profile.value
  saving.value = true
  error.value = ''
  try {
    const selectedExamples = next && next.id === current?.profileId
      ? next.anchors.flatMap((anchor, i) => anchor.excerpt && current.ownExamples?.includes(anchor.excerpt) ? [i] : [])
      : []
    await novels.updateStyleBinding(props.book.id, bind && next ? bindStyleProfile(next, selectedExamples) : undefined)
    message.success(bind ? '已保存本书文风' : '已解除文风绑定')
    emit('close')
  } catch (cause) { error.value = errorText(cause, '保存文风失败') }
  finally { saving.value = false }
}
</script>
