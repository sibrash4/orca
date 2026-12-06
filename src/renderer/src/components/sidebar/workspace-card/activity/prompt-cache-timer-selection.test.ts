import { expect, it } from 'vitest'
import {
  getMostUrgentPromptCacheCountdown,
  promptCacheTtlMsForPane
} from './prompt-cache-timer-selection'
import { rememberClaudePromptCacheTtl } from '../../../../../../shared/agent-launch/startup/claude-prompt-cache-ttl'

const tabs = [{ id: 'hour' }, { id: 'short' }]

it('counts the soonest expiry when sessions use different cache lifetimes', () => {
  const started = { 'hour:pane': 0, 'short:pane': 3_000_000 }
  const ttl = (key: string) => (key.startsWith('hour') ? 3_600_000 : 300_000)
  expect(getMostUrgentPromptCacheCountdown(tabs, started, ttl)).toEqual({
    startedAt: 3_000_000,
    ttlMs: 300_000
  })
  expect(
    getMostUrgentPromptCacheCountdown(tabs, { 'hour:pane': 0, 'short:pane': 3_400_000 }, ttl)
  ).toEqual({ startedAt: 0, ttlMs: 3_600_000 })
})

it('uses the lifetime remembered for the pane, then its tab, then the global duration', () => {
  rememberClaudePromptCacheTtl('tab', '1h')
  rememberClaudePromptCacheTtl('tab:pane', '5m')
  expect(promptCacheTtlMsForPane('tab:pane', 0)).toBe(300_000)
  expect(promptCacheTtlMsForPane('tab:other', 0)).toBe(3_600_000)
  expect(promptCacheTtlMsForPane('missing:pane', 300_000)).toBe(300_000)
})
