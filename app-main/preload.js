// 预加载脚本 - 桥接主进程和渲染进程
const { contextBridge, ipcRenderer } = require('electron')

// 向渲染进程暴露安全的 API
contextBridge.exposeInMainWorld('electronAPI', {
  clipboardWriteText: (value) => ipcRenderer.invoke('clipboard:write-text', value),
  getVersion: () => process.versions.electron,
  projectRequest: (request) => ipcRenderer.invoke('project:request', request),
  // 数据库文件操作
  dbRead: () => ipcRenderer.invoke('db:read'),
  dbReadBackup: () => ipcRenderer.invoke('db:readBackup'),
  dbPrepareRecovery: () => ipcRenderer.invoke('db:prepareRecovery'),
  dbRetainProjectBackup: (serialized) => ipcRenderer.invoke('db:retainProjectBackup', serialized),
  dbWrite: (data) => ipcRenderer.invoke('db:write', data),
  dbGetPath: () => ipcRenderer.invoke('db:getPath'),
  // 配置文件操作
  configRead: () => ipcRenderer.invoke('config:read'),
  configWrite: (data) => ipcRenderer.invoke('config:write', data),
  configEncrypt: (value) => ipcRenderer.invoke('config:encrypt', value),
  configDecrypt: (value) => ipcRenderer.invoke('config:decrypt', value),
  configSecurityStatus: () => ipcRenderer.invoke('config:security-status'),
  webSearchRequest: (request, requestId) => ipcRenderer.invoke('web-search:request', request, requestId),
  webSearchCancel: (requestId) => ipcRenderer.send('web-search:cancel', requestId),
  imageFetch: (url) => ipcRenderer.invoke('image:fetch', url),
  imageAssetReadManifest: (novelId) => ipcRenderer.invoke('image-assets:readManifest', novelId),
  imageAssetWriteManifest: (novelId, manifest) => ipcRenderer.invoke('image-assets:writeManifest', novelId, manifest),
  imageAssetDeleteManifest: (novelId) => ipcRenderer.invoke('image-assets:deleteManifest', novelId),
  imageAssetListManifestNovelIds: () => ipcRenderer.invoke('image-assets:listManifestNovelIds'),
  imageAssetPutBlob: (bytes) => ipcRenderer.invoke('image-assets:putBlob', bytes),
  imageAssetGetBlob: (sha256) => ipcRenderer.invoke('image-assets:getBlob', sha256),
  imageAssetPruneOrphans: () => ipcRenderer.invoke('image-assets:pruneOrphans'),
  exportPdf: (html) => ipcRenderer.invoke('export:pdf', html),
  cloudSessionRead: () => ipcRenderer.invoke('cloud-session:read'),
  cloudSessionWrite: (value) => ipcRenderer.invoke('cloud-session:write', value),
  storageSyncGetConfig: () => ipcRenderer.invoke('storage-sync:get-config'),
  storageSyncConfigure: (config, expectedTargetId) => ipcRenderer.invoke('storage-sync:configure', config, expectedTargetId),
  storageSyncClearConfig: () => ipcRenderer.invoke('storage-sync:clear-config'),
  storageSyncTest: () => ipcRenderer.invoke('storage-sync:test'),
  storageSyncManifest: (requestId, expectedTargetId) => ipcRenderer.invoke('storage-sync:manifest', requestId, expectedTargetId),
  storageSyncPull: (requestId, keys, expectedTargetId) => ipcRenderer.invoke('storage-sync:pull', requestId, keys, expectedTargetId),
  storageSyncPush: (requestId, body, expectedTargetId) => ipcRenderer.invoke('storage-sync:push', requestId, body, expectedTargetId),
  storageSyncCancel: (requestId) => { ipcRenderer.send('storage-sync:cancel', requestId); return Promise.resolve() },
  updateGetState: () => ipcRenderer.invoke('update:state'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateWake: () => ipcRenderer.invoke('update:wake'),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateCancel: () => ipcRenderer.invoke('update:cancel'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  updateSetAutoCheck: (enabled) => ipcRenderer.invoke('update:auto-check', enabled),
  updateOpenRelease: () => ipcRenderer.invoke('update:open-release'),
  onUpdateState: (callback) => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('update:state', listener)
    return () => ipcRenderer.removeListener('update:state', listener)
  },
  onBeforeUpdate: (callback) => {
    const listener = (_event, { requestId }) => {
      Promise.resolve().then(callback)
        .then(() => ipcRenderer.send('app:update-ready', { requestId, ok: true }))
        .catch(error => ipcRenderer.send('app:update-ready', {
          requestId, ok: false, error: error instanceof Error ? error.message : String(error),
        }))
    }
    ipcRenderer.on('app:before-update', listener)
    return () => ipcRenderer.removeListener('app:before-update', listener)
  },
  // decide 在软件内弹出退出确认并报告结果（主进程据此隐藏窗口或作废这次关窗），选择退出后 callback 再保存。
  onBeforeClose: (callback, decide) => {
    const listener = (_event, requestId, options = {}) => {
      Promise.resolve(decide && !options.skipConfirm ? decide() : { proceed: true, confirmed: true })
        .then(decision => {
          ipcRenderer.send('app:close-decision', { requestId, proceed: decision.proceed === true, confirmed: decision.confirmed === true })
          if (decision.proceed !== true) return
          return Promise.resolve().then(callback)
            .then(() => ipcRenderer.send('app:close-ready', { requestId, ok: true }))
            .catch((error) => ipcRenderer.send('app:close-ready', {
              requestId,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }))
        })
    }
    ipcRenderer.on('app:before-close', listener)
    return () => ipcRenderer.removeListener('app:before-close', listener)
  },
  onExitConfirm: (callback) => {
    const listener = (_event, { errorDetail }) => {
      callback(errorDetail)
    }
    ipcRenderer.on('app:exit-confirm', listener)
    return () => ipcRenderer.removeListener('app:exit-confirm', listener)
  },
  sendExitChoice: (confirmed) => ipcRenderer.send('app:exit-choice', confirmed),
  // Agent 连接（MCP）
  mcpGetState: () => ipcRenderer.invoke('mcp:state'),
  mcpUpdate: (patch) => ipcRenderer.invoke('mcp:update', patch),
  mcpRegenerateToken: () => ipcRenderer.invoke('mcp:regenerate-token'),
  mcpClearLog: () => ipcRenderer.invoke('mcp:clear-log'),
  onMcpState: (callback) => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('mcp:state', listener)
    return () => ipcRenderer.removeListener('mcp:state', listener)
  },
  // handler 返回 { text, summary }；抛错时把错误信息回给 Agent。
  onMcpCall: (handler) => {
    const listener = (_event, { requestId, ...call }) => {
      Promise.resolve().then(() => handler(call))
        .then(result => ipcRenderer.send('mcp:result', { requestId, ok: true, text: result?.text || '', summary: result?.summary || '' }))
        .catch(error => ipcRenderer.send('mcp:result', { requestId, ok: false, error: error instanceof Error ? error.message : String(error) }))
    }
    ipcRenderer.on('mcp:call', listener)
    return () => ipcRenderer.removeListener('mcp:call', listener)
  },
})
