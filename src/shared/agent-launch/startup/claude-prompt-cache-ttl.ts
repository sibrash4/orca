/** Claude Code's per-process prompt-cache lifetime. Unset leaves Claude's own choice. */
export const CLAUDE_PROMPT_CACHE_TTL_ENV = 'CLAUDE_CODE_PROMPT_CACHE_TTL'

const CLAUDE_PROMPT_CACHE_TTL_MS = {
  '5m': 300_000,
  '1h': 3_600_000
} as const

export type ClaudePromptCacheTtl = keyof typeof CLAUDE_PROMPT_CACHE_TTL_MS

const chosenByScope = new Map<string, ClaudePromptCacheTtl>()

export function claudePromptCacheTtlChoice(value: unknown): ClaudePromptCacheTtl | undefined {
  return value === '5m' || value === '1h' ? value : undefined
}

/** Env for an explicit lifetime. Automatic and unknown add nothing, so Claude's own choice stands. */
export function claudePromptCacheTtlEnv(value: unknown): Record<string, string> | undefined {
  const choice = claudePromptCacheTtlChoice(value)
  return choice ? { [CLAUDE_PROMPT_CACHE_TTL_ENV]: choice } : undefined
}

export function claudePromptCacheTtlMs(value: unknown, fallbackMs: number): number {
  const choice = claudePromptCacheTtlChoice(value)
  return choice ? CLAUDE_PROMPT_CACHE_TTL_MS[choice] : fallbackMs
}

/** Remember the lifetime a launch chose for a tab or pane. Automatic clears an earlier choice. */
export function rememberClaudePromptCacheTtl(scopeKey: string, value: unknown): void {
  const choice = claudePromptCacheTtlChoice(value)
  if (choice) {
    chosenByScope.set(scopeKey, choice)
  } else if (value === 'auto') {
    chosenByScope.delete(scopeKey)
  }
}

export function rememberedClaudePromptCacheTtl(scopeKey: string): ClaudePromptCacheTtl | undefined {
  return chosenByScope.get(scopeKey)
}

/** A pane launch carries the choice on its session options, or as the env the process actually got. */
export function rememberLaunchPromptCacheTtl(
  tabId: string,
  paneKey: string,
  startup: {
    sessionOptions?: Record<string, unknown>
    env?: Record<string, string>
  } | null
): void {
  const choice =
    startup?.sessionOptions?.promptCacheTtl ?? startup?.env?.[CLAUDE_PROMPT_CACHE_TTL_ENV]
  if (choice === '5m' || choice === '1h' || choice === 'auto') {
    rememberClaudePromptCacheTtl(tabId, choice)
    rememberClaudePromptCacheTtl(paneKey, choice)
  }
}
