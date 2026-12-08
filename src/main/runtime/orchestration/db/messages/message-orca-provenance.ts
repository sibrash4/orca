import { OrchestrationError } from '../../orchestration-error'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'

export const BOT_SIDE_CHAT_NOTICE_SENDER = 'orca:side-chat'

const CALLER_OWNED_MARKERS = ['botRequest', 'botAnswer', 'orcaAttestedSender'] as const

function isPayloadRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function payloadObject(payload: string | undefined): Record<string, unknown> | null | undefined {
  if (!payload) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    return isPayloadRecord(parsed) ? { ...parsed } : undefined
  } catch {
    return undefined
  }
}

export function withProvenSendPayload<T extends { payload?: string }>(
  params: T,
  attested: boolean
): T {
  const payload = prepareCallerSendPayload(params.payload, attested)
  return payload === params.payload ? params : { ...params, payload }
}

/** Drop server-owned markers a caller passed in --payload, and stamp a chat whose send was proven. */
export function prepareCallerSendPayload(
  payload: string | undefined,
  attested: boolean
): string | undefined {
  const parsed = payloadObject(payload)
  if (parsed === undefined) {
    return payload
  }
  const body = parsed ?? {}
  const hadMarker = CALLER_OWNED_MARKERS.some((key) => key in body)
  if (!hadMarker && !attested) {
    return payload
  }
  for (const key of CALLER_OWNED_MARKERS) {
    delete body[key]
  }
  if (attested) {
    body.orcaAttestedSender = true
  }
  return Object.keys(body).length > 0 ? JSON.stringify(body) : undefined
}

/** Keep a server-built payload and mark that this reply's chat was proven. */
export function stampAttestedSender(payload: string | undefined): string {
  const parsed = payloadObject(payload)
  const body = parsed && parsed !== null ? parsed : {}
  body.orcaAttestedSender = true
  return JSON.stringify(body)
}

export type OrcaAuthoredMail = 'item-mail' | 'bot-request' | 'side-chat-notice'

/** The sender and payload of mail some caller wrote: it may not pose as Orca's own item mail or
 *  carry a bot request's field, which make a receiver admit the payload's image paths. */
export function callerMailProvenance(msg: {
  from: string
  payload?: string
  orcaAuthored?: OrcaAuthoredMail
}): string | undefined {
  const { from, payload, orcaAuthored } = msg
  if (orcaAuthored === 'item-mail' || orcaAuthored === 'side-chat-notice') {
    return payload
  }
  if (from === BOT_ITEM_MAIL_SENDER || from === BOT_SIDE_CHAT_NOTICE_SENDER) {
    throw new OrchestrationError('invalid_argument', `${from} is Orca's own sender.`)
  }
  if (orcaAuthored === 'bot-request' || !payload) {
    return payload
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return payload
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('botRequest' in parsed)) {
    return payload
  }
  return JSON.stringify(
    Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== 'botRequest'))
  )
}
