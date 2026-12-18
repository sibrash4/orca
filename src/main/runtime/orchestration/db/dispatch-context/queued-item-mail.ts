import type { OrchestrationDb } from '../orchestration-db'

const QUEUED_ITEM_MAILBOX_PREFIX = 'item-queue:'

/** Mailbox a busy worker's item send waits on, off the worker's check, until its report. */
export function queuedItemMailbox(dispatchId: string): string {
  return `${QUEUED_ITEM_MAILBOX_PREFIX}${dispatchId}`
}

/** Moves held item sends onto the worker's own mailbox. In the report's or stop's own transaction,
 *  before its unread mail is marked, so a restart finds them there. */
export function releaseQueuedItemMail(db: OrchestrationDb, dispatchId: string): number {
  const moved = db.db
    .prepare(
      `UPDATE messages SET to_handle = ?
        WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'`
    )
    .run(`dispatch:${dispatchId}`, queuedItemMailbox(dispatchId))
  return Number(moved.changes)
}

/** Dispatches no longer working that still hold item sends: a settlement this mail predates missed them. */
export function listSettledQueuedItemDispatches(db: OrchestrationDb): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this projection selects exactly the id column.
  const rows = db.db
    .prepare(
      `SELECT DISTINCT dispatch_contexts.id AS id FROM messages
         JOIN dispatch_contexts ON messages.to_handle = '${QUEUED_ITEM_MAILBOX_PREFIX}' || dispatch_contexts.id
        WHERE messages.read = 0 AND messages.delivery_contract = 'current_delivery'
          AND dispatch_contexts.status NOT IN ('pending', 'dispatched')`
    )
    .all() as { id: string }[]
  return rows.map((row) => row.id)
}
