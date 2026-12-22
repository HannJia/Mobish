<template>
  <section class="rail-nav-settings m-card" aria-labelledby="rail-nav-settings-title">
    <div class="rail-nav-settings-head">
      <div>
        <h3 id="rail-nav-settings-title">左侧导航栏</h3>
        <p>调整常用入口的顺序，也可以把低频入口收进“更多”。设置只保存在这台设备。</p>
      </div>
      <button type="button" class="m-btn sm ghost" @click="resetRailPrefs">恢复默认</button>
    </div>
    <div class="rail-nav-list">
      <div v-for="(item, index) in items" :key="item.id" class="rail-nav-row">
        <V3Icon :name="item.icon" size="s" />
        <div class="rail-nav-copy">
          <strong>{{ item.label }}</strong>
          <small>{{ item.description }}</small>
        </div>
        <span class="m-tag" :class="item.pinned ? 'qing' : 'dai'">{{ item.pinned ? '常显' : '更多' }}</span>
        <span v-if="item.id === 'shelf'" class="m-tag line">固定常显</span>
        <div class="rail-nav-actions">
          <button type="button" class="m-ibtn" :disabled="index === 0" :aria-label="`将${item.label}上移`" @click="moveRailItem(item.id, 'up')"><V3Icon name="chevU" size="s" /></button>
          <button type="button" class="m-ibtn" :disabled="index === items.length - 1" :aria-label="`将${item.label}下移`" @click="moveRailItem(item.id, 'down')"><V3Icon name="chevD" size="s" /></button>
          <V3Switch :value="item.pinned" :disabled="item.id === 'shelf'" :aria-label="`${item.pinned ? '将' : '让'}${item.label}${item.pinned ? '收进更多' : '常显'}`" @update:value="value => setRailItemPinned(item.id, value)" />
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import V3Icon from './V3Icon.vue'
import V3Switch from './form/V3Switch.vue'
import { CLOUD_SYNC_AVAILABLE } from '@/services/features'
import { moveRailItem, resetRailPrefs, setRailItemPinned, visibleRailItems } from '../railPrefs'

const items = computed(() => {
  const visible = visibleRailItems(CLOUD_SYNC_AVAILABLE)
  return visible.pinned.concat(visible.overflow)
})
</script>

<style scoped>
.rail-nav-settings { padding: var(--space-lg); }
.rail-nav-settings-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-md); }
.rail-nav-settings-head h3 { margin: 0; color: var(--ink); font: 600 18px var(--f-serif); }
.rail-nav-settings-head p { margin: 6px 0 0; color: var(--ink-3); font-size: 13px; line-height: 1.6; }
.rail-nav-list { margin-top: var(--space-md); border-top: 1px solid var(--line); }
.rail-nav-row { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto auto minmax(168px, auto); align-items: center; gap: 10px; min-height: 64px; border-bottom: 1px solid var(--line); }
.rail-nav-copy { display: grid; min-width: 0; gap: 3px; }
.rail-nav-copy strong { color: var(--ink); font-size: 14px; }
.rail-nav-copy small { overflow: hidden; color: var(--ink-3); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.rail-nav-actions { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
.rail-nav-actions .m-switch { margin-left: 6px; }
@media (max-width: 700px) {
  .rail-nav-settings-head { flex-direction: column; }
  .rail-nav-row { grid-template-columns: 22px minmax(0, 1fr) auto; gap: 8px; padding: 10px 0; }
  .rail-nav-row > .m-tag { grid-column: 2; justify-self: start; }
  .rail-nav-actions { grid-column: 3; grid-row: 1 / span 2; flex-direction: column; }
  .rail-nav-copy small { white-space: normal; }
}
</style>
