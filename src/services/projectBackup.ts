import type { ChapterRevision, Novel } from '@/types/novel'
import type { KnowledgeBase } from '@/stores/knowledge'
import { validateProjectBackup } from './projectBackupValidation'
import type { InspirationSession } from './inspirationSessions'
import type { ReconstructionWorkspaceSnapshot } from '@/types/reconstruction'
import JSZip from 'jszip'
import { detectImageMime } from './imageSecurity'
import { getImageBlob, readImageManifest } from './imageAssetStore'
import type { ImageProjectManifest } from '@/types/image'

export const MAX_PROJECT_BACKUP_BYTES = 256 * 1024 * 1024

export interface ProjectWorkspaceSnapshot extends ReconstructionWorkspaceSnapshot {
  novelId: string
  chapterReviews: NonNullable<ReconstructionWorkspaceSnapshot['chapterReviews']>
  aiRuns: NonNullable<ReconstructionWorkspaceSnapshot['aiRuns']>
}

export interface ProjectBackup {
  format: 'ai-novel-writer-backup'
  version: 3
  exportedAt: string
  novels: Novel[]
  knowledgeBases: KnowledgeBase[]
  chapterRevisions: ChapterRevision[]
  inspirationSessions: InspirationSession[]
  reconstructionWorkspaces: ProjectWorkspaceSnapshot[]
}

export type ProjectSnapshotInput = Pick<ProjectBackup, 'novels' | 'knowledgeBases' | 'chapterRevisions' | 'inspirationSessions' | 'reconstructionWorkspaces'>

// Callers must explicitly supply every collection; an omitted workspace must
// never masquerade as a complete backup of a V3 novel.
export function createProjectBackup(input: ProjectSnapshotInput): ProjectBackup {
  return {
    format: 'ai-novel-writer-backup',
    version: 3,
    exportedAt: new Date().toISOString(),
    novels: JSON.parse(JSON.stringify(input.novels)),
    knowledgeBases: JSON.parse(JSON.stringify(input.knowledgeBases)),
    chapterRevisions: JSON.parse(JSON.stringify(input.chapterRevisions)),
    inspirationSessions: JSON.parse(JSON.stringify(input.inspirationSessions)),
    reconstructionWorkspaces: JSON.parse(JSON.stringify(input.reconstructionWorkspaces)),
  }
}

export function parseProjectBackup(raw: string): ProjectBackup {
  if (raw.length > MAX_PROJECT_BACKUP_BYTES || new Blob([raw]).size > MAX_PROJECT_BACKUP_BYTES) throw new Error('备份文件超过 256 MB 安全上限')
  const value = JSON.parse(raw) as Partial<ProjectBackup>
  if (!value || value.format !== 'ai-novel-writer-backup' || value.version !== 3 || !Array.isArray(value.novels) || !Array.isArray(value.knowledgeBases)) {
    throw new Error('这个备份文件来自不支持的旧版本或不完整，无法导入。')
  }
  validateProjectBackup(value)
  return value as ProjectBackup
}

