<template>
  <V3Modal :show="true" title="本书写作技能" @update:show="emit('close')">
    <p class="book-skills-intro">这里的开关只影响《{{ book.title }}》。没单独改过的技能跟随设置页的开关；常驻技能每次相关请求都会带上，按需技能只在你选中正文、点「按技能改写」时使用。</p>
    <ul class="book-skills">
      <li v-for="skill in config.skills" :key="skill.id">
        <V3Switch :value="config.skillEnabledFor(skill, book.id)" :aria-label="`在本书启用${skill.name}`"
          @update:value="value => config.setBookSkill(book.id, skill.id, value)" />
        <div>
          <b>{{ skill.name }}</b>
          <span class="m-tag">{{ skill.onDemand ? '按需' : '常驻' }}</span>
          <span v-if="overridden(skill.id)" class="m-tag dai">本书单独设置</span>
          <p>{{ skill.description }}</p>
        </div>
      </li>
    </ul>
    <template #footer>
      <router-link class="m-link l" :to="{ name: 'Settings', query: { section: 'skills' } }">管理写作技能</router-link>
      <button type="button" class="m-btn" @click="emit('close')">完成</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import type { Novel } from '@/types/novel'
import { useConfigStore } from '@/stores/config'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Switch from '@/v3/components/form/V3Switch.vue'

const props = defineProps<{ book: Novel }>()
const emit = defineEmits<{ close: [] }>()
const config = useConfigStore()
const overridden = (skillId: string) => config.bookSkills[props.book.id]?.[skillId] !== undefined
</script>

<style scoped>
.book-skills-intro { margin: 0 0 12px; color: var(--ink-3); font-size: 13px; }
.book-skills { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; max-height: 56vh; overflow: auto; }
.book-skills li { display: flex; gap: 12px; align-items: flex-start; padding: 10px 4px; border-bottom: 1px solid var(--line); }
.book-skills li:last-child { border-bottom: 0; }
.book-skills b { font-weight: 600; margin-right: 6px; }
.book-skills .m-tag { margin-right: 4px; }
.book-skills p { margin: 4px 0 0; color: var(--ink-3); font-size: 12px; }
</style>
