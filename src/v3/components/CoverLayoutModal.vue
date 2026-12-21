<template>
  <V3Modal v-model:show="visible" :title="`封面排版与导出 ·《${novel.title}》`" description="为封面叠加书名与署名，保存后会用于书稿导出。" size="wide">
    <div class="cover-layout">
      <div class="preview-panel">
        <div v-if="loading" class="m-empty compact"><p>正在读取封面…</p></div>
        <div v-else-if="errorMessage" class="m-empty compact"><b>封面暂时无法读取</b><p>{{ errorMessage }}</p></div>
        <img v-else-if="previewUrl" class="preview-image" :src="previewUrl" alt="封面预览">
        <div v-else class="m-empty compact"><p>还没有可用的封面图片。</p></div>
      </div>
      <div class="form-panel">
        <V3Field label="作者署名（选填）">
          <V3Input :value="layout.authorText || ''" :maxlength="80" placeholder="例如：作者：墨笔生花" :disabled="busy" @update:value="value => layout.authorText = String(value)" />
        </V3Field>
        <V3Field label="字体风格">
          <V3Select v-model:value="layout.font" :options="fontOptions" :disabled="busy" aria-label="字体风格" />
        </V3Field>
        <V3Field label="排版位置">
          <V3Select v-model:value="layout.position" :options="positionOptions" :disabled="busy" aria-label="排版位置" />
        </V3Field>
        <V3Field label="对齐方式">
          <V3Select v-model:value="layout.align" :options="alignOptions" :disabled="busy" aria-label="对齐方式" />
        </V3Field>
        <V3Field label="标题大小">
          <V3Select :value="layout.titleScale ?? 1" :options="scaleOptions" :disabled="busy" aria-label="标题大小" @update:value="value => layout.titleScale = Number(value)" />
        </V3Field>
        <p class="m-muted tip">预览中的文字会覆盖在封面上。原始图片不会被修改。</p>
      </div>
    </div>
    <template #footer>
      <button type="button" class="m-btn" :disabled="busy" @click="visible = false">关闭</button>
      <button v-if="hasSavedLayout" type="button" class="m-btn ghost" :disabled="busy || !sourceBytes" @click="clearLayout">清除文字叠加</button>
      <button type="button" class="m-btn" :disabled="busy || !sourceBytes" @click="exportCover('image/png')">导出 PNG</button>
      <button type="button" class="m-btn" :disabled="busy || !sourceBytes" @click="exportCover('image/jpeg')">导出 JPG</button>
      <button type="button" class="m-btn zhu" :disabled="busy || !sourceBytes || plainCoverMode" :aria-busy="busy" @click="saveLayout">{{ busy ? '正在保存…' : '保存排版' }}</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import V3Modal from './V3Modal.vue'
import V3Field from './form/V3Field.vue'
import V3Input from './form/V3Input.vue'
import V3Select from './form/V3Select.vue'
import type { Novel } from '@/types/novel'
import type { CoverTextLayout, ImageMime } from '@/types/image'
import { getImageBlob, readImageManifest } from '@/services/imageAssetStore'
import { DEFAULT_COVER_LAYOUT, downloadCoverFile, normalizeCoverLayout, renderCoverImage } from '@/services/coverCanvas'
import { useNovelStore } from '@/stores/novel'
import { useMessage } from '@/v3/feedback'

defineOptions({ name: 'CoverLayoutModal' })

const props = defineProps<{ show: boolean; novel: Novel }>()
const emit = defineEmits<{ 'update:show': [boolean] }>()
const visible = computed({ get: () => props.show, set: value => emit('update:show', value) })
const novels = useNovelStore()
const message = useMessage()
const layout = reactive<CoverTextLayout>({ ...DEFAULT_COVER_LAYOUT })
const sourceBytes = ref<Uint8Array | null>(null)
const sourceMime = ref<ImageMime>('image/png')
const previewUrl = ref('')
const loading = ref(false)
const busy = ref(false)
const errorMessage = ref('')
const hasSavedLayout = computed(() => Boolean(props.novel.coverLayout))
const plainCoverMode = ref(false)
let skipLayoutWatch = false
let renderSequence = 0

const fontOptions = [
  { label: '宋体', value: 'serif' },
  { label: '黑体', value: 'sans' },
  { label: '楷体', value: 'kai' },
]
const positionOptions = [
  { label: '顶部', value: 'top' },
  { label: '居中', value: 'center' },
  { label: '底部', value: 'bottom' },
]
const alignOptions = [
  { label: '居中', value: 'center' },
  { label: '左对齐', value: 'left' },
  { label: '右对齐', value: 'right' },
]
const scaleOptions = [
  { label: '偏小（0.85）', value: 0.85 },
  { label: '标准（1.0）', value: 1 },
  { label: '偏大（1.15）', value: 1.15 },
  { label: '醒目（1.3）', value: 1.3 },
]

function bytesDataUrl(bytes: Uint8Array, mime: ImageMime): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  return `data:${mime};base64,${btoa(binary)}`
}

function resetLayout() {
  Object.assign(layout, normalizeCoverLayout(props.novel.coverLayout))
  plainCoverMode.value = false
  skipLayoutWatch = false
}

async function loadCover() {
  sourceBytes.value = null
  previewUrl.value = ''
  errorMessage.value = ''
  if (!props.novel.coverAssetId) {
    errorMessage.value = '这部作品还没有自定义封面。'
    return
  }
  loading.value = true
  try {
    const manifest = await readImageManifest(props.novel.id)
    const asset = manifest.assets.find(item => item.assetId === props.novel.coverAssetId)
    const bytes = asset ? await getImageBlob(asset.sha256) : null
    if (!asset || !bytes) throw new Error('封面图片不存在，请重新生成封面。')
    sourceMime.value = asset.mime
    sourceBytes.value = bytes
    await redraw()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '封面图片读取失败，请稍后重试。'
  } finally {
    loading.value = false
  }
}