export function downloadProjectBackup(backup: ProjectBackup, filename = 'mobish-backup.json') {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

const imageExt = (mime: string) => mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'webp'
async function sha256Hex(bytes: Uint8Array) { const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer); return [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('') }
function validateManifest(manifest: unknown, novelIds: Set<string>): asserts manifest is ImageProjectManifest {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('图片清单结构无效')
  const m = manifest as ImageProjectManifest
  if (!novelIds.has(m.novelId) || !Array.isArray(m.assets) || !Array.isArray(m.placements) || !Array.isArray(m.generations)) throw new Error('图片清单所属作品无效')
  if (m.assets.length > 1000 || m.assets.some(a => !a || !/^[0-9a-f]{64}$/.test(a.sha256) || !/^[\w-]{1,200}$/.test(a.assetId) || !['image/png', 'image/jpeg', 'image/webp'].includes(a.mime) || !Number.isInteger(a.byteLength) || a.byteLength < 1 || a.byteLength > 4 * 1024 * 1024)) throw new Error('图片资源清单无效')
  const ids = new Set(m.assets.map(a => a.assetId)); if (ids.size !== m.assets.length || m.assets.reduce((n, a) => n + a.byteLength, 0) > 40 * 1024 * 1024) throw new Error('单书图片资源超过 40 MiB 上限')
  for (const p of m.placements) if (!p || !ids.has(p.assetId) || !['cover', 'character', 'scene', 'item', 'custom'].includes(p.targetKind)) throw new Error('图片绑定关系无效')
  for (const g of m.generations) {
    if (!g || !['completed', 'failed', 'refused', 'cancelled'].includes(g.status) || (g.assetId !== undefined && !ids.has(g.assetId))) throw new Error('图片生成记录无效')
    if (g.candidateAssetIds !== undefined && (!Array.isArray(g.candidateAssetIds) || g.candidateAssetIds.some(cid => !ids.has(cid)))) throw new Error('图片候选引用无效')
  }
}
export async function createProjectBackupFile(backup: ProjectBackup): Promise<{ blob: Blob; filename: string }> {
  const manifests: ImageProjectManifest[] = []
  for (const novel of backup.novels) { const manifest = await readImageManifest(novel.id); if (manifest.assets.length) manifests.push(manifest) }
  if (!manifests.length) return { blob: new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' }), filename: 'mobish-backup.json' }
  const zip = new JSZip(); zip.file('backup.json', JSON.stringify(backup, null, 2)); const included: Record<string, ImageProjectManifest> = {}
  for (const manifest of manifests) {
    const referenced = new Set([
      ...manifest.placements.map(placement => placement.assetId),
      ...manifest.generations.flatMap(generation => [
        ...(generation.assetId ? [generation.assetId] : []),
        ...(generation.candidateAssetIds || []),
      ]),
    ])
    const assets = manifest.assets.filter(asset => referenced.has(asset.assetId))
    included[manifest.novelId] = { ...manifest, assets, placements: manifest.placements.filter(placement => referenced.has(placement.assetId)), generations: manifest.generations.filter(generation => !generation.assetId || referenced.has(generation.assetId)) }
  }
  const packedManifests = Object.values(included).filter(manifest => manifest.assets.length)
  if (!packedManifests.length) return { blob: new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' }), filename: 'mobish-backup.json' }
  zip.file('images/manifests.json', JSON.stringify(packedManifests, null, 2))
  for (const manifest of packedManifests) for (const asset of manifest.assets) { const bytes = await getImageBlob(asset.sha256); if (!bytes) throw new Error(`图片资源 ${asset.sha256} 缺失`); zip.file(`images/blobs/${asset.sha256}.${imageExt(asset.mime)}`, bytes) }
  return { blob: await zip.generateAsync({ type: 'blob' }), filename: 'mobish-backup.zip' }
}
export interface ParsedImageBackup { backup: ProjectBackup; manifests: ImageProjectManifest[]; blobs: Array<{ sha256: string; bytes: Uint8Array; mime: string }> }
export async function parseProjectBackupFile(file: Blob): Promise<ParsedImageBackup> {
  if (file.size > MAX_PROJECT_BACKUP_BYTES) throw new Error('备份文件超过 256 MB 安全上限')
  const name = (file as File).name || ''
  if (!name.toLowerCase().endsWith('.zip')) return { backup: parseProjectBackup(await file.text()), manifests: [], blobs: [] }
  const zip = await JSZip.loadAsync(await file.arrayBuffer()); const backupEntry = zip.file('backup.json'); const manifestEntry = zip.file('images/manifests.json')
  if (!backupEntry || !manifestEntry) throw new Error('图片备份包缺少必要文件')
  const backup = parseProjectBackup(await backupEntry.async('string')); const novelIds = new Set(backup.novels.map(n => n.id)); const manifestsRaw = JSON.parse(await manifestEntry.async('string'))
  if (!Array.isArray(manifestsRaw)) throw new Error('图片清单结构无效'); manifestsRaw.forEach(m => validateManifest(m, novelIds))
  const manifests = manifestsRaw.filter((m: ImageProjectManifest) => m.assets.length); const blobs: Array<{ sha256: string; bytes: Uint8Array; mime: string }> = []; const refs = new Set<string>()
  for (const m of manifests) for (const a of m.assets) { if (refs.has(a.sha256)) continue; refs.add(a.sha256); const entries = Object.keys(zip.files).filter(n => n.startsWith(`images/blobs/${a.sha256}.`)); if (entries.length !== 1) throw new Error(`图片资源 ${a.sha256} 缺失或重复`); const bytes = await zip.file(entries[0])!.async('uint8array'); if (bytes.length !== a.byteLength || await sha256Hex(bytes) !== a.sha256 || detectImageMime(bytes) !== a.mime) throw new Error(`图片资源 ${a.sha256} 校验失败`); blobs.push({ sha256: a.sha256, bytes, mime: a.mime }) }
  for (const path of Object.keys(zip.files)) if (path.startsWith('images/blobs/') && path !== 'images/blobs/' && !refs.has(path.split('/').pop()!.split('.')[0])) throw new Error('图片备份包包含未声明的图片资源')
  return { backup, manifests, blobs }
}
