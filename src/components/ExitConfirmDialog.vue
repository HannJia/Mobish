<template>
  <div class="v3 exit-confirm">
    <V3Modal :show="visible" size="small" title="保存未完成" description="关闭前保存未完成，是否仍然退出？" @update:show="open => { if (!open) handleCancel() }">
      <p class="exit-detail">{{ errorDetail }}</p>
      <template #footer>
        <button type="button" class="m-btn" @click="handleCancel">取消</button>
        <button type="button" class="m-btn zhu" @click="handleConfirm">仍然退出</button>
      </template>
    </V3Modal>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import V3Modal from '@/v3/components/V3Modal.vue'

const visible = ref(false)
const errorDetail = ref('')
let unsubscribe: (() => void) | undefined

onMounted(() => {
  unsubscribe = window.electronAPI?.onExitConfirm?.((detail: string) => {
    errorDetail.value = detail
    visible.value = true
  })
})

onUnmounted(() => {
  unsubscribe?.()
})

function handleCancel() {
  visible.value = false
  window.electronAPI?.sendExitChoice?.(false)
}

function handleConfirm() {
  visible.value = false
  window.electronAPI?.sendExitChoice?.(true)
}
</script>

<style scoped>
/* 退出确认要压在所有遮罩（包括备份、更新安装提示）之上。 */
.exit-confirm :deep(.m-overlay) { z-index: 100000; }
.exit-detail { padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-s); background: var(--panel); color: var(--ink-3); font-size: 13px; overflow-wrap: anywhere; }
</style>