async function redraw() {
  const bytes = sourceBytes.value
  if (!bytes) return
  const sequence = ++renderSequence
  try {
    const result = await renderCoverImage(bytes, sourceMime.value, props.novel.title, layout, 'image/png')
    if (sequence === renderSequence) previewUrl.value = result.dataUrl
  } catch {
    if (sequence === renderSequence) previewUrl.value = bytesDataUrl(bytes, sourceMime.value)
  }
}

function bytesFromDataUrl(dataUrl: string): Uint8Array {
  const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1)
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

async function transcodePlainCover(format: 'image/png' | 'image/jpeg') {
  const bytes = sourceBytes.value
  if (!bytes) throw new Error('封面图片不可用')
  if (sourceMime.value === format) return { bytes: bytes.slice(), mime: format as 'image/png' | 'image/jpeg' }
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') throw new Error('当前环境不支持封面导出')
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: sourceMime.value })
  let image: CanvasImageSource
  let width = 0
  let height = 0
  let close: (() => void) | undefined
  let revoke: (() => void) | undefined
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    image = bitmap
    width = bitmap.width
    height = bitmap.height
    close = () => bitmap.close()
  } else if (typeof Image !== 'undefined' && typeof URL?.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob)
    const loaded = new Image()
    await new Promise<void>((resolve, reject) => {
      loaded.onload = () => resolve()
      loaded.onerror = () => reject(new Error('封面图片无法读取'))
      loaded.src = url
    })
    image = loaded
    width = loaded.naturalWidth || loaded.width
    height = loaded.naturalHeight || loaded.height
    revoke = () => URL.revokeObjectURL(url)
  } else throw new Error('当前环境不支持封面导出')
  try {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, width)
    canvas.height = Math.max(1, height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前环境不支持封面导出')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL(format, format === 'image/jpeg' ? 0.92 : undefined)
    return { bytes: bytesFromDataUrl(dataUrl), mime: format as 'image/png' | 'image/jpeg' }
  } finally {
    close?.()
    revoke?.()
  }
}

async function exportCover(format: 'image/png' | 'image/jpeg') {
  if (!sourceBytes.value || busy.value) return
  busy.value = true
  try {
    const result = plainCoverMode.value
      ? await transcodePlainCover(format)
      : await renderCoverImage(sourceBytes.value, sourceMime.value, props.novel.title, layout, format)
    downloadCoverFile(props.novel.title, result.bytes, result.mime)
    message.success(`封面已导出为${format === 'image/png' ? ' PNG' : ' JPG'}`)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '封面导出失败，请稍后重试。')
  } finally {
    busy.value = false
  }
}

async function saveLayout() {
  if (!sourceBytes.value || busy.value || plainCoverMode.value) return
  busy.value = true
  try {
    novels.setCoverLayout(props.novel.id, layout)
    await novels.saveNovelNow(props.novel.id)
    message.success('封面排版已保存')
  } catch (error) {
    message.error(error instanceof Error ? error.message : '封面排版保存失败，请稍后重试。')
  } finally {
    busy.value = false
  }
}

async function clearLayout() {
  if (!sourceBytes.value || busy.value) return
  busy.value = true
  try {
    novels.setCoverLayout(props.novel.id, undefined)
    await novels.saveNovelNow(props.novel.id)
    plainCoverMode.value = true
    skipLayoutWatch = true
    renderSequence++
    Object.assign(layout, DEFAULT_COVER_LAYOUT)
    queueMicrotask(() => { skipLayoutWatch = false })
    previewUrl.value = bytesDataUrl(sourceBytes.value, sourceMime.value)
    message.success('已清除文字叠加，导出时将使用纯底图')
  } catch (error) {
    message.error(error instanceof Error ? error.message : '清除文字叠加失败，请稍后重试。')
  } finally {
    busy.value = false
  }
}

watch(() => props.show, show => {
  if (show) {
    resetLayout()
    void loadCover()
  } else renderSequence++
}, { immediate: true })
watch(() => [layout.authorText, layout.font, layout.position, layout.align, layout.titleScale], () => {
  if (!props.show) return
  if (skipLayoutWatch) { skipLayoutWatch = false; return }
  if (plainCoverMode.value) plainCoverMode.value = false
  void redraw()
})
onBeforeUnmount(() => { renderSequence++ })
</script>

<style scoped>
.cover-layout {
  display: grid;
  grid-template-columns: minmax(220px, 0.82fr) minmax(260px, 1fr);
  gap: var(--space-lg);
  align-items: start;
}

.preview-panel {
  min-height: 360px;
  display: grid;
  place-items: center;
  padding: var(--space-md);
  border: 1px solid var(--line);
  border-radius: var(--r-m);
  background: var(--panel);
}

.preview-image {
  display: block;
  width: min(100%, 360px);
  max-height: 560px;
  object-fit: contain;
  border-radius: var(--r-s);
  box-shadow: var(--shadow-1);
}

.form-panel {
  display: grid;
  gap: var(--space-md);
}

.tip {
  margin: 0;
  line-height: 1.6;
}

@media (max-width: 960px) {
  .cover-layout { grid-template-columns: minmax(180px, 0.72fr) minmax(240px, 1fr); gap: var(--space-md); }
  .preview-panel { min-height: 300px; }
}

@media (max-width: 760px) {
  .cover-layout { grid-template-columns: 1fr; }
  .preview-panel { min-height: 220px; }
  .preview-image { max-height: 360px; }
}
</style>
