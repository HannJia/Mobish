/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 构建时间和提交号，由 vite.config.mts 写入；测试里没有。 */
  readonly VITE_BUILD_TIME?: string
  readonly VITE_BUILD_COMMIT?: string
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

type StorageSyncConfig =
  | { kind: 'webdav'; targetId: string; verified: boolean; url: string; username: string }
  | { kind: 's3'; targetId: string; verified: boolean; endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean; accessKeyId: string }

type StorageSyncInput =
  | { kind: 'webdav'; url: string; username: string; password: string }
  | { kind: 's3'; endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean; accessKeyId: string; secretAccessKey: string }

interface ElectronAPI {
  clipboardWriteText?: (value: string) => Promise<void>
  projectRequest?: (request: import('./types/projectKernel').ProjectKernelRequest) => Promise<import('./types/projectKernel').ProjectKernelResponse>
  updateWake?: () => Promise<import('./types/update').AppUpdateState>
  cloudSessionRead: () => Promise<import('./services/cloudSyncModel').CloudSession | null>
  cloudSessionWrite: (value: import('./services/cloudSyncModel').CloudSession | null) => Promise<void>
  storageSyncGetConfig?: () => Promise<StorageSyncConfig | null>
  storageSyncConfigure: (input: StorageSyncInput, expectedTargetId?: string) => Promise<StorageSyncConfig>
  storageSyncClearConfig: () => Promise<void>
  storageSyncTest: () => Promise<StorageSyncConfig>
  storageSyncManifest: (requestId: string, expectedTargetId: string) => Promise<{ protocol: 1; records: import('./services/cloudSyncModel').CloudRecord[]; features: string[] }>
  storageSyncPull: (requestId: string, keys: string[], expectedTargetId: string) => Promise<{ records: import('./services/cloudSyncModel').CloudRecord[] }>
  storageSyncPush: (requestId: string, body: { key: string; baseVersion: number; payload: string | null }, expectedTargetId: string) =>
    Promise<{ ok: true; record: import('./services/cloudSyncModel').CloudRecord } | { ok: false; status: 409 }>
  storageSyncCancel: (requestId: string) => Promise<void>
  getVersion: () => string
  dbRead: () => Promise<ArrayBuffer | null>
  dbReadBackup: () => Promise<ArrayBuffer | null>
  dbPrepareRecovery: () => Promise<void>
  dbRetainProjectBackup: (serialized: string) => Promise<void>
  dbWrite: (data: ArrayBuffer) => Promise<void>
  dbGetPath: () => Promise<string>
  configRead: () => Promise<string | null>
  configWrite: (data: string) => Promise<void>
  configEncrypt: (value: string) => Promise<string>
  configDecrypt: (value: string) => Promise<string>
  configSecurityStatus: () => Promise<{ encryptionAvailable: boolean }>
  webSearchRequest?: (request: import('./services/webSearchService').WebSearchHttpRequest, requestId?: string) => Promise<{ ok: boolean; status: number; text: string }>
  webSearchCancel?: (requestId: string) => void
  imageFetch?: (url: string) => Promise<{ bytes: Uint8Array; mime: string }>
  imageAssetReadManifest?: (novelId: string) => Promise<import('./types/image').ImageProjectManifest | null>
  imageAssetWriteManifest?: (novelId: string, manifest: import('./types/image').ImageProjectManifest) => Promise<void>
  imageAssetDeleteManifest?: (novelId: string) => Promise<void>
  imageAssetListManifestNovelIds?: () => Promise<string[]>
  imageAssetPutBlob?: (bytes: Uint8Array) => Promise<{ sha256: string; mime: string; byteLength: number }>
  imageAssetGetBlob?: (sha256: string) => Promise<Uint8Array | null>
  imageAssetPruneOrphans?: () => Promise<number>
  /** 桌面版把排好的书稿 HTML 印成 PDF。 */
  exportPdf?: (html: string) => Promise<Uint8Array>
  onBeforeClose: (callback: () => void | Promise<void>, decide?: () => Promise<import('./services/windowClose').WindowCloseDecision>) => () => void
  onExitConfirm: (callback: (errorDetail: string) => void) => () => void
  sendExitChoice: (confirmed: boolean) => void
  updateGetState: () => Promise<import('./types/update').AppUpdateState>
  updateCheck: () => Promise<import('./types/update').AppUpdateState>
  updateDownload: () => Promise<import('./types/update').AppUpdateState>
  updateCancel: () => Promise<import('./types/update').AppUpdateState>
  updateInstall: () => Promise<import('./types/update').AppUpdateState>
  updateSetAutoCheck: (enabled: boolean) => Promise<import('./types/update').AppUpdateState>
  updateOpenRelease: () => Promise<void>
  onUpdateState: (callback: (state: import('./types/update').AppUpdateState) => void) => () => void
  onBeforeUpdate: (callback: () => void | Promise<void>) => () => void
  mcpGetState?: () => Promise<import('./types/agent').AgentConnectionState>
  mcpUpdate?: (patch: import('./types/agent').AgentConnectionPatch) => Promise<import('./types/agent').AgentConnectionState>
  mcpRegenerateToken?: () => Promise<import('./types/agent').AgentConnectionState>
  mcpClearLog?: () => Promise<import('./types/agent').AgentConnectionState>
  onMcpState?: (callback: (state: import('./types/agent').AgentConnectionState) => void) => () => void
  onMcpCall?: (handler: (call: import('./types/agent').AgentToolCall) => Promise<import('./types/agent').AgentToolReply>) => () => void
}

interface Window {
  electronAPI?: ElectronAPI
}
