import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotItemBotActor } from '../../../../../bots/bot-items-input'
import { BotItemError } from '../../../../../bots/bot-item-error'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  listSettledQueuedItemDispatches,
  releaseQueuedItemMail
} from '../../../../orchestration/db/dispatch-context/queued-item-mail'
import { resolveLocalDispatchSendTarget } from './send-dispatch-target'
import type { FollowUpContext } from './worker-follow-up'

const BOT_CHAT = 'orca-session:bot_chat'

// The follow-up later starts as the sender, which only a bot's own chat may do for an item.
vi.mock('./worker-mail-sender-caller', () => ({
  workerMailSenderCaller: (_db: unknown, message: { from_handle: string }) =>
    message.from_handle === BOT_CHAT ? { kind: 'session', sessionId: 'bot_chat' } : undefined
}))
vi.mock('../../bots-items-caller', () => ({
  itemsWriter: (sessionId: string | undefined) => {
    if (sessionId !== 'bot_chat') {
      throw new BotItemError(
        'invalid_argument',
        'Only a bot writes items, from one of its own chats.'
      )
    }
    return {}
  }
}))

const AGENT: BotItemBotActor = { kind: 'bot', botId: 'agent', chatId: 'chat' }
const SUBJECT = 'Add the index'
const BODY = 'Please add it.'
const REFUSED =
  "--item gives a finished worker on this computer a follow-up for that item, and this one can't take one now: it is still working, runs on another computer, or another send just gave it work. Wait for its report, or start one with `orchestration worker-start --item <n>`. Nothing was sent."

const stores: BotItemsStore[] = []
let db: OrchestrationDb | undefined

afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
  db?.close()
  db = undefined
})

function openItems(count = 1): { store: BotItemsStore; uids: string[] } {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const uids = Array.from({ length: count }, (_, index) =>
    store.add(
      {
        ownerBotId: AGENT.botId,
        chatId: AGENT.chatId,
        source: { kind: 'home', title: null },
        title: `Ship the index ${index + 1}`,
        status: 'working',
        links: []
      },
      AGENT
    )
  ).map((added) => added.uid)
  return { store, uids }
}

function contextFor(store: BotItemsStore): FollowUpContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queueing reaches the runtime only through botItems.store().
  const runtime = { botItems: { store: () => store } } as unknown as OrcaRuntimeService
  return { runtime }
}

function workingDispatch(orchestration: OrchestrationDb): { id: string } {
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'add the index' })
  const dispatch = orchestration.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: 1
  })
  orchestration.db
    .prepare(
      "INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'ready', ?)"
    )
    .run(dispatch.id, 'wt_item_send')
  return dispatch
}

function send(
  ctx: FollowUpContext,
  orchestration: OrchestrationDb,
  dispatchId: string,
  overrides: { from?: string; forItem?: string; params?: Record<string, string> } = {}
): Promise<unknown> {
  return (async () =>
    resolveLocalDispatchSendTarget({
      ctx,
      runtime: ctx.runtime,
      db: orchestration,
      addressedDispatchId: dispatchId,
      from: overrides.from ?? BOT_CHAT,
      params: { subject: SUBJECT, body: BODY, ...overrides.params },
      forItem: overrides.forItem ?? '1',
      planFollowUp: () => undefined
    }))()
}

