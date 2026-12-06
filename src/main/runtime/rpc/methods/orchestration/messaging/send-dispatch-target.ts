import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  assertDispatchMailboxDeliverable,
  resolveRunBoundDispatchRecipient,
  type SendRecipientWarning
} from './recipient-routing'
import { busyLocalWorkerDispatch, queueBusyItemSend } from './queued-item-send'
import {
  assertFollowUpForItem,
  startWorkerFollowUp,
  type FollowUpContext,
  type WorkerFollowUpOutcome,
  type WorkerFollowUpPlan
} from './worker-follow-up'
import { passHeldWorkerMail } from './settled-worker-follow-through'

export type ResolvedDispatchSendTarget =
  | { kind: 'started'; receipt: Record<string, unknown> }
  | { kind: 'queued'; receipt: Record<string, unknown> }
  | { kind: 'deliver'; dispatchId: string }

/** Resolves a local `dispatch:<id>` send: starts a follow-up for a finished worker, or returns the
 *  active Dispatch synchronously so the caller checks deliverability and inserts without awaiting. */
export function resolveLocalDispatchSendTarget(args: {
  ctx: FollowUpContext
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  addressedDispatchId: string
  from: string
  params: { subject: string; body?: string; type?: string; payload?: string; forQuestion?: string }
  forItem: string | undefined
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
}): ResolvedDispatchSendTarget | Promise<ResolvedDispatchSendTarget> {
  const { ctx, db, from, params, forItem, addressedDispatchId } = args
  const plan = args.planFollowUp(addressedDispatchId)
  const busyId = forItem ? busyLocalWorkerDispatch(db, addressedDispatchId, plan) : undefined
  if (forItem && busyId) {
    return queueBusyItemSend({
      ctx,
      db,
      dispatchId: busyId,
      from,
      forItem,
      message: params
    })
  }
  assertFollowUpForItem(forItem, plan?.kind === 'start')
  // Only a settled worker awaits; mail to a working one stays synchronous until it is inserted.
  if (plan?.kind === 'start') {
    return finishStartedFollowUp(
      ctx,
      db,
      forItem,
      from,
      params,
      startWorkerFollowUp({
        ctx,
        db,
        plan,
        from,
        message: params,
        forItem,
        forQuestion: params.forQuestion
      })
    )
  }
  return { kind: 'deliver', dispatchId: plan?.dispatchId ?? addressedDispatchId }
}

/** Validates an active local Dispatch mailbox and resolves any nested-coordinator Run redirect. */
export function resolveDeliverableLocalDispatch(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  explicitRunId?: string
): { to: string; runId?: string; warning?: SendRecipientWarning } {
  assertDispatchMailboxDeliverable(runtime, db, dispatchId)
  const runBound = resolveRunBoundDispatchRecipient(runtime, db, dispatchId, explicitRunId)
  return runBound
    ? { to: runBound.to, runId: runBound.runId, warning: runBound.warning }
    : { to: `dispatch:${dispatchId}` }
}

async function finishStartedFollowUp(
  ctx: FollowUpContext,
  db: OrchestrationDb,
  forItem: string | undefined,
  from: string,
  message: { subject: string; body?: string; type?: string; payload?: string },
  pending: Promise<WorkerFollowUpOutcome>
): Promise<ResolvedDispatchSendTarget> {
  const followUp = await pending
  // The worker took other work before this follow-up claimed it. Hold the item send for its report.
  if (forItem && followUp.kind === 'steer') {
    return queueBusyItemSend({
      ctx,
      db,
      dispatchId: followUp.dispatchId,
      from,
      forItem,
      message
    })
  }
  assertFollowUpForItem(forItem, followUp.kind === 'started')
  // The mail started the worker's next turn itself, so nothing holds it; `next` stays last.
  if (followUp.kind === 'started') {
    if (typeof followUp.receipt.dispatchId === 'string') {
      passHeldWorkerMail(ctx.runtime, db, followUp.receipt.dispatchId)
    }
    return { kind: 'started', receipt: followUp.receipt }
  }
  return { kind: 'deliver', dispatchId: followUp.dispatchId }
}
