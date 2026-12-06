import { expect, it } from 'vitest'
import { resolveAgentLaunchCommand } from './tui-agent-launch-command'
import {
  CLAUDE_PROMPT_CACHE_TTL_ENV,
  claudePromptCacheTtlMs,
  rememberClaudePromptCacheTtl,
  rememberedClaudePromptCacheTtl
} from './claude-prompt-cache-ttl'

function launch(promptCacheTtl?: string) {
  return resolveAgentLaunchCommand({
    agent: 'claude',
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    sessionOptions: {
      model: 'sonnet',
      effort: 'high',
      fastMode: true,
      ...(promptCacheTtl ? { promptCacheTtl } : {})
    }
  })
}

it('passes an explicit Claude cache lifetime as env and leaves Fast mode settings alone', () => {
  const compiled = launch('1h')
  expect(compiled.ok).toBe(true)
  if (!compiled.ok) {
    return
  }
  expect(compiled.startupEnv).toEqual({ [CLAUDE_PROMPT_CACHE_TTL_ENV]: '1h' })
  expect(compiled.appliedSessionOptions.promptCacheTtl).toBe('1h')
  expect(compiled.command).toContain('{"fastMode":true}')
  expect(compiled.command).not.toContain('promptCacheTtl')
  expect(compiled.command).not.toContain(CLAUDE_PROMPT_CACHE_TTL_ENV)
})

it("leaves Claude's own cache lifetime unchanged when the choice is automatic or absent", () => {
  for (const compiled of [launch(), launch('auto')]) {
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) {
      return
    }
    expect(compiled.startupEnv?.[CLAUDE_PROMPT_CACHE_TTL_ENV]).toBeUndefined()
    expect(compiled.command).not.toContain('promptCacheTtl')
  }
  const absent = launch()
  const automatic = launch('auto')
  if (absent.ok && automatic.ok) {
    expect(absent.appliedSessionOptions.promptCacheTtl).toBeUndefined()
    expect(automatic.appliedSessionOptions.promptCacheTtl).toBe('auto')
  }
})

it('counts down from the lifetime a session chose', () => {
  expect(claudePromptCacheTtlMs('5m', 3_600_000)).toBe(300_000)
  expect(claudePromptCacheTtlMs('1h', 300_000)).toBe(3_600_000)
  expect(claudePromptCacheTtlMs('auto', 300_000)).toBe(300_000)
  expect(claudePromptCacheTtlMs(undefined, 300_000)).toBe(300_000)
  rememberClaudePromptCacheTtl('tab-1', '1h')
  expect(rememberedClaudePromptCacheTtl('tab-1')).toBe('1h')
  rememberClaudePromptCacheTtl('tab-1', 'auto')
  expect(rememberedClaudePromptCacheTtl('tab-1')).toBeUndefined()
})