describe('orchestration send --item while a worker is busy', () => {
  it('holds the message off the working worker, records it on the item, and releases it for the report', async () => {
    db = new OrchestrationDb(':memory:')
    const dispatch = workingDispatch(db)
    const { store, uids } = openItems()
    const ctx = contextFor(store)

    await expect(
      send(ctx, db, dispatch.id, {
        params: { priority: 'urgent', threadId: 'thread_1', forQuestion: 'msg_question' }
      })
    ).resolves.toMatchObject({
      kind: 'queued',
      receipt: {
        relay: { dispatchId: dispatch.id, destination: 'worker', accepted: true },
        forQuestion: { question: 'msg_question', linked: false },
        next: `Recorded on item 1. Its follow-up starts when Dispatch ${dispatch.id} reports.`
      }
    })
    expect(db.getUnreadMessages(`dispatch:${dispatch.id}`)).toEqual([])
    expect(db.getUnreadMessages(`item-queue:${dispatch.id}`)).toEqual([
      expect.objectContaining({
        subject: SUBJECT,
        body: BODY,
        priority: 'urgent',
        thread_id: 'thread_1',
        payload: '{"queuedForItem":"1","queuedForQuestion":"msg_question"}'
      })
    ])
    expect(store.events(uids[0]!, 0, 20)).toContainEqual(
      expect.objectContaining({
        kind: 'commented',
        actor: { kind: 'orca', why: 'queued-send' },
        data: {
          text: `Queued for Dispatch ${dispatch.id} while its worker is still working.\n\n${SUBJECT}\n\n${BODY}`
        }
      })
    )

    // A settlement this mail predates leaves it held; startup finds it once the worker is no longer working.
    expect(listSettledQueuedItemDispatches(db)).toEqual([])
    db.db.prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`).run(dispatch.id)
    expect(listSettledQueuedItemDispatches(db)).toEqual([dispatch.id])
    expect(releaseQueuedItemMail(db, dispatch.id)).toBe(1)
    expect(db.getUnreadMessages(`item-queue:${dispatch.id}`)).toEqual([])
    expect(
      db.getUnreadMessages(`dispatch:${dispatch.id}`).map((message) => message.subject)
    ).toEqual([SUBJECT])
  })

  it("refuses a sender that is not a bot's own chat, which could not start the follow-up", async () => {
    db = new OrchestrationDb(':memory:')
    const dispatch = workingDispatch(db)
    const { store, uids } = openItems()

    await expect(send(contextFor(store), db, dispatch.id, { from: 'term_owner' })).rejects.toThrow(
      "Only a bot's own chat can give a working worker more work for an item"
    )
    expect(db.getUnreadMessages(`item-queue:${dispatch.id}`)).toEqual([])
    expect(store.events(uids[0]!, 0, 20).map((event) => event.kind)).toEqual(['made'])
  })

  it('refuses work for a second item while the worker holds work for another', async () => {
    db = new OrchestrationDb(':memory:')
    const dispatch = workingDispatch(db)
    const { store } = openItems(2)
    const ctx = contextFor(store)

    await send(ctx, db, dispatch.id, { forItem: '1' })
    await expect(send(ctx, db, dispatch.id, { forItem: '2' })).rejects.toThrow(
      "This worker has worked for another item, so it can't take work for item 2."
    )
    expect(
      db.getUnreadMessages(`item-queue:${dispatch.id}`).map((message) => message.payload)
    ).toEqual(['{"queuedForItem":"1"}'])
  })

  it('still refuses a finished worker that is not taking a follow-up', async () => {
    db = new OrchestrationDb(':memory:')
    const dispatch = workingDispatch(db)
    db.db.prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`).run(dispatch.id)
    const { store, uids } = openItems()

    await expect(send(contextFor(store), db, dispatch.id)).rejects.toThrow(REFUSED)
    expect(store.events(uids[0]!, 0, 20).map((event) => event.kind)).toEqual(['made'])
  })

  it('still refuses a working dispatch that is not a worker', async () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'coordinate' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_coordinator',
      creator: { kind: 'terminal', handle: 'term_owner' },
      maxDepth: 1
    })
    const { store } = openItems()

    await expect(send(contextFor(store), db, dispatch.id)).rejects.toThrow(REFUSED)
  })

  it('refuses a closed item before anything is sent', async () => {
    db = new OrchestrationDb(':memory:')
    const dispatch = workingDispatch(db)
    const { store, uids } = openItems()
    store.close(uids[0]!, 'done', 'shipped', AGENT)

    await expect(send(contextFor(store), db, dispatch.id)).rejects.toThrow(
      'Item 1 is done. Nothing was sent.'
    )
    expect(db.getUnreadMessages(`item-queue:${dispatch.id}`)).toEqual([])
  })
})
