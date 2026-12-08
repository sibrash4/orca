// What a failed CLI update shows: the updater's output, and npm's real error when min-release-age hid it.

import { runProcess } from '@orca/process-host'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { AGENT_CLI_PRODUCT_NAMES } from '../../shared/agent-launch/installation/agent-cli-product-names'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { getSpawnArgsForWindows } from '../../shared/shell/launch/windows-batch-spawn'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { resolveWindowsCommand } from '../windows/windows-command-paths'
import { isNpmInstall } from './agent-cli-update-agents'
import { plainUpdaterOutput } from './agent-cli-updater-output'

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/
const RELEASE_AGE = 'with a date before'
const PROBE_TIMEOUT_MS = 10_000
const PROBE_OUTPUT_BYTES = 16 * 1024

/** The failure dialog's text: npm's min-release-age error first, then the updater output and version note. */
export async function agentCliUpdateFailureOutput(input: {
  agent: AgentCliUpdateAgent
  output: string
  location: string
  version: string | null
  latest: string | null
  realPath: string
  cwd: string
  env: Record<string, string>
}): Promise<string> {
  const releaseAge =
    input.latest && isNpmInstall(input.realPath) && !input.output.includes(RELEASE_AGE)
      ? await npmMinReleaseAgeError(input.realPath, input.latest, input.cwd, input.env)
      : null
  const reads = versionReadNote(input.agent, input.location, input.version, input.latest)
  return [releaseAge, input.output, reads].filter(Boolean).join('\n\n')
}

function npmPackageName(realPath: string): string | null {
  const match = /[/\\]node_modules[/\\](@[^/\\]+[/\\][^/\\]+|[^/\\]+)(?:[/\\]|$)/.exec(realPath)
  const name = match?.[1]?.replaceAll('\\', '/')
  return name && PACKAGE_NAME.test(name) ? name : null
}

/** npm's own error when this version is too new for `min-release-age` or `before`; null otherwise. */
async function npmMinReleaseAgeError(
  realPath: string,
  version: string,
  cwd: string,
  env: Record<string, string>
): Promise<string | null> {
  const pkg = npmPackageName(realPath)
  if (!pkg || !VERSION.test(version)) {
    return null
  }
  const viewArgs = ['view', `${pkg}@${version}`, 'version', '--prefer-online']
  let program: string
  let args: string[]
  try {
    const spawned = getSpawnArgsForWindows(resolveWindowsCommand('npm', env), viewArgs)
    program = spawned.spawnCmd
    args = spawned.spawnArgs
  } catch {
    return null
  }
  try {
    const result = await runProcess(
      {
        program,
        args,
        cwd,
        env,
        timeoutMs: PROBE_TIMEOUT_MS,
        maxOutputBytes: PROBE_OUTPUT_BYTES
      },
      'tail'
    )
    if (result.code === 0) {
      return null
    }
    return releaseAgeErrorText(plainUpdaterOutput(`${result.stdout}\n${result.stderr}`))
  } catch {
    return null
  }
}

/** Puts npm's "with a date before …" line first; the failure dialog announces that line. */
function releaseAgeErrorText(text: string): string | null {
  if (!text.includes(RELEASE_AGE)) {
    return null
  }
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  const index = lines.findIndex((line) => line.includes(RELEASE_AGE))
  if (index > 0) {
    const [line] = lines.splice(index, 1)
    if (line) {
      lines.unshift(line)
    }
  }
  return lines.join('\n')
}

// In this host's UI language, as its notifications are; a headless host sends the English.
function versionReadNote(
  agent: AgentCliUpdateAgent,
  location: string,
  version: string | null,
  latest: string | null
): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const product = AGENT_CLI_PRODUCT_NAMES[agent]
  if (!version) {
    return translate(
      'agentCliUpdate.unreadAfterUpdate',
      'Orca could not read the version of {{location}} after the update.',
      { location }
    )
  }
  if (!latest) {
    return translate(
      'agentCliUpdate.readsVersion',
      'Orca reads {{agent}} {{version}} from {{location}}.',
      { agent: product, version, location }
    )
  }
  return translate(
    'agentCliUpdate.readsBehindLatest',
    'Orca reads {{agent}} {{version}} from {{location}}; the latest release is {{latest}}.',
    { agent: product, version, location, latest }
  )
}
