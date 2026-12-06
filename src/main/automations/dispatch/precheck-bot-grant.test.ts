import { EventEmitter } from 'node:events'
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import type * as ChildProcessModule from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { PRECHECK_BOT_GRANT_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Store } from '../../persistence/loading-store/store'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import { botIdForPrecheckGrant, revokePrecheckBotGrant } from '../../bots/bot-precheck-grant'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: vi.fn() }
})

import { runAutomationRequestPrecheck } from './automation-dispatch-request'

const seen: (string | undefined)[] = []
let namedBot: string | null = null

afterEach(() => {
  vi.mocked(spawn).mockReset()
  seen.length = 0
  namedBot = null
  delete process.env[PRECHECK_BOT_GRANT_ENV]
})

function closingChild(): ChildProcess {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const child = Object.assign(new EventEmitter(), { stdout, stderr, kill: () => true })
  queueMicrotask(() => child.emit('close', 0))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runner only listens on stdout, stderr, and close.
  return child as ChildProcess
}

function precheckOf(
  id: string,
  target: AutomationRunTargetResult
): ReturnType<typeof runAutomationRequestPrecheck> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck reads only id, precheck, and the execution target.
  const automation = {
    id,
    precheck: { command: 'orca slack read slack:T1:C1 --limit 1', timeoutSeconds: 30 },
    executionTargetType: 'local',
    executionTargetId: 'local'
  } as Automation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck reads only these two store methods.
  const store = {
    listAutomations: () => [automation],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck reads only id and trigger.
    listAutomationRuns: () => [{ id: 'run-1', trigger: 'scheduled' } as AutomationRun]
  } as unknown as Store
  return runAutomationRequestPrecheck(store, id, 'run-1', () => target)
}

it('gives only a bot automation precheck a grant for that bot, and drops it when the command ends', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub serves runLocalPrecheck's (command, options) overload.
  vi.mocked(spawn).mockImplementation(((_command: string, options: SpawnOptions) => {
    const grant = options.env?.[PRECHECK_BOT_GRANT_ENV]
    seen.push(grant)
    if (grant) {
      namedBot = botIdForPrecheckGrant(grant)
    }
    return closingChild()
  }) as typeof spawn)
  process.env[PRECHECK_BOT_GRANT_ENV] = 'stale-grant'

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck reads cwd and bot.id.
  await precheckOf('auto-bot', {
    ok: true,
    cwd: '/bots/scout',
    bot: { id: 'bot-1' },
    workspaceId: 'folder:f1',
    runsIn: 'new'
  } as AutomationRunTargetResult)
  const grant = seen[0]
  if (!grant) {
    throw new Error('bot precheck spawned without a grant')
  }
  expect(namedBot).toBe('bot-1')
  expect(grant).not.toBe('stale-grant')
  expect(botIdForPrecheckGrant(grant)).toBeNull()
  revokePrecheckBotGrant(grant)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a project target has no bot.
  await precheckOf('auto-repo', {
    ok: true,
    cwd: '/repo',
    repo: { id: 'r1', path: '/repo' }
  } as AutomationRunTargetResult)
  expect(seen[1]).toBeUndefined()
})
