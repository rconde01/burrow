import { _electron as electron, type ElectronApplication } from '@playwright/test'

/**
 * Launches Burrow from the build in out/, or the packaged executable in BURROW_EXECUTABLE
 * (e.g. release/win-unpacked/Burrow.exe) to test an installer build.
 */
export function launchApp(
  env: Record<string, string>,
  args: string[] = [],
): Promise<ElectronApplication> {
  const executablePath = process.env.BURROW_EXECUTABLE
  return electron.launch({
    ...(executablePath ? { executablePath, args } : { args: ['.', ...args] }),
    env: { ...process.env, ...env } as Record<string, string>,
  })
}
