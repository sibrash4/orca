import { beforeEach, describe, expect, it, vi } from 'vitest'

const { postConnectorAction } = vi.hoisted(() => ({ postConnectorAction: vi.fn() }))
vi.mock('../../../bots/bot-session-tabs', () => ({
  botOfSession: () => null
}))
vi.mock('../../../connector-cloud/connector-actions', () => ({ postConnectorAction }))

import { CONNECTOR_ACT_METHOD } from './connector-act'
import { issuePrecheckBotGrant, revokePrecheckBotGrant } from '../../../bots/bot-precheck-grant'

const REF = 'slack:T1:C1'

function context() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a read reaches the cloud using only these runtime fields.
  return {
    runtime: {
      bots: {
        enabled: () => true,
        list: () => [{ id: 'bot-1', name: 'Scout' }]
      },
      lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
      getConnectorCloud: () => ({
        cloudFeatures: () => new Set(['actions']),
        status: () => 'ready'
      }),
      getExternalConversationSeam: () => ({ replyTarget: () => undefined })
    }
  } as unknown as Parameters<typeof CONNECTOR_ACT_METHOD.handler>[1]
}

function act(input: { sessionId?: string; precheckGrant?: string }) {
  return CONNECTOR_ACT_METHOD.handler(
    {
      verb: 'read',
      ref: REF,
      args: {},
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.precheckGrant ? { precheckGrant: input.precheckGrant } : {})
    },
    context()
  )
}

describe('connector.act bot precheck grant', () => {
  beforeEach(() => {
    postConnectorAction.mockReset()
    postConnectorAction.mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
  })

  it('reads as the bot a live precheck grant names, not as a chat', async () => {
    const grant = issuePrecheckBotGrant('bot-1')
    try {
      await act({ precheckGrant: grant })
    } finally {
      revokePrecheckBotGrant(grant)
    }
    const request = postConnectorAction.mock.calls[0]?.[1]
    expect(request).toMatchObject({ botId: 'bot-1', verb: 'read', ref: REF })
    expect(request.turnFor).toBeUndefined()
    expect(request.conversation).toBeUndefined()
  })

  it('does not let a precheck grant turn a non-bot session into that bot', async () => {
    const grant = issuePrecheckBotGrant('bot-1')
    try {
      await expect(act({ sessionId: 'plain-chat', precheckGrant: grant })).rejects.toMatchObject({
        code: 'not_a_bot_session'
      })
    } finally {
      revokePrecheckBotGrant(grant)
    }
    expect(postConnectorAction).not.toHaveBeenCalled()
  })

  it('refuses a grant that is forged, finished, or for a bot that is gone', async () => {
    await expect(act({ precheckGrant: 'forged-grant' })).rejects.toMatchObject({
      code: 'not_a_bot_session'
    })
    const finished = issuePrecheckBotGrant('bot-1')
    revokePrecheckBotGrant(finished)
    await expect(act({ precheckGrant: finished })).rejects.toMatchObject({
      code: 'not_a_bot_session'
    })
    const gone = issuePrecheckBotGrant('deleted-bot')
    try {
      await expect(act({ precheckGrant: gone })).rejects.toMatchObject({
        code: 'not_a_bot_session'
      })
    } finally {
      revokePrecheckBotGrant(gone)
    }
    expect(postConnectorAction).not.toHaveBeenCalled()
  })
})
