/** Seconds. These are local transport preferences, like the API protocol. */
export const defaultModelTimeouts = { first: 300, idle: 180, total: 600 }
export type ModelTimeouts = typeof defaultModelTimeouts
export const modelWaitLabels = { first: '等待首字', idle: '输出间隔', total: '整次等待' } as const
export function waitSettingHint(key: keyof ModelTimeouts) {
  return `可在「设置 → 模型配置 → 等待时间」中调高「${modelWaitLabels[key]}」。`
}
export const minWaitSeconds = 10
export const maxWaitSeconds = 3600

export function waitSeconds(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= minWaitSeconds && value <= maxWaitSeconds
    ? value : fallback
}

export function modelTimeouts(value?: Partial<ModelTimeouts>): ModelTimeouts {
  const seconds = (key: keyof ModelTimeouts) => waitSeconds(value?.[key], defaultModelTimeouts[key])
  return { first: seconds('first'), idle: seconds('idle'), total: seconds('total') }
}
