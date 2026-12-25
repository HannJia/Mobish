<template>
  <section class="book-image-gallery" aria-label="本书图片">
    <div class="gallery-head">
      <div>
        <h2>本书图片</h2>
        <p class="m-muted">已占用 {{ formatBytes(totalBytes) }} / 40 MB</p>
      </div>
      <button type="button" class="m-btn zhu" @click="$emit('generate', { targetKind: category === 'item' ? 'item' : 'custom' })">生成新图片</button>
    </div>

    <div class="m-seg" role="tablist" aria-label="图片分类">
      <button
        v-for="item in categories"
        :key="item.key"
        type="button"
        role="tab"
        :aria-selected="category === item.key"
        :class="{ on: category === item.key }"
        @click="category = item.key"
      >{{ item.label }}</button>
    </div>

    <div v-if="filtered.length" class="gallery-grid">
      <article v-for="asset in filtered" :key="asset.assetId" class="m-panel gallery-card">
        <button type="button" class="gallery-image" :aria-label="`查看大图：${placementLabel(asset.assetId)}`" @click="preview = asset">
          <img v-if="urls.get(asset.assetId)" :src="urls.get(asset.assetId)" :alt="placementLabel(asset.assetId)" />
          <span v-else class="m-muted gallery-missing">图片读取中…</span>
        </button>
        <div class="gallery-meta">
          <div><span class="gallery-label">{{ placementLabel(asset.assetId) }}</span><small v-if="itemOwnerLabel(asset.assetId)" class="m-muted gallery-owner">持有人：{{ itemOwnerLabel(asset.assetId) }}</small></div>
          <small class="m-muted m-num">{{ formatBytes(asset.byteLength) }}</small>
        </div>
        <div class="gallery-actions">
          <button v-if="placementFor(asset.assetId)?.targetKind === 'item'" type="button" class="m-btn ghost sm" @click="editItem(asset.assetId)">编辑道具</button>
          <button type="button" class="m-btn ghost sm" @click="$emit('regenerate', regeneratePayload(asset.assetId))">重新生成</button>
          <button type="button" class="m-btn ghost sm danger" @click="remove(asset.assetId)">移除</button>
        </div>
      </article>
    </div>
    <div v-else class="m-empty m-panel">
      <b>还没有保存的图片</b>
      <p>可以在书架生成封面、人物页生成形象、写作或规划页生成场景配图，也可以直接点击右上角生成。</p>
    </div>

    <section class="generation-list" aria-label="生成记录">
      <h3>生成记录</h3>
      <article v-for="record in manifest.generations" :key="record.id" class="m-panel generation-row">
        <div class="generation-info">
          <strong class="generation-prompt">{{ record.prompt }}</strong>
          <small class="m-muted">{{ record.modelName || record.modelId || '未记录模型' }} · {{ formatDate(record.createdAt) }}</small>
          <p v-if="record.error" class="generation-error">{{ record.error }}</p>
        </div>
        <span class="m-tag" :class="record.status === 'completed' ? 'qing' : record.status === 'failed' || record.status === 'refused' ? 'zhu' : 'dai'">
          {{ statusLabel(record.status) }}
        </span>
      </article>
      <p v-if="!manifest.generations.length" class="m-muted">还没有生成记录。</p>
    </section>

    <V3Modal v-model:show="itemEditOpen" title="编辑道具/装备" size="small">
      <div class="m-form-grid">
        <label class="m-field"><span class="m-field-l">名称</span><input v-model="itemEditName" class="m-input" /></label>
        <label class="m-field"><span class="m-field-l">持有人</span><select v-model="itemEditOwner" class="m-input m-select"><option value="">保持原归属</option><option value=":clear">解除归属</option><option v-for="character in novelCharacters" :key="character.id" :value="character.id">{{ character.name }}</option></select></label>
        <V3Field v-if="itemEditOwner" label="归属从何时生效" class="span-2">
          <V3Select v-model:value="ownerChapter" :options="ownerChapters" />
        </V3Field>
        <V3Field v-if="itemEditOwner && ownerChapter" label="粘贴该章中唯一的交接原句" class="span-2">
          <V3Input v-model:value="ownerQuote" />
        </V3Field>
      </div>
      <template #footer><button type="button" class="m-btn" @click="itemEditOpen = false">取消</button><button type="button" class="m-btn zhu" :disabled="!itemEditName.trim()" @click="saveItemEdit">保存</button></template>
    </V3Modal>

    <V3Modal v-model:show="previewOpen" title="图片预览" size="wide">
      <div class="gallery-preview-wrap">
        <img v-if="preview && urls.get(preview.assetId)" :src="urls.get(preview.assetId)" :alt="preview ? placementLabel(preview.assetId) : '图片预览'" class="gallery-preview" />
      </div>
      <template #footer>
        <button type="button" class="m-btn" @click="previewOpen = false">关闭</button>
      </template>
    </V3Modal>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import { useDialog, useMessage } from '@/v3/feedback'
