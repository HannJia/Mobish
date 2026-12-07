<template>
  <span class="character-avatar" :style="{ width: `${size}px`, height: `${size}px`, backgroundColor: character.avatarColor || 'var(--dai-solid)' }" role="img" :aria-label="`${character.name || '角色'}的头像`">
    <img v-if="avatar && !failed" :src="avatar.src" alt="" class="avatar-atlas"
      :style="{ width: `${grid * 100}%`, height: `${grid * 100}%`, left: `${-avatar.col * 100}%`, top: `${-avatar.row * 100}%` }" @error="failed = true" />
    <span v-else class="avatar-initial">{{ character.name?.trim().slice(0, 1) || '？' }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { AvatarImage } from '@/data/characterAvatars'
// avatar 由调用方按整本书配好（matchBookAvatars）后传入；图片加载失败时才显示姓名首字
const props = withDefaults(defineProps<{ character: { name: string; avatarColor?: string }; avatar?: AvatarImage; size?: number }>(), { size: 56 })
const grid = computed(() => props.avatar?.grid || 4)
const failed = ref(false)
watch(() => props.avatar?.src, () => { failed.value = false })
</script>

<style scoped>
.character-avatar { position: relative; display: inline-flex; flex: 0 0 auto; overflow: hidden; border-radius: 14px; border: 1px solid var(--line); vertical-align: middle; }
.avatar-atlas { position: absolute; max-width: none; pointer-events: none; }
.avatar-initial { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; color: var(--on-solid); font: 600 24px var(--f-serif); }
</style>
