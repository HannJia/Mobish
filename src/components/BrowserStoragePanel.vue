<template>
  <section class="storage-panel paper-panel" aria-labelledby="browser-storage-title">
    <div class="storage-heading">
      <h2 id="browser-storage-title">浏览器存储</h2>
      <span v-if="state" class="m-tag" :class="state.persisted ? 'qing' : state.persisted === false ? 'jin' : ''">
        {{ state.persisted ? '已持久保存' : state.persisted === false ? '可能被清理' : '不支持持久保存' }}
      </span>
    </div>
    <p>网页版的作品、恢复点和设置都存在这个浏览器里，换浏览器或换设备看不到。{{ usageText }}</p>
    <p v-if="state?.persisted">浏览器已同意持久保存，存储紧张时不会自动清掉这里的数据。手动清除浏览器数据时仍会删掉，请定期在书架上备份项目。</p>
    <template v-else-if="state?.persisted === false">
      <p>浏览器存储紧张时可能清掉这个网站的数据。申请持久保存后浏览器会尽量保留：有的浏览器会问你是否允许，有的会按你的使用情况自己决定。</p>
      <button type="button" class="m-btn" :disabled="busy" @click="request">申请持久保存</button>
    </template>
    <p v-else-if="state">这个浏览器不支持持久保存，请定期在书架上备份项目。</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { readBrowserStorage, requestPersistentStorage, type BrowserStorageState } from '@/services/browserStorageHealth'
import { useMessage } from '@/v3/feedback'

const message = useMessage()
const state = ref<BrowserStorageState | null>(null)
const busy = ref(false)

function size(bytes: number) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + ' GB'
  return (bytes / 1024 ** 2).toFixed(bytes >= 10 * 1024 ** 2 ? 0 : 1) + ' MB'
}
const usageText = computed(() => {
  const { usage, quota } = state.value ?? {}
  if (usage == null) return ''
  return quota ? `已用 ${size(usage)}，浏览器给这个网站的空间约 ${size(quota)}。` : `已用 ${size(usage)}。`
})

async function refresh() { state.value = await readBrowserStorage() }
async function request() {
  busy.value = true
  try {
    const granted = await requestPersistentStorage()
    await refresh()
    if (granted) message.success('浏览器已同意持久保存')
    else message.warning('浏览器这次没有同意。经常使用这个网站、把它加入书签或添加到主屏幕后，可以再试一次。')
  } finally { busy.value = false }
}
onMounted(refresh)
</script>

<style scoped>
.storage-panel { padding: 24px; }
.storage-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
.storage-panel p { margin: 0 0 8px; color: var(--ink-2); font-size: 13px; line-height: 1.7; }
</style>
