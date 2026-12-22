<template>
  <V3Modal v-model:show="visible" :title="title || titleForTarget" description="先整理画面描述，生成候选图后挑选一张确认使用。" size="wide">
    <div class="image-studio">
      <div v-if="!imageModel" class="m-empty">
        <b>尚未分配图像模型</b>
        <p>请先在「设置 → 模型」中新增图像模型，并在任务分配里指定用于「图片生成」。</p>
        <button type="button" class="m-btn zhu" @click="goSettings">前往设置分配图像模型</button>
      </div>
      <template v-else>
        <div v-if="props.targetKind === 'custom'" class="m-form-grid">
          <V3Field label="目标类型">
            <V3Select v-model:value="selectedTargetKind" :options="[
              { label: '封面', value: 'cover' }, { label: '人物', value: 'character' },
              { label: '场景', value: 'scene' }, { label: '道具/装备', value: 'item' }, { label: '自定义', value: 'custom' },
            ]" :disabled="busy" />
          </V3Field>
        </div>
        <div v-if="effectiveTargetKind === 'item'" class="m-form-grid image-item-fields">
          <V3Field label="道具/武器名称 *"><V3Input v-model:value="itemName" :disabled="busy" placeholder="例如：玄铁短刃" /></V3Field>
          <V3Field label="类型"><V3Select v-model:value="itemCategory" :options="[{ label: '道具', value: '道具' }, { label: '装备', value: '装备' }]" :disabled="busy" /></V3Field>
          <V3Field label="简短描述"><V3Input v-model:value="itemDescription" :disabled="busy" placeholder="材质、形制或用途" /></V3Field>
          <V3Field label="初始归属角色"><V3Select v-model:value="ownerCharacterId" :options="novels?.getNovel(props.novelId)?.characters.map(character => ({ label: character.name, value: character.id })) || []" clearable :disabled="busy" /></V3Field>
        </div>
        <div class="studio-toolbar">
          <div class="m-seg" role="tablist" aria-label="生成方式">
            <button type="button" role="tab" :aria-selected="mode === 'text'" :class="{ on: mode === 'text' }" :disabled="busy" @click="mode = 'text'">文生图</button>
            <button type="button" role="tab" :aria-selected="mode === 'edit'" :class="{ on: mode === 'edit' }" :disabled="busy" @click="mode = 'edit'">图生图</button>
          </div>
          <span class="m-muted studio-model">当前模型：{{ imageModel.name || imageModel.modelName }}</span>
        </div>

        <div v-if="mode === 'edit'" class="m-panel image-reference">
          <V3Field label="参考图（支持 PNG / JPG / WebP）">
            <div class="reference-row">
              <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" :disabled="busy" aria-label="选择参考图" @change="onReferenceChange" />
              <button v-if="referenceUrl" type="button" class="m-btn sm ghost" :disabled="busy" @click="clearReference">移除参考图</button>
            </div>
          </V3Field>
          <img v-if="referenceUrl" :src="referenceUrl" alt="参考图预览" class="reference-preview" />
        </div>

        <V3Field label="画面描述">
          <V3Input
            v-model:value="prompt"
            type="textarea"
            :rows="6"
            :maxlength="10000"
            show-count
            :disabled="busy"
            placeholder="描述构图、人物、光影与氛围，也可以直接点击下方「AI 整理画面描述」自动起稿。"
          />
        </V3Field>

        <div class="m-form-grid">
          <V3Field label="画面尺寸">
            <V3Select v-model:value="size" :options="sizeOptions" :disabled="busy" />
          </V3Field>
          <V3Field label="候选张数">
            <V3Select v-model:value="count" :options="countOptions" :disabled="busy" />
          </V3Field>
        </div>

        <p class="m-muted studio-tip">提示：AI 生成的图片可能存在细微偏差，封面文字建议留白由导出排版统一叠加，避免直接让模型画字。</p>

        <div v-if="busy" class="m-panel image-progress" role="status" aria-live="polite">
          <span>{{ busyLabel }}</span>
          <button type="button" class="m-btn sm ghost" @click="stop">停止</button>
        </div>

        <div v-if="candidateUrls.length" class="candidate-section">
          <div class="candidate-head">
            <strong>候选图片（{{ candidateUrls.length }} 张）</strong>
            <span class="m-muted">点选一张后确认保存</span>
          </div>
          <div class="candidate-grid" aria-label="生成候选图列表">
            <button
              v-for="(item, index) in candidateUrls"
              :key="item.url"
              type="button"
              class="candidate"
              :class="{ on: selectedIndex === index }"
              :aria-pressed="selectedIndex === index"
              :aria-label="`候选图 ${index + 1}`"
              @click="selectedIndex = index"
            >
              <img :src="item.url" :alt="`候选图 ${index + 1}`" />
              <span v-if="selectedIndex === index" class="candidate-badge">已选中</span>
            </button>
          </div>
        </div>
      </template>
    </div>
    <template #footer>
      <button type="button" class="m-btn" :disabled="busy || confirming" @click="visible = false">关闭</button>
      <button v-if="imageModel && !candidateUrls.length" type="button" class="m-btn" :disabled="busy" @click="organize">AI 整理画面描述</button>
      <button v-if="imageModel && !candidateUrls.length" type="button" class="m-btn zhu" :disabled="busy || !prompt.trim()" @click="generate">开始生成</button>
      <template v-else-if="imageModel">
        <button type="button" class="m-btn" :disabled="busy || confirming" @click="regenerate">重新生成</button>
        <button type="button" class="m-btn zhu" :disabled="busy || confirming || selectedIndex < 0" @click="confirm">{{ confirming ? '保存中…' : confirmLabel }}</button>
      </template>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import V3Modal from './V3Modal.vue'
