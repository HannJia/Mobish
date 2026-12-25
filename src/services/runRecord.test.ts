import { expect, it } from 'vitest'
import { autonomousRecord, breakdownRecord, canReserve, importRecord, runAdvice } from './runRecord'
import type { BreakdownJob } from './bookBreakdownAnalysis'
import type { FullImportJob } from './manuscriptFullImport'
import type { AiRun } from '@/types/reconstruction'

it('逐请求按两个上限准入，预算不足、异常数字和中断均不自动追加', () => {
  const budget = { calls: 1, callLimit: 2, tokens: 90, tokenLimit: 100 }
  expect(canReserve(budget, 10)).toBe(true)
  for (const amount of [11, NaN, Infinity, -1]) expect(canReserve(budget, amount)).toBe(false)
  expect(canReserve({ ...budget, calls: 2 }, 1)).toBe(false)
  expect(runAdvice('HTTP 429')).toContain('限流')
  expect(runAdvice('403')).toContain('权限')
  expect(runAdvice('结构分析输出中断，请核对模型输出上限。')).toContain('最大输出')
  expect(runAdvice('额度不足：账户余额已用完')).toContain('服务商')
  expect(runAdvice('非流式请求超时')).toContain('模型配置 → 等待时间')
  expect(runAdvice('整次等待超时')).toContain('模型配置 → 等待时间')
})

it('只投影步骤和恢复位置，排除原文、密钥和错误原文', () => {
  const record = breakdownRecord({ id: 'j', calls: 2, tokens: 4000, attempts: 1, usage: { charged: 500 },
    units: [{ part: { key: 'a', fingerprint: 'v1' }, cards: [{ title: '私有' }] }, { part: { key: 'b' } }],
    status: 'failed', error: '私有' } as BreakdownJob)
  expect(record.checkpoint).toBe('b')
  expect(record.steps.map(s => s.status)).toEqual(['done', 'failed'])
  const full = importRecord({ options: { budgetTokens: 100 }, units: [{ id: 'u', step: 'extract', status: 'pending', error: '私有' }] } as FullImportJob)
  expect(full.checkpoint).toBe('u')
  const auto = autonomousRecord({ requests: [{ id: 'r', phase: 'writing', chapterIndex: 1, status: 'completed' }],
    chapterDrafts: [{ chapterIndex: 1, id: 'd', content: '私有' }] } as AiRun)
  expect(auto.steps[0].status).toBe('done')
  expect(JSON.stringify([record, full, auto])).not.toContain('私有')
})
