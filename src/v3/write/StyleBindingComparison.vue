<template>
  <section class="style-compare" :aria-label="`对照绑定文风「${binding.name}」`">
    <p v-if="!profileStats" class="m-muted m-tiny">绑定时还没有记下统计数据。到「文风」页重新把「{{ binding.name }}」用于本书后就能对照。</p>
    <p v-else-if="!chapterStats.sentenceCount" class="m-muted m-tiny">这一章还没有可统计的正文。</p>
    <template v-else>
      <p class="m-muted m-tiny">按同一套口径统计本章正文，和「{{ binding.name }}」比较；只在本机计算，不花钱。相差两成以内算接近。</p>
      <table class="style-compare-table">
        <thead><tr><th scope="col">项目</th><th scope="col">本章</th><th scope="col">档案</th><th scope="col">对照</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.label">
            <th scope="row">{{ row.label }}</th>
            <td class="m-num">{{ row.chapter }}{{ row.unit === '%' ? '%' : '' }}</td>
            <td class="m-num">{{ row.profile }}{{ row.unit === '%' ? '%' : '' }}</td>
            <td><span class="m-tag" :class="row.off ? 'jin' : 'qing'">{{ row.verdict }}</span></td>
          </tr>
        </tbody>
      </table>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { StyleBinding } from '@/types/styleProfile'
import { compareStyleStats, measureStyle } from '@/services/styleArchive'
import { useStyleArchiveStore } from '@/stores/styleArchive'

const props = defineProps<{ binding: StyleBinding; content: string }>()
const archive = useStyleArchiveStore()
// 旧的绑定没有统计快照：本机文风库里还有这份档案时用库里的。
const profileStats = computed(() => props.binding.stats || archive.profiles.find(profile => profile.id === props.binding.profileId)?.stats)
const chapterStats = computed(() => measureStyle([{ label: '本章', text: props.content }]))
const rows = computed(() => profileStats.value ? compareStyleStats(chapterStats.value, profileStats.value) : [])
</script>

<style scoped>
.style-compare { display: grid; gap: 8px; }
.style-compare p { margin: 0; }
.style-compare-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.style-compare-table th, .style-compare-table td { padding: 5px 6px; border-bottom: 1px solid var(--line); text-align: left; color: var(--ink-2); }
.style-compare-table thead th { color: var(--ink-3); font-weight: 500; }
.style-compare-table tbody th { font-weight: 500; color: var(--ink); }
/* 案头窄时让「对照」一列换行，项目名和数字不要被挤成一字一行 */
.style-compare-table th, .style-compare-table .m-num { white-space: nowrap; }
.style-compare-table .m-tag { white-space: normal; height: auto; line-height: 1.4; }
</style>