import V3Field from './form/V3Field.vue'
import V3Input from './form/V3Input.vue'
import V3Select from './form/V3Select.vue'
import { useConfigStore } from '@/stores/config'
import { useMessage } from '@/v3/feedback'
import { assertImageBytes } from '@/services/imageSecurity'
import {
  draftImagePromptWithAi,
  runBookImageGeneration,
  confirmCoverImage,
  confirmCharacterImage,
  confirmSceneImage,
  confirmCustomImage,
  confirmItemImage,
  type ImagePromptContext,
} from '@/services/imageGenerationFlow'
import { useNovelStore } from '@/stores/novel'
import { ensureEquipmentItemPanel } from '@/v3/codex/characterEquipmentImages'

defineOptions({ name: 'ImageStudioModal' })

const props = withDefaults(defineProps<{
  show: boolean
  novelId: string
  targetKind: 'cover' | 'character' | 'scene' | 'item' | 'custom'
  targetId?: string
  title?: string
  initialPrompt?: string
  sourceLabel?: string
  chapterId?: string
  excerpt?: string
  itemName?: string
  itemDescription?: string
  ownerCharacterId?: string
  itemCategory?: '装备' | '道具'
  draftContext?: ImagePromptContext
}>(), {
  targetId: '',
  title: '',
  initialPrompt: '',
  sourceLabel: '',
  chapterId: '',
  excerpt: '',
  itemName: '',
  itemDescription: '',
  ownerCharacterId: '',
  itemCategory: '道具',
  draftContext: undefined,
})

const emit = defineEmits<{
  'update:show': [boolean]
  confirmed: [assetId: string]
  generated: [unknown]
}>()

const visible = computed({ get: () => props.show, set: value => emit('update:show', value) })
const config = useConfigStore()
const router = useRouter()
let novels: ReturnType<typeof useNovelStore> | undefined
try { novels = useNovelStore() } catch { novels = undefined }
const message = useMessage()
const imageModel = computed(() => {
  const model = config.getModelForTask('image')
  return model?.kind === 'image' ? model : null
})

const mode = ref<'text' | 'edit'>('text')
const prompt = ref('')
const size = ref('1024x1024')
const count = ref<number>(1)
const fileInput = ref<HTMLInputElement | null>(null)
const referenceBytes = ref<Uint8Array>()
const referenceUrl = ref('')
const busy = ref(false)
const busyLabel = ref('正在生成图片，请稍候…')
const confirming = ref(false)
const selectedIndex = ref(-1)
const lastRecordId = ref<string | undefined>()
const candidateUrls = ref<Array<{ url: string; assetId: string }>>([])
const candidateAssets = ref<Array<{ assetId: string }>>([])
const selectedTargetKind = ref<'cover' | 'character' | 'scene' | 'item' | 'custom'>('custom')
const itemName = ref('')
const itemDescription = ref('')
const ownerCharacterId = ref('')
const itemCategory = ref<'装备' | '道具'>('道具')
let controller: AbortController | undefined

