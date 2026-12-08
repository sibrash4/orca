/** Refusals for an orchestration party named by its Orca agent session id; each applies no effects. */
export const ORCHESTRATION_SESSION_CALLER_ERROR_CODES = {
  /** The request crossed a host boundary (a paired client, SSH, or WSL); session identity is same-host only. */
  hostBoundary: 'session_caller_host_boundary',
  /** No Orca agent session with that id exists on this host. */
  unknown: 'session_caller_unknown',
  /** The id is a provider's own session id, which rotates on `/clear`; the refusal names the Orca id. */
  providerId: 'session_caller_provider_id',
  /** The session exists but has no live owner here: released, switching owners, or unreconciled. */
  notLive: 'session_caller_not_live',
  /** The id names a terminal agent, which mail cannot reach by id yet. */
  terminalAgent: 'session_caller_terminal_agent',
  /** A request with no session id named a chat's address as its caller. */
  chatNotDeclarable: 'session_caller_chat_not_declarable',
  /** send/reply claimed a live chat without its tool token or the spawn token its own process holds. */
  toolCallerEnded: 'session_tool_caller_ended'
} as const

/** Same sentence the CLI uses when a presented tool token names no live chat. */
export const SESSION_TOOL_CALLER_ENDED_MESSAGE =
  "This command's chat process has ended in Orca (the chat closed or restarted, or Orca did), so it ran nothing. Run it again from the chat."
