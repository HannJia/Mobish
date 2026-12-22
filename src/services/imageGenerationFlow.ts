import { useConfigStore, type ModelConfig } from '@/stores/config'
import { useNovelStore } from '@/stores/novel'
import type { Character, Chapter, Novel } from '@/types/novel'
import type { ImageGenerationRecord, ImagePlacement } from '@/types/image'
import { callAI } from './ai'
import { editImages, generateImages, type GeneratedImage } from './aiImage'
import {
  normalizeImageBytes,
  readImageManifest,
  saveImageAsset,
  bindImagePlacement,
  unbindImagePlacement,
  writeImageGeneration,
  getImageBlob,
  deleteImageAsset,
} from './imageAssetStore'
import { squareAvatar } from '@/utils/squareAvatar'

export type ImageTargetKind = ImagePlacement['targetKind']

export interface ImagePromptContext {
  targetKind: ImageTargetKind
  novel?: Partial<Novel>
  character?: Partial<Character>
  chapter?: Partial<Chapter>
  selectedText?: string
  excerpt?: string
  sourceLabel?: string
  sceneNotes?: string
  targetLabel?: string
  itemName?: string
  itemDescription?: string
  [key: string]: unknown
}

export interface ImageGenerationOptions {
  novelId: string
  targetKind: ImageTargetKind
  targetId: string
  prompt: string
  size?: string
  count?: number
  referenceImage?: Uint8Array | ArrayBuffer | Blob
  sourceLabel?: string
  chapterId?: string
  excerpt?: string
  signal?: AbortSignal
}

export interface ImageGenerationFlowResult {
  record: ImageGenerationRecord
  assets: Array<{ assetId: string; bytes: Uint8Array; mime: GeneratedImage['mime']; width?: number; height?: number }>
}

const now = () => new Date().toISOString()
const clean = (value: unknown, max = 4000) => typeof value === 'string' ? value.trim().slice(0, max) : ''