const effectiveTargetKind = computed(() => props.targetKind === 'custom' ? selectedTargetKind.value : props.targetKind)
const currentItemName = computed(() => itemName.value.trim() || props.itemName.trim() || props.sourceLabel.trim())

const sizeOptions = [
  { label: '方图 1024×1024', value: '1024x1024' },
  { label: '竖版封面 1024×1536', value: '1024x1536' },
  { label: '横版场景 1536×1024', value: '1536x1024' },
]
const countOptions = [1, 2, 3, 4].map(value => ({ label: `${value} 张`, value }))

const titleForTarget = computed(() => ({
  cover: '生成作品封面',
  character: '生成人物形象',
  scene: '生成场景配图',
  item: '生成道具/装备设定图',
  custom: '生成作品图片',
})[effectiveTargetKind.value])

const confirmLabel = computed(() => ({
  cover: '设为本书封面',
  character: '设为人物形象并更新头像',
  scene: '保存为场景配图',
  item: '保存道具/装备图片',
  custom: '保存到本书图片',
})[effectiveTargetKind.value])

function toBlob(bytes: Uint8Array, mime: string) {
  return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: mime })
}

function revokeCandidates() {
  candidateUrls.value.forEach(item => URL.revokeObjectURL(item.url))
  candidateUrls.value = []
  candidateAssets.value = []
  selectedIndex.value = -1
  lastRecordId.value = undefined
}

function clearReference() {
  if (referenceUrl.value) URL.revokeObjectURL(referenceUrl.value)
  referenceUrl.value = ''
  referenceBytes.value = undefined
  if (fileInput.value) fileInput.value.value = ''
}

function reset() {
  revokeCandidates()
  clearReference()
  mode.value = 'text'
  prompt.value = props.initialPrompt || ''
  selectedTargetKind.value = props.targetKind === 'custom' ? 'custom' : props.targetKind
  itemName.value = props.itemName || (props.targetKind === 'item' ? props.sourceLabel : '')
  itemDescription.value = props.itemDescription || ''
  ownerCharacterId.value = props.ownerCharacterId || ''
  itemCategory.value = props.itemCategory || '道具'
  size.value = effectiveTargetKind.value === 'cover' ? '1024x1536' : effectiveTargetKind.value === 'scene' ? '1536x1024' : '1024x1024'
  count.value = 1
  busy.value = false
  confirming.value = false
}

watch(() => props.show, show => {
  if (show) reset()
  else {
    controller?.abort()
    controller = undefined
    revokeCandidates()
  }
}, { immediate: true })

async function onReferenceChange(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  try {
    const checked = assertImageBytes(new Uint8Array(await file.arrayBuffer()))
    clearReference()
    referenceBytes.value = checked.bytes
    referenceUrl.value = URL.createObjectURL(toBlob(checked.bytes, checked.mime))
  } catch (error) {
    message.error((error as Error).message)
  }
}

function goSettings() {
  visible.value = false
  void router.push('/settings')
}

async function organize() {
  busy.value = true
  busyLabel.value = '正在整理画面描述…'
  controller = new AbortController()
  try {
    prompt.value = await draftImagePromptWithAi({
      ...props.draftContext,
      targetKind: effectiveTargetKind.value,
      novel: props.draftContext?.novel,
      character: props.draftContext?.character,
      chapter: props.draftContext?.chapter,
      selectedText: props.draftContext?.selectedText || props.excerpt,
      excerpt: props.excerpt || props.draftContext?.excerpt,
      sourceLabel: props.sourceLabel || props.draftContext?.sourceLabel,
      itemName: currentItemName.value,
      itemDescription: itemDescription.value,
    }, controller.signal)
  } catch (error) {
    message.error((error as Error).message)
  } finally {
    busy.value = false
    controller = undefined
  }
}

