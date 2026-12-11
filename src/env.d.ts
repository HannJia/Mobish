/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

interface ElectronAPI {
  clipboardWriteText?: (value: string) => Promise<void>
  projectRequest?: (request: import('./types/projectKernel').ProjectKernelRequest) => Promise<import('./types/projectKernel').ProjectKernelResponse>
  updateWake?: () => Promise<import('./types/update').AppUpdateState>
  cloudSessionRead: () => Promise<import('./services/cloudSyncModel').CloudSession | null>
  cloudSessionWrite: (value: import('./services/cloudSyncModel').CloudSession | null) => Promise<void>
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