function valueOf(value: unknown): string {
  if (Array.isArray(value)) return value.filter(Boolean).join('、')
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}：${valueOf(item)}`)
      .filter(item => item.length > 2)
      .join('；')
  }
  return clean(value, 1200)
}

/** 仅摘取生成画面所需的轻量元数据，避免序列化整本小说章节正文。 */
function pickPromptSource(context: ImagePromptContext): string {
  const novel = context.novel || {}
  const character = context.character || {}
  const chapter = context.chapter || {}
  if (context.targetKind === 'item') {
    return [
      `道具/装备名称：${clean(context.itemName || context.sourceLabel, 120)}`,
      context.itemDescription ? `简述：${clean(context.itemDescription, 600)}` : '',
      novel.title ? `作品：${clean(novel.title, 80)}` : '',
      novel.genreLabel || novel.genre ? `题材：${clean(novel.genreLabel || novel.genre, 100)}` : '',
    ].filter(Boolean).join('\n')
  }
  if (context.targetKind === 'scene') {
    const lines = [
      novel.title ? `作品：《${clean(novel.title, 80)}》` : '',
      novel.genreLabel || novel.genre ? `题材：${clean(novel.genreLabel || novel.genre, 100)}` : '',
      chapter.title || context.sourceLabel ? `章节：${clean(chapter.title || context.sourceLabel, 120)}` : '',
      clean(context.selectedText || context.excerpt, 1500) ? `选区正文（最多保留 1500 字）：${clean(context.selectedText || context.excerpt, 1500)}` : '',
      clean(context.sceneNotes, 500) ? `场景笔记：${clean(context.sceneNotes, 500)}` : '',
    ]
    return lines.filter(Boolean).join('\n')
  }
  const summary: Record<string, unknown> = {
    novel: {
      title: clean(novel.title, 80),
      genre: clean(novel.genreLabel || novel.genre, 100),
      synopsis: clean(novel.synopsis, 1200),
      outline: clean(novel.outline, 1600),
      worldBuilding: novel.settings?.worldBuilding,
      coreConflict: novel.settings?.coreConflict,
    },
  }
  if (context.targetKind === 'character') {
    summary.character = {
      name: clean(character.name, 80),
      gender: clean(character.gender, 40),
      identity: clean(character.identity, 200),
      faction: clean(character.faction, 120),
      status: clean(character.status, 120),
      appearance: clean((character as Record<string, unknown>).appearance, 600),
      personality: valueOf((character as Record<string, unknown>).personality),
      description: clean(character.description, 1200),
      customFields: character.customFields,
    }
  } else if (chapter.title || chapter.summary) {
    summary.chapter = {
      title: clean(chapter.title, 120),
      summary: clean(chapter.summary, 1200),
    }
  }
  return JSON.stringify(summary, null, 2).slice(0, 7000)
}

export function buildFallbackImagePrompt(context: ImagePromptContext): string {
  const novel = context.novel || {}
  const character = context.character || {}
  const chapter = context.chapter || {}
  const target = context.targetKind === 'cover'
    ? '作品封面'
    : context.targetKind === 'character'
      ? '人物形象'
      : context.targetKind === 'scene'
        ? '场景配图'
        : context.targetKind === 'item'
          ? '道具或装备设定图'
        : '作品图片'
  const pieces = [
    `为${target}创作一幅契合小说世界观的画面。`,
    novel.title ? `作品名为《${clean(novel.title, 80)}》。` : '',
    novel.genreLabel || novel.genre ? `题材：${clean(novel.genreLabel || novel.genre, 100)}。` : '',
    novel.synopsis ? `简介：${clean(novel.synopsis, 700)}。` : '',
    novel.outline ? `总纲摘要：${clean(novel.outline, 900)}。` : '',
    context.targetKind === 'character'
      ? `人物：${valueOf(character.name)}。${[valueOf(character.identity), valueOf(character.description)].filter(Boolean).join('；')}`
      : '',
    context.targetKind === 'scene'
      ? `章节：${clean(chapter.title || context.sourceLabel, 120)}。正文片段：${clean(context.selectedText || context.excerpt, 1500)}。${clean(context.sceneNotes, 500)}`
      : '',
    context.targetKind === 'item'
      ? `道具/装备名称：${clean(context.itemName || context.sourceLabel, 120)}。简述：${clean(context.itemDescription, 700)}。请表现独立物品设定图，不出现人物持有动作。`
      : '',
    '画面中不要生成任何文字、书名、签名或水印。',
  ]
  return pieces.filter(Boolean).join('\n')
}

export async function draftImagePromptWithAi(context: ImagePromptContext, signal?: AbortSignal): Promise<string> {
  const fallback = buildFallbackImagePrompt(context)
  const config = useConfigStore()
  const model = config.getModelForTask('writing') || config.getModelForTask('chat')
  if (!model) return fallback
  const source = pickPromptSource(context)
  try {
    const result = await callAI({
      model,
      taskName: '图片画面描述整理',
      messages: [
        { role: 'system', content: '你负责把小说资料整理成可直接用于图片生成的中文画面描述。只输出画面描述本身，不要解释。画面中绝不能出现文字、书名、签名或水印。' },
        { role: 'user', content: `${fallback}\n\n可用资料：\n${source}` },
      ],
      signal,
      maxTokens: Math.min(model.maxTokens || 1200, 1800),
      disableThinking: true,
    })
    const text = clean(result.content, 5000).replace(/^```(?:text|markdown)?\s*/i, '').replace(/```$/g, '').trim()
    return text || fallback
  } catch (error) {
    if (signal?.aborted) throw error
    return fallback
  }
}

function isAbort(error: unknown) {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError')
    || /abort|取消|已停止/i.test(String((error as Error)?.message || error))
}
function isRefusal(error: unknown) {
  return /safety|moderation|unsafe|policy|拒绝|安全策略|敏感/i.test(String((error as Error)?.message || error))
}
function errorText(error: unknown) {
  return clean((error as Error)?.message || error, 500) || '图片生成失败，请稍后重试。'
}
function imageModel(): ModelConfig {
  const model = useConfigStore().getModelForTask('image')
  if (!model || model.kind !== 'image') throw new Error('请先在设置中配置并分配图像模型。')
  return model
}

export async function runBookImageGeneration(options: ImageGenerationOptions): Promise<ImageGenerationFlowResult> {
  const model = imageModel()
  const count = Math.max(1, Math.min(4, Math.floor(options.count || 1)))
  const started = now()
  try {
    const response = options.referenceImage
      ? await editImages(model, { image: options.referenceImage, prompt: options.prompt, n: count, size: options.size }, { signal: options.signal })
      : await generateImages(model, { prompt: options.prompt, n: count, size: options.size }, { signal: options.signal })
    const normalized = await Promise.all(response.images.map(image => normalizeImageBytes(image.bytes)))
    const saved: ImageGenerationFlowResult['assets'] = []
    for (const item of normalized) {
      const ref = await saveImageAsset(options.novelId, item.bytes, { width: item.width, height: item.height })
      saved.push({ assetId: ref.assetId, bytes: item.bytes, mime: item.mime, width: item.width, height: item.height })
    }
    const record: ImageGenerationRecord = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      targetKind: options.targetKind,
      targetId: options.targetId,
      modelId: model.id,
      modelName: model.name || model.modelName,
      prompt: options.prompt,
      revisedPrompt: response.images.find(item => item.revisedPrompt)?.revisedPrompt,
      candidateAssetIds: saved.map(item => item.assetId),
      assetId: saved[0]?.assetId,
      status: 'completed',
      createdAt: started,
      updatedAt: now(),
    }
    await writeImageGeneration(options.novelId, record)
    return { record, assets: saved }
  } catch (error) {
    const status: ImageGenerationRecord['status'] = isAbort(error) ? 'cancelled' : isRefusal(error) ? 'refused' : 'failed'
    const record: ImageGenerationRecord = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      targetKind: options.targetKind,
      targetId: options.targetId,
      modelId: model.id,
      modelName: model.name || model.modelName,
      prompt: options.prompt,
      status,
      error: errorText(error),
      createdAt: started,
      updatedAt: now(),
    }
    await writeImageGeneration(options.novelId, record)
    throw Object.assign(error instanceof Error ? error : new Error(record.error), { imageGenerationRecord: record })
  }
}

function placement(targetKind: ImageTargetKind, targetId: string, assetId: string, meta: Partial<ImagePlacement> = {}): ImagePlacement {
  const timestamp = now()
  return { targetKind, targetId, assetId, createdAt: timestamp, updatedAt: timestamp, ...meta }
}

export async function confirmCoverImage(novelId: string, assetId: string, recordId?: string) {
  await bindImagePlacement(novelId, placement('cover', novelId, assetId, recordId ? { sourceVersionId: recordId } : {}))
  const store = useNovelStore()
  store.setCoverAsset(novelId, assetId)
  await store.saveNovelNow?.(novelId)
}

export async function removeCoverImage(novelId: string) {
  await unbindImagePlacement(novelId, 'cover', novelId)
  const store = useNovelStore()
  store.setCoverAsset(novelId, undefined)
  await store.saveNovelNow?.(novelId)
}

export async function confirmCharacterImage(novelId: string, characterId: string, assetId: string, recordId?: string) {
  const manifest = await readImageManifest(novelId)
  const asset = manifest.assets.find(item => item.assetId === assetId)
  if (!asset) throw new Error('找不到这张图片，请重新生成。')
  const bytes = await getImageBlob(asset.sha256)
  if (!bytes) throw new Error('找不到这张图片，请重新生成。')
  const avatarImage = await squareAvatar(new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: asset.mime }))
  await bindImagePlacement(novelId, placement('character', characterId, assetId, recordId ? { sourceVersionId: recordId } : {}))
  await useNovelStore().updateCharacter(novelId, characterId, { avatarImage })
}

export async function removeCharacterImage(novelId: string, characterId: string) {
  await unbindImagePlacement(novelId, 'character', characterId)
  await useNovelStore().updateCharacter(novelId, characterId, { avatarImage: undefined })
}

export async function confirmSceneImage(novelId: string, targetId: string, assetId: string, meta: Pick<ImagePlacement, 'chapterId' | 'excerpt' | 'sourceLabel'> & { recordId?: string }) {
  await bindImagePlacement(novelId, placement('scene', targetId, assetId, {
    chapterId: meta.chapterId,
    excerpt: clean(meta.excerpt, 1500),
    sourceLabel: meta.sourceLabel,
    ...(meta.recordId ? { sourceVersionId: meta.recordId } : {}),
  }))
}

export async function confirmItemImage(novelId: string, itemPanelId: string, assetId: string, sourceLabel?: string, recordId?: string) {
  await bindImagePlacement(novelId, placement('item', itemPanelId, assetId, {
    sourceLabel: clean(sourceLabel, 120),
    ...(recordId ? { sourceVersionId: recordId } : {}),
  }))
}

export async function confirmCustomImage(novelId: string, assetId: string, label?: string) {
  const targetId = `custom-${assetId}`
  await bindImagePlacement(novelId, placement('custom', targetId, assetId, { sourceLabel: clean(label, 120) || '自定义图片' }))
}

/** 删除本书图片，同时解除已绑定的封面或人物头像引用，避免出现悬空封面。 */
export async function deleteBookImageAsset(novelId: string, assetId: string) {
  const manifest = await readImageManifest(novelId)
  const boundPlacements = manifest.placements.filter(item => item.assetId === assetId)
  const store = useNovelStore()
  const novel = store.getNovel?.(novelId)
  if (novel?.coverAssetId === assetId || boundPlacements.some(item => item.targetKind === 'cover')) {
    store.setCoverAsset(novelId, undefined)
    await store.saveNovelNow?.(novelId)
  }
  for (const item of boundPlacements) {
    if (item.targetKind === 'character' && item.targetId) {
      await store.updateCharacter(novelId, item.targetId, { avatarImage: undefined })
    }
  }
  await deleteImageAsset(novelId, assetId)
}
