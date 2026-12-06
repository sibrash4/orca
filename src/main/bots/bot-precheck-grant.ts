// A bot automation's precheck runs before its chat exists. The token names that bot to this host
// until the precheck process ends; it is not a session, and knowing it is the same local-user
// capability as knowing a live bot session id.
import { randomBytes } from 'node:crypto'

const grants = new Map<string, string>()

export function issuePrecheckBotGrant(botId: string): string {
  const token = randomBytes(32).toString('base64url')
  grants.set(token, botId)
  return token
}

/** The bot this host's still-live precheck token names; null when it was never issued or has ended. */
export function botIdForPrecheckGrant(token: string): string | null {
  return grants.get(token) ?? null
}

export function revokePrecheckBotGrant(token: string): void {
  grants.delete(token)
}