async function generate() {
  if (!prompt.value.trim()) {
    message.warning('请先填写画面描述，或点击「AI 整理画面描述」。')
    return
  }
  if (mode.value === 'edit' && !referenceBytes.value) {
    message.warning('图生图模式请先选择一张参考图。')
    return
  }
  if (effectiveTargetKind.value === 'item' && !currentItemName.value) {
    message.warning('请先填写道具或装备名称')
    return
  }
  busy.value = true
  busyLabel.value = '正在生成图片，请稍候…'
  controller = new AbortController()
  try {
    const result = await runBookImageGeneration({
      novelId: props.novelId,
      targetKind: effectiveTargetKind.value,
      targetId: props.targetId || (effectiveTargetKind.value === 'item' ? `item-preview-${props.novelId}` : props.novelId),
      prompt: prompt.value.trim(),
      size: size.value,
      count: count.value,
      referenceImage: mode.value === 'edit' ? referenceBytes.value : undefined,
      sourceLabel: currentItemName.value || props.sourceLabel,
      chapterId: props.chapterId,
      excerpt: props.excerpt,
      signal: controller.signal,
    })
    revokeCandidates()
    lastRecordId.value = result.record.id
    candidateAssets.value = result.assets
    candidateUrls.value = result.assets.map(item => ({
      assetId: item.assetId,
      url: URL.createObjectURL(toBlob(item.bytes, item.mime)),
    }))
    selectedIndex.value = candidateUrls.value.length ? 0 : -1
    emit('generated', result)
  } catch (error) {
    message.error((error as Error).message)
  } finally {
    busy.value = false
    controller = undefined
  }
}

function stop() {
  controller?.abort()
}

async function regenerate() {
  revokeCandidates()
  await generate()
}

async function confirm() {
  const asset = candidateAssets.value[selectedIndex.value]
  if (!asset || confirming.value) return
  confirming.value = true
  try {
    if (effectiveTargetKind.value === 'cover') {
      await confirmCoverImage(props.novelId, asset.assetId, lastRecordId.value)
    } else if (effectiveTargetKind.value === 'character') {
      await confirmCharacterImage(props.novelId, props.targetId || '', asset.assetId, lastRecordId.value)
    } else if (effectiveTargetKind.value === 'scene') {
      await confirmSceneImage(props.novelId, props.targetId || props.novelId, asset.assetId, {
        chapterId: props.chapterId,
        excerpt: props.excerpt,
        sourceLabel: props.sourceLabel,
        recordId: lastRecordId.value,
      })
    } else if (effectiveTargetKind.value === 'item') {
      const novel = novels?.getNovel(props.novelId)
      if (!novel) throw new Error('作品不存在，无法保存道具图片')
      const existing = props.targetId ? novel.dataPanels.find(item => item.id === props.targetId && (item.category === '道具' || item.category === '装备')) : undefined
      const item = existing || ensureEquipmentItemPanel(novel, {
        name: currentItemName.value,
        description: itemDescription.value,
        category: itemCategory.value,
        ownerCharacterId: ownerCharacterId.value || null,
      })
      if (!existing) await novels?.saveNovelNow(props.novelId)
      await confirmItemImage(props.novelId, item.id, asset.assetId, item.name, lastRecordId.value)
    } else {
      await confirmCustomImage(props.novelId, asset.assetId, props.sourceLabel)
    }
    message.success('图片已保存并应用')
    emit('confirmed', asset.assetId)
    visible.value = false
  } catch (error) {
    message.error((error as Error).message)
  } finally {
    confirming.value = false
  }
}

onBeforeUnmount(() => {
  controller?.abort()
  clearReference()
  revokeCandidates()
})
</script>

<style scoped>
.image-studio {
  display: grid;
  gap: 14px;
}

.studio-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.studio-model {
  font-size: 12px;
}

.image-reference {
  padding: 12px 14px;
  display: grid;
  gap: 10px;
}

.reference-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.reference-preview {
  display: block;
  max-width: 180px;
  max-height: 180px;
  border-radius: var(--r-s);
  border: 1px solid var(--line);
  object-fit: cover;
}

.studio-tip {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
}

.image-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  background: var(--panel);
  font-size: 13px;
  color: var(--ink-2);
}

.candidate-section {
  display: grid;
  gap: 10px;
}

.candidate-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}

.candidate-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px;
}

.candidate {
  position: relative;
  padding: 0;
  border: 2px solid var(--line);
  border-radius: var(--r-m);
  background: var(--panel);
  overflow: hidden;
  cursor: pointer;
  transition: border-color var(--motion-fast), box-shadow var(--motion-fast);
}

.candidate:hover {
  border-color: var(--ink-3);
}

.candidate.on {
  border-color: var(--zhu);
  box-shadow: 0 0 0 3px var(--zhu-soft);
}

.candidate img {
  display: block;
  width: 100%;
  aspect-ratio: 1 / 1;
  object-fit: cover;
}

.candidate-badge {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 8px;
  border-radius: var(--r-s);
  background: var(--zhu-solid);
  color: var(--on-solid);
  font-size: 12px;
  font-weight: 600;
}
</style>
