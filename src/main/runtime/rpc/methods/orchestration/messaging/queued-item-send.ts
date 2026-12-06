import { BOT_ITEM_LIMITS, isOpenBotItemStatus } from '../../../../../../shared/bots/bot-items'
import { dispatchItemUid } from '../../../../../bots/bot-item-dispatch-facts'
import { BotItemError } from '../../../../../bots/bot-item-error'
import { resolveItem } from '../../bots-items-write-support'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { markUnreadFollowUpMail } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { FollowUpContext, WorkerFollowUpPlan } from './worker-follow-up'

/** Mailbox a busy worker's item send waits on, off the worker's check, until its report. */
export function queuedItemMailbox(dispatchId: string): string {
  return `item-queue:${dispatchId}`
}

/** The item number a queued send stored beside the caller's payload, if this mail is one. */
export function queuedItemNumber(payload: string | null | undefined): string | undefined {
  if (!payload) {
    return undefined
  }
  try {
    const parsed = JSON.parse(payload) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return undefined
    }
    const value = (parsed as { queuedForItem?: unknown }).queuedForItem
    return typeof value === 'string' && /^\d+$/.test(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** A working local worker (`pending` or `dispatched`) that can take a queued item send. A finished
 *  worker follows up now; a dispatch that is not a worker stays on the refusal. */
export function busyLocalWorkerDispatch(
  db: OrchestrationDb,
  addressedDispatchId: string,
  plan: WorkerFollowUpPlan | undefined
): string | undefined {
  if (plan?.kind === 'start') {
    return undefined
  }
  const id = plan?.kind === 'steer' ? plan.dispatchId : addressedDispatchId
  const row = db.getDispatchContextById(id)
  if (!row || (row.status !== 'pending' && row.status !== 'dispatched')) {
    return undefined
  }
  if (db.getFederatedDispatch(id) || !db.getWorkerDispatch(id)) {
    return undefined
  }
  return id
}

/** Holds the message until the worker reports, and records it on the item now. */
export async function queueBusyItemSend(args: {
  ctx: FollowUpContext
  db: OrchestrationDb
  dispatchId: string
  from: string
  forItem: string
  message: { subject: string; body?: string; type?: string; payload?: string }
}): Promise<{ kind: 'queued'; receipt: Record<string, unknown> }> {
  const { ctx, db, dispatchId, from, forItem } = args
  const store = ctx.runtime.botItems.store()
  const item = await resolveItem(store, forItem)
  if (!isOpenBotItemStatus(item.status)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Item ${item.number} is ${item.status}. Nothing was sent.`,
      { effectsApplied: false }
    )
  }
  const origin = dispatchItemUid(db, dispatchId)
  const linked = await store.itemsLinking('dispatch', [dispatchId], 2)
  if ((origin !== null && origin !== item.uid) || linked.some((uid) => uid !== item.uid)) {
    throw new OrchestrationError(
      'invalid_argument',
      `This worker has worked for another item, so it can't take work for item ${item.number}. Start one for it with \`orchestration worker-start --item ${item.number}\`. Nothing was sent.`,
      { effectsApplied: false }
    )
  }
  const dispatch = db.getDispatchContextById(dispatchId)
  const note = queuedItemNote(dispatchId, args.message.subject, args.message.body)
  const message = db.insertMessage({
    from,
    to: queuedItemMailbox(dispatchId),
    subject: args.message.subject,
    body: args.message.body,
    // Only status, dispatch, and handoff continue after a report.
    type:
      args.message.type === 'dispatch' || args.message.type === 'handoff'
        ? args.message.type
        : 'status',
    payload: payloadWithQueuedItem(args.message.payload, String(item.number)),
    runId: dispatch?.run_id
  })
  try {
    await store.orcaComment(item.uid, note, 'queued-send')
  } catch (error) {
    db.db.prepare('DELETE FROM messages WHERE id = ?').run(message.id)
    if (error instanceof BotItemError) {
      throw new OrchestrationError('invalid_argument', `${error.message} Nothing was sent.`, {
        effectsApplied: false
      })
    }
    throw error
  }
  return {
    kind: 'queued',
    receipt: {
      relay: {
        messageId: message.id,
        sequence: message.sequence,
        dispatchId,
        destination: 'worker',
        accepted: true
      },
      next: `Recorded on item ${item.number}. Its follow-up starts when Dispatch ${dispatchId} reports.`
    }
  }
}

/** Item sends held off a busy worker become the mail its report continues. */
export function releaseQueuedItemMail(db: OrchestrationDb, dispatchId: string): number {
  const moved = db.db
    .prepare(
      `UPDATE messages SET to_handle = ?
        WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'`
    )
    .run(`dispatch:${dispatchId}`, queuedItemMailbox(dispatchId))
  if (Number(moved.changes) > 0) {
    markUnreadFollowUpMail(db, dispatchId)
  }
  return Number(moved.changes)
}

function queuedItemNote(dispatchId: string, subject: string, body: string | undefined): string {
  const header = `Queued for Dispatch ${dispatchId} while its worker is still working.`
  const full = [header, subject.trim(), body?.trim() ?? '']
    .filter((part) => part.length > 0)
    .join('\n\n')
  if (full.length <= BOT_ITEM_LIMITS.text) {
    return full
  }
  const short = [header, subject.trim(), 'The full message is queued for that worker.']
    .filter((part) => part.length > 0)
    .join('\n\n')
  return short.length <= BOT_ITEM_LIMITS.text ? short : header
}

function payloadWithQueuedItem(payload: string | undefined, itemNumber: string): string {
  if (!payload) {
    return JSON.stringify({ queuedForItem: itemNumber })
  }
  try {
    const parsed = JSON.parse(payload) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return JSON.stringify({ ...parsed, queuedForItem: itemNumber })
    }
  } catch {
    // The caller's payload is not JSON; keep it beside the item number.
  }
  return JSON.stringify({ payload, queuedForItem: itemNumber })
}
