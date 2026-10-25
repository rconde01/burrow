import { homedir } from 'node:os'
import { join } from 'node:path'

function defaultModelsDir(): string {
  if (process.platform === 'win32') return join(process.env.APPDATA ?? '', 'burrow', 'models')
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'burrow', 'models')
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'burrow', 'models')
}

/** Models used by tests: BURROW_MODELS_DIR, or the app's normal model folder. */
export const modelsDir = process.env.BURROW_MODELS_DIR ?? defaultModelsDir()
