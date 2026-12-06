import { statSync } from 'node:fs'
import { join } from 'node:path'
import { APP_ID } from '@shared/constants'

const EXECUTABLE_NAME = 'studynext-reminder.exe'

export function packagedCompanionReminderPath(resourcesPath: string): string {
  return join(resourcesPath, 'companion', EXECUTABLE_NAME)
}

export function resolveCompanionReminderExecutable(
  options: { packaged?: boolean; resourcesPath?: string; repoRoot?: string } = {}
): string | null {
  const resourcesPath = options.resourcesPath ?? process.resourcesPath
  if (options.packaged && !resourcesPath) return null
  const path = options.packaged
    ? packagedCompanionReminderPath(resourcesPath)
    : join(options.repoRoot ?? process.cwd(), 'companion', 'reminder-go', 'dist', EXECUTABLE_NAME)
  try {
    return statSync(path).isFile() ? path : null
  } catch {
    return null
  }
}

function quoteWindowsArgument(value: string): string {
  // Windows doubles backslashes immediately before a quote, including the
  // closing quote when a path ends in a backslash.
  return `"${value.replace(/(\\*)("|$)/g, (_, slashes: string, quote: string) => `${slashes}${slashes}${quote ? '\\"' : ''}`)}"`
}

export function buildCompanionReminderArguments(input: {
  dataDir: string
  taskName: string
  appId?: string
  iconPath?: string | null
}): string {
  const argumentsList = [
    '--check-reminders',
    '--data-dir',
    quoteWindowsArgument(input.dataDir),
    '--task-name',
    quoteWindowsArgument(input.taskName),
    '--app-id',
    quoteWindowsArgument(input.appId ?? APP_ID)
  ]
  if (input.iconPath) argumentsList.push('--icon-path', quoteWindowsArgument(input.iconPath))
  return argumentsList.join(' ')
}
