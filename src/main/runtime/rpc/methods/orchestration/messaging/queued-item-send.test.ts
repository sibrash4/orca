import { afterEach, describe, expect, it } from 'vitest'
import type { BotItemBotActor } from '../../../../../bots/bot-items-input'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { releaseQueuedItemMail } from './queued-item-send'
import { resolveLocalDispatchSendTarget } from './send-dispatch-target'
import type { FollowUpContext } from './worker-follow-up'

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

function openItem(): { store: BotItemsStore; uid: string } {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'Ship the index',
      status: 'working',
      links: []
    },
    AGENT
  )
  return { store, uid }
}

function runtimeFor(store: BotItemsStore): OrcaRuntimeService {
  return { botItems: { store: () => store } } as unknown as OrcaRuntimeService
}

function workingDispatch(): { id: string } {
  db = new OrchestrationDb(':memory:')
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'add the index' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: 1
  })
  db.db
    .prepare(
      "INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'ready', ?)"
    )
    .run(dispatch.id, 'wt_item_send')
  return dispatch
}

describe('orchestration send --item while a worker is busy', () => {
  it('queues the message off the working worker and records it on the item', async () => {
    const dispatch = workingDispatch()
    const { store, uid } = openItem()
    const runtime = runtimeFor(store)
    const ctx = { runtime } as FollowUpContext

    const resolved = await resolveLocalDispatchSendTarget({
      ctx,
      runtime,
      db: db!,
      addressedDispatchId: dispatch.id,
      from: 'term_owner',
      params: { subject: SUBJECT, body: BODY },
      forItem: '1',
      planFollowUp: () => undefined
    })

    expect(resolved).toMatchObject({
      kind: 'queued',
      receipt: {
        relay: {
          dispatchId: dispatch.id,
          destination: 'worker',
          accepted: true
        },
        next: `Recorded on item 1. Its follow-up starts when Dispatch ${dispatch.id} reports.`
      }
    })
    expect(db!.getUnreadMessages(`dispatch:${dispatch.id}`)).toEqual([])
    const held = db!.getUnreadMessages(`item-queue:${dispatch.id}`)
    expect(held.map((message) => message.subject)).toEqual([SUBJECT])
    expect(held.map((message) => message.body)).toEqual([BODY])
    expect(held[0]?.payload).toBe('{"queuedForItem":"1"}')
    expect(store.events(uid, 0, 20)).toContainEqual(
      expect.objectContaining({
        kind: 'commented',
        actor: { kind: 'orca', why: 'queued-send' },
        data: {
          text: `Queued for Dispatch ${dispatch.id} while its worker is still working.\n\n${SUBJECT}\n\n${BODY}`
        }
      })
    )

    expect(releaseQueuedItemMail(db!, dispatch.id)).toBe(1)
    expect(db!.getUnreadMessages(`item-queue:${dispatch.id}`)).toEqual([])
    expect(
      db!.getUnreadMessages(`dispatch:${dispatch.id}`).map((message) => message.subject)
    ).toEqual([SUBJECT])
    const marked = db!.db
      .prepare('SELECT follow_up_mail_at FROM dispatch_contexts WHERE id = ?')
      .get(dispatch.id) as { follow_up_mail_at: string | null }
    expect(marked.follow_up_mail_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })

  it('still refuses a finished worker that is not taking a follow-up', async () => {
    const dispatch = workingDispatch()
    db!.db
      .prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`)
      .run(dispatch.id)
    const { store } = openItem()
    const runtime = runtimeFor(store)

    await expect(
      (async () =>
        resolveLocalDispatchSendTarget({
          ctx: { runtime } as FollowUpContext,
          runtime,
          db: db!,
          addressedDispatchId: dispatch.id,
          from: 'term_owner',
          params: { subject: SUBJECT, body: BODY },
          forItem: '1',
          planFollowUp: () => undefined
        }))()
    ).rejects.toThrow(REFUSED)
    expect(store.events(store.byNumber(1)!.uid, 0, 20).map((event) => event.kind)).toEqual(['made'])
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
    const { store } = openItem()
    const runtime = runtimeFor(store)

    await expect(
      (async () =>
        resolveLocalDispatchSendTarget({
          ctx: { runtime } as FollowUpContext,
          runtime,
          db,
          addressedDispatchId: dispatch.id,
          from: 'term_owner',
          params: { subject: SUBJECT, body: BODY },
          forItem: '1',
          planFollowUp: () => undefined
        }))()
    ).rejects.toThrow(REFUSED)
  })

  it('refuses a closed item before anything is sent', async () => {
    const dispatch = workingDispatch()
    const { store, uid } = openItem()
    store.close(uid, 'done', 'shipped', AGENT)
    const runtime = runtimeFor(store)

    await expect(
      (async () =>
        resolveLocalDispatchSendTarget({
          ctx: { runtime } as FollowUpContext,
          runtime,
          db: db!,
          addressedDispatchId: dispatch.id,
          from: 'term_owner',
          params: { subject: SUBJECT, body: BODY },
          forItem: '1',
          planFollowUp: () => undefined
        }))()
    ).rejects.toThrow('Item 1 is done. Nothing was sent.')
    expect(db!.getUnreadMessages(`item-queue:${dispatch.id}`)).toEqual([])
  })
})
