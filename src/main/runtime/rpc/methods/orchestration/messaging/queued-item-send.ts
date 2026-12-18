import { BOT_ITEM_LIMITS, isOpenBotItemStatus } from '../../../../../../shared/bots/bot-items'
import { dispatchItemUid } from '../../../../../bots/bot-item-dispatch-facts'
import { BotItemError } from '../../../../../bots/bot-item-error'
import { itemsWriter } from '../../bots-items-caller'
import { resolveItem } from '../../bots-items-write-support'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type {
  MessagePriority,
  MessageRow
} from '../../../../orchestration/db/orchestration-records'
import {
  queuedItemMailbox,
  releaseQueuedItemMail
} from '../../../../orchestration/db/dispatch-context/queued-item-mail'
import { markUnreadFollowUpMail } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { workerMailSenderCaller } from './worker-mail-sender-caller'
import type { FollowUpContext, WorkerFollowUpPlan } from './worker-follow-up'

export type QueuedSendMessage = {
  subject: string
  body?: string
  type?: string
  payload?: string
  priority?: MessagePriority
  threadId?: string
  forQuestion?: string
}

/** What a held send asked for, stored beside the caller's payload. */
export type QueuedItemSend = { item: string; question: string | undefined }

/** The item (and question) a queued send stored beside the caller's payload, if this mail is one. */
export function queuedItemSendOf(payload: string | null | undefined): QueuedItemSend | undefined {
  const parsed = parseObject(payload)
  const item = parsed?.queuedForItem
  if (typeof item !== 'string' || !/^\d+$/.test(item)) {
    return undefined
  }
  const question = parsed?.queuedForQuestion
  return { item, question: typeof question === 'string' ? question : undefined }
}

/** The held send a report continues, and whom it continues as: its sender passed the item check when queued. */
export function firstQueuedItemSend(
  unread: readonly MessageRow[]
): (QueuedItemSend & { message: MessageRow }) | undefined {
  for (const message of unread) {
    const queued = queuedItemSendOf(message.payload)
    if (queued) {
      return { ...queued, message }
    }
  }
  return undefined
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
  if (!isWorking(db, id)) {
    return undefined
  }
  if (db.getFederatedDispatch(id) || !db.getWorkerDispatch(id)) {
    return undefined
  }
  return id
}

/** Holds the message until the worker reports, and records it on the item now. `settled`: the worker
 *  reported while this was checked, so the caller continues the released mail as the report would. */
export async function queueBusyItemSend(args: {
  ctx: FollowUpContext
  db: OrchestrationDb
  dispatchId: string
  from: string
  forItem: string
  message: QueuedSendMessage
}): Promise<{ kind: 'queued'; receipt: Record<string, unknown>; settled: boolean }> {
  const { ctx, db, dispatchId, from, forItem } = args
  const dispatch = db.getDispatchContextById(dispatchId)
  assertSenderCanStartItemFollowUp(ctx, db, from, dispatch?.run_id)
  const store = ctx.runtime.botItems.store()
  const item = await resolveItem(store, forItem)
  if (!isOpenBotItemStatus(item.status)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Item ${item.number} is ${item.status}. Nothing was sent.`,
      { effectsApplied: false }
    )
  }
  const itemNumber = String(item.number)
  const otherItem = () =>
    new OrchestrationError(
      'invalid_argument',
      `This worker has worked for another item, so it can't take work for item ${item.number}. Start one for it with \`orchestration worker-start --item ${item.number}\`. Nothing was sent.`,
      { effectsApplied: false }
    )
  const origin = dispatchItemUid(db, dispatchId)
  const linked = await store.itemsLinking('dispatch', [dispatchId], 2)
  if ((origin !== null && origin !== item.uid) || linked.some((uid) => uid !== item.uid)) {
    throw otherItem()
  }
  // One follow-up answers for one item, so an unlinked worker holds sends for only one.
  const heldFor = () => firstQueuedItemSend(db.getUnreadMessages(queuedItemMailbox(dispatchId)))
  const heldBefore = heldFor()
  if (heldBefore && heldBefore.item !== itemNumber) {
    throw otherItem()
  }
  try {
    await store.orcaComment(
      item.uid,
      queuedItemNote(dispatchId, args.message.subject, args.message.body),
      'queued-send'
    )
  } catch (error) {
    if (error instanceof BotItemError) {
      throw new OrchestrationError('invalid_argument', `${error.message} Nothing was sent.`, {
        effectsApplied: false
      })
    }
    throw error
  }
  // Rechecked after the awaits: another item's send may have been held meanwhile.
  const held = heldFor()
  if (held && held.item !== itemNumber) {
    throw otherItem()
  }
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
    priority: args.message.priority,
    threadId: args.message.threadId,
    payload: payloadWithQueuedItem(args.message.payload, itemNumber, args.message.forQuestion),
    runId: dispatch?.run_id
  })
  // Its report settled during the awaits and released an empty queue; release this as it would have.
  const settled = !isWorking(db, dispatchId)
  if (settled && releaseQueuedItemMail(db, dispatchId) > 0) {
    markUnreadFollowUpMail(db, dispatchId)
  }
  return {
    kind: 'queued',
    settled,
    receipt: {
      relay: {
        messageId: message.id,
        sequence: message.sequence,
        dispatchId,
        destination: 'worker',
        accepted: true
      },
      ...(args.message.forQuestion !== undefined
        ? {
            forQuestion: {
              question: args.message.forQuestion,
              linked: false,
              why: `It is linked when the follow-up for item ${item.number} starts`
            }
          }
        : {}),
      next: settled
        ? `Recorded on item ${item.number}. Dispatch ${dispatchId} has reported, so its follow-up starts now.`
        : `Recorded on item ${item.number}. Its follow-up starts when Dispatch ${dispatchId} reports.`
    }
  }
}

function isWorking(db: OrchestrationDb, dispatchId: string): boolean {
  const status = db.getDispatchContextById(dispatchId)?.status
  return status === 'pending' || status === 'dispatched'
}

/** The follow-up starts later as the sender, and `--item` is honored only from a bot's own chat: refused
 *  now, before anything is sent, rather than after the report. */
function assertSenderCanStartItemFollowUp(
  ctx: FollowUpContext,
  db: OrchestrationDb,
  from: string,
  runId: string | undefined
): void {
  const caller = runId
    ? workerMailSenderCaller(db, { from_handle: from, run_id: runId })
    : undefined
  try {
    itemsWriter(sessionCallerOf(caller)?.sessionId ?? undefined, {
      runtime: ctx.runtime,
      pairedDeviceId: undefined
    })
  } catch (error) {
    if (error instanceof BotItemError) {
      throw new OrchestrationError(
        'invalid_argument',
        `Only a bot's own chat can give a working worker more work for an item: its follow-up starts for that chat once the worker reports. ${error.message} Nothing was sent.`,
        { effectsApplied: false }
      )
    }
    throw error
  }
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

function parseObject(payload: string | null | undefined): Record<string, unknown> | undefined {
  if (!payload) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    return isObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function payloadWithQueuedItem(
  payload: string | undefined,
  itemNumber: string,
  question: string | undefined
): string {
  const queued = {
    queuedForItem: itemNumber,
    ...(question !== undefined ? { queuedForQuestion: question } : {})
  }
  if (!payload) {
    return JSON.stringify(queued)
  }
  // A caller's payload that is not a JSON object is kept beside the item number.
  return JSON.stringify({ ...(parseObject(payload) ?? { payload }), ...queued })
}
