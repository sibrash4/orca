// Who connector.act runs as. A session wins over a precheck grant, so the grant cannot upgrade a
// non-bot chat or skip a look-around chat's limits. A precheck has no chat, so it has no thread
// and does not act as the owner.
import type { Bot } from '../../../../shared/bot-types'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { botIdForPrecheckGrant } from '../../../bots/bot-precheck-grant'
import type { BotActingTurn } from '../../../bots/bot-request-asker'
import { botTurnFor } from '../../../bots/bot-turn-for'
import { chatPaneKey } from '../../../external-conversations/external-conversation-chat'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../core'

export function botOfConnectorAct(
  runtime: RpcContext['runtime'],
  sessionId: string | undefined,
  precheckGrant: string | undefined
): Bot | null {
  if (!runtime.bots.enabled()) {
    return null
  }
  if (sessionId !== undefined) {
    return botOfSession(runtime.bots, sessionId)
  }
  const botId = precheckGrant ? botIdForPrecheckGrant(precheckGrant) : null
  return botId ? (runtime.bots.list().find((bot) => bot.id === botId) ?? null) : null
}

export async function connectorActAttribution(
  runtime: RpcContext['runtime'],
  sessionId: string | undefined,
  context: RpcContext,
  turn?: BotActingTurn
) {
  if (sessionId === undefined) {
    return { target: undefined, actsFor: 'none' as const }
  }
  return {
    target: runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId)),
    actsFor: await botTurnFor(
      runtime,
      sessionId,
      { verifiedSessionId: sessionCallerOf(context.orchestrationCaller)?.sessionId },
      turn
    )
  }
}
