import { timingSafeEqual } from 'node:crypto'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES,
  SESSION_TOOL_CALLER_ENDED_MESSAGE
} from '../../../../../shared/orchestration/orchestration-session-caller-codes'
import { sharedToolProcessCaller } from '../../../agent-session/environment/shared-tool-process-callers'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { RpcRequest } from '../../core'

const MAIL_METHODS = new Set(['orchestration.send', 'orchestration.reply'])
const NO_EFFECTS = { effectsApplied: false } as const

function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Live chats may send or reply only with a secret this host issued them. A released chat has none left on its lease, and still may. */
export function proveSendReplyChat(
  method: string,
  sessionId: string,
  party: { terminalHandle: string | null },
  record: AgentSessionRecord,
  evidence: RpcRequest['orchestrationCompatibilityEvidence']
): boolean {
  if (!MAIL_METHODS.has(method) || party.terminalHandle !== null) {
    return false
  }
  const toolToken = evidence?.sessionToolToken?.trim()
  const named = toolToken
    ? sharedToolProcessCaller(toolToken)?.[ORCA_AGENT_SESSION_ID_ENV]
    : undefined
  if (named === sessionId) {
    return true
  }
  const expected = [record.lease.reservedSpawnToken, record.lease.ownerProcess?.spawnToken].filter(
    (token): token is string => typeof token === 'string' && token.length > 0
  )
  if (expected.length === 0) {
    return false
  }
  const spawn = evidence?.sessionSpawnToken?.trim()
  if (spawn && expected.some((token) => sameSecret(spawn, token))) {
    return true
  }
  throw new OrchestrationError(CODES.toolCallerEnded, SESSION_TOOL_CALLER_ENDED_MESSAGE, NO_EFFECTS)
}
