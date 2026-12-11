/** Agent 连接（MCP）在界面和主进程之间传的数据。主进程实现见 app-main/mcpService.cjs。 */
export interface AgentGrant { read: boolean; write: boolean }

export interface AgentLogEntry {
  at: string
  client: string
  tool: string
  workId?: string
  ok: boolean
  summary: string
}

export interface AgentConnectionState {
  /** 网页版和测试模式没有 Agent 连接 */
  available: boolean
  enabled?: boolean
  running?: boolean
  port?: number
  url?: string
  error?: string
  token?: string
  grants?: Record<string, AgentGrant>
  quickNotes?: boolean
  clients?: Array<{ name: string; lastSeen: string }>
  log?: AgentLogEntry[]
}

export interface AgentConnectionPatch {
  enabled?: boolean
  port?: number
  grant?: { novelId: string; read: boolean; write: boolean }
  quickNotes?: boolean
}

export interface AgentToolCall {
  tool: string
  args: Record<string, unknown>
  grants: Record<string, AgentGrant>
  quickNotes: boolean
  client: string
}

export interface AgentToolReply {
  /** 回给 Agent 的正文 */
  text: string
  /** 写进设置页「最近记录」的一句话 */
  summary: string
}
