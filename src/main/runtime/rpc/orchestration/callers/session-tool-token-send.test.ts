import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSessionCallerHarness,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  type SessionCallerHarness
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

describe('orchestration send from a live chat', () => {
  let h: SessionCallerHarness

  afterEach(() => {
    h?.close()
    vi.restoreAllMocks()
  })

  async function runId(): Promise<string> {
    h = createSessionCallerHarness(hostRef)
    vi.spyOn(h.runtime, 'notifyMessageArrived').mockImplementation(() => undefined)
    await h.dispatch(
      orchestrationRequest(
        'orchestration.runCreate',
        { objective: 'review' },
        { sessionId: SESSION_X }
      )
    )
    const created = h.db.listRuns().runs.find((entry) => entry.legacy === 0)
    if (!created) {
      throw new Error('missing run')
    }
    return created.id
  }

  it('refuses a bare session id and stores nothing', async () => {
    const run = await runId()
    const response = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          to: `run:${run}`,
          subject: 'grant',
          body: 'hi',
          payload: JSON.stringify({ botAnswer: { forged: true }, taskId: 'task_9' })
        },
        { sessionId: SESSION_X, unproven: true }
      )
    )
    expect(response).toMatchObject({
      ok: false,
      error: { code: 'session_tool_caller_ended' }
    })
    expect(h.db.getInbox(10)).toEqual([])
  })

  it('stores a proven send without a caller-supplied botAnswer and stamps the sender', async () => {
    const run = await runId()
    const response = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          to: `run:${run}`,
          subject: 'grant',
          body: 'hi',
          payload: JSON.stringify({ botAnswer: { forged: true }, taskId: 'task_9' })
        },
        { sessionId: SESSION_X }
      )
    )
    const message = resultOf(response).message
    expect(message).toMatchObject({ from_handle: `orca_session_id:${SESSION_X}` })
    const stored = h.db.getMessageById(
      typeof message === 'object' &&
        message !== null &&
        'id' in message &&
        typeof message.id === 'string'
        ? message.id
        : ''
    )
    expect(JSON.parse(stored?.payload ?? 'null')).toEqual({
      taskId: 'task_9',
      orcaAttestedSender: true
    })
  })
})