import { getImageBlob, readImageManifest } from '@/services/imageAssetStore'
import { deleteBookImageAsset } from '@/services/imageGenerationFlow'
import type { ImageAssetRef, ImageGenerationRecord, ImagePlacement, ImageProjectManifest } from '@/types/image'
import { useNovelStore } from '@/stores/novel'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import V3Select from '@/v3/components/form/V3Select.vue'
import { transferEquipmentOwner } from './characterEquipmentImages'

defineOptions({ name: 'BookImageGallery' })

const props = withDefaults(defineProps<{ novelId: string; refreshKey?: number }>(), { refreshKey: 0 })
defineEmits<{
  generate: [payload?: { targetKind: ImagePlacement['targetKind'] }]
  regenerate: [payload: { placement?: ImagePlacement; record?: ImageGenerationRecord }]
}>()

const manifest = ref<ImageProjectManifest>({ novelId: props.novelId, assets: [], placements: [], generations: [], updatedAt: '' })
const urls = ref(new Map<string, string>())
const category = ref<'all' | ImagePlacement['targetKind']>('all')
const preview = ref<ImageAssetRef | null>(null)
const previewOpen = computed({ get: () => Boolean(preview.value), set: value => { if (!value) preview.value = null } })
const message = useMessage()
const dialog = useDialog()
let novels: ReturnType<typeof useNovelStore> | undefined
try { novels = useNovelStore() } catch { novels = undefined }

const categories = [
  { key: 'all' as const, label: '全部' },
  { key: 'cover' as const, label: '封面' },
  { key: 'character' as const, label: '人物' },
  { key: 'scene' as const, label: '场景' },
  { key: 'item' as const, label: '道具/装备' },
  { key: 'custom' as const, label: '自定义' },
]

const totalBytes = computed(() => manifest.value.assets.reduce((sum, item) => sum + item.byteLength, 0))
const filtered = computed(() => category.value === 'all'
  ? manifest.value.assets
  : manifest.value.assets.filter(asset => manifest.value.placements.some(item => item.assetId === asset.assetId && item.targetKind === category.value)))

const placementFor = (id: string) => manifest.value.placements.find(item => item.assetId === id)
const recordFor = (id: string) => {
  const placed = placementFor(id)
  if (placed?.sourceVersionId) {
    const matched = manifest.value.generations.find(item => item.id === placed.sourceVersionId)
    if (matched) return matched
  }
  return manifest.value.generations.find(item => item.assetId === id || item.candidateAssetIds?.includes(id))
}
const regeneratePayload = (id: string) => ({ placement: placementFor(id), record: recordFor(id) })

const placementLabel = (id: string) => {
  const item = placementFor(id)
  if (item?.targetKind === 'item') return novels?.getNovel(props.novelId)?.dataPanels.find(panel => panel.id === item.targetId)?.name || item.sourceLabel || '道具/装备'
  return item?.sourceLabel || ({ cover: '作品封面', character: '人物形象', scene: '场景配图', item: '道具/装备', custom: '自定义图片' }[item?.targetKind || 'custom'])
}
const itemOwnerLabel = (id: string) => {
  const placement = placementFor(id)
  if (placement?.targetKind !== 'item') return ''
  const item = novels?.getNovel(props.novelId)?.dataPanels.find(panel => panel.id === placement.targetId)
  const owner = novels?.getNovel(props.novelId)?.dataPanels.find(panel => panel.id === item?.ownerItemId)
  return owner?.name || ''
}
const novelCharacters = computed(() => novels?.getNovel(props.novelId)?.characters || [])
const itemEditOpen = ref(false), itemEditId = ref(''), itemEditName = ref(''), itemEditOwner = ref('')
const ownerChapter = ref(''), ownerQuote = ref('')
const ownerChapters = computed(() => [{ label: '全书设定', value: '' }, ...(novels?.getNovel(props.novelId)?.chapters || [])
  .map(ch => ({ label: '第' + (ch.chapterIndex + 1) + '章 · ' + ch.title, value: ch.id }))])
function editItem(assetId: string) {
  const placement = placementFor(assetId), item = placement && novels?.getNovel(props.novelId)?.dataPanels.find(panel => panel.id === placement.targetId)
  if (!item) return
  itemEditId.value = item.id; itemEditName.value = item.name
  itemEditOwner.value = ownerChapter.value = ownerQuote.value = ''
  itemEditOpen.value = true
}
async function saveItemEdit() {
  const novel = novels?.getNovel(props.novelId), item = novel?.dataPanels.find(panel => panel.id === itemEditId.value)
  if (!novel || !item || !itemEditName.value.trim()) return
  try {
    transferEquipmentOwner(novel, item.id, itemEditOwner.value === ':clear' ? null : itemEditOwner.value || undefined,
      { name: itemEditName.value, chapterId: itemEditOwner.value && ownerChapter.value, quote: ownerQuote.value })
    await novels!.saveNovelNow(props.novelId)
    itemEditOpen.value = false
    await load()
    message.success('道具信息已保存')
  } catch (error) { message.error((error as Error).message || '道具信息保存失败') }
}

const formatBytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
const formatDate = (value: string) => value ? new Date(value).toLocaleString() : '时间未知'
const statusLabel = (value: ImageGenerationRecord['status']) => ({
  completed: '已完成',
  failed: '生成失败',
  refused: '安全拦截',
  cancelled: '已取消',
}[value])

async function load() {
  const prev = urls.value
  const next = new Map<string, string>()
  manifest.value = await readImageManifest(props.novelId)
  for (const asset of manifest.value.assets) {
    const bytes = await getImageBlob(asset.sha256)
    if (bytes) {
      next.set(asset.assetId, URL.createObjectURL(new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: asset.mime })))
    }
  }
  urls.value = next
  prev.forEach(url => URL.revokeObjectURL(url))
}

function remove(assetId: string) {
  dialog.warning({
    title: '移除这张图片？',
    content: '移除后会解除它的封面或人物绑定，并从本书图片存储中清理。',
    positiveText: '移除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await deleteBookImageAsset(props.novelId, assetId)
        if (preview.value?.assetId === assetId) preview.value = null
        await load()
        message.success('图片已移除')
      } catch (error) {
        message.error((error as Error).message || '移除图片失败，请重试。')
      }
    },
  })
}

watch([() => props.novelId, () => props.refreshKey], () => void load(), { immediate: true })
onBeforeUnmount(() => urls.value.forEach(url => URL.revokeObjectURL(url)))
defineExpose({ reload: load })
</script>

<style scoped>
.book-image-gallery {
  display: grid;
  gap: 16px;
}

.gallery-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.gallery-head h2 {
  margin: 0;
  font: 600 18px/1.3 var(--f-serif);
}

.gallery-head p {
  margin: 4px 0 0;
  font-size: 12px;
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 14px;
}

.gallery-card {
  overflow: hidden;
  display: grid;
  grid-template-rows: auto auto auto;
}

.gallery-image {
  display: grid;
  place-items: center;
  padding: 0;
  width: 100%;
  aspect-ratio: 4 / 3;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  overflow: hidden;
  cursor: pointer;
}

.gallery-image img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.gallery-missing {
  font-size: 12px;
}

.gallery-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 4px;
  font-size: 13px;
}

.gallery-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--ink);
}

.gallery-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  padding: 6px 10px 10px;
}

.generation-list {
  display: grid;
  gap: 10px;
}

.generation-list h3 {
  margin: 8px 0 0;
  font: 600 15px/1.4 var(--f-serif);
}

.generation-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
}

.generation-info {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.generation-prompt {
  font-size: 13px;
  color: var(--ink);
  word-break: break-word;
}

.generation-error {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--zhu);
}

.gallery-preview-wrap {
  display: grid;
  place-items: center;
}

.gallery-preview {
  max-width: 100%;
  max-height: 70vh;
  border-radius: var(--r-s);
  object-fit: contain;
}
</style>
