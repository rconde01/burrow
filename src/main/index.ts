import { stat } from 'node:fs/promises'
import { join, normalize, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, desktopCapturer, net, protocol, session, shell } from 'electron'
import { MODEL_PROTOCOL } from '../shared/api'
import { AudioStore } from './audio'
import { Store } from './db'
import { registerIpc } from './ipc'
import { LlmService } from './llm'
import { ModelManager } from './models'
import { NotesFolder } from './notes-folder'

// Ask the OS for the discrete / high-performance GPU on multi-GPU machines (laptops with an
// integrated + discrete GPU). WebGPU adapters are also requested with powerPreference
// 'high-performance' in the renderer.
app.commandLine.appendSwitch('force_high_performance_gpu')

// SharedArrayBuffer lets onnxruntime-web use multi-threaded WASM when WebGPU is unavailable.
const features = ['SharedArrayBuffer']
if (process.platform === 'darwin') {
  // System audio loopback for getDisplayMedia: ScreenCaptureKit (macOS 13+) and the CoreAudio
  // tap (macOS 14.2+). Windows supports loopback without flags.
  features.push('MacLoopbackAudioForScreenShare', 'MacCatapLoopbackAudioForScreenShare')
}
if (process.platform === 'linux') {
  // WebGPU is still behind a flag on Linux in Chromium.
  features.push('Vulkan', 'PulseaudioLoopbackForScreenShare')
  app.commandLine.appendSwitch('enable-unsafe-webgpu')
}
app.commandLine.appendSwitch('enable-features', features.join(','))

// Lets tests run against a throwaway profile (BURROW_MODELS_DIR can still point at real models).
if (process.env.BURROW_USER_DATA) app.setPath('userData', process.env.BURROW_USER_DATA)

protocol.registerSchemesAsPrivileged([
  {
    scheme: MODEL_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'Burrow',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  window.once('ready-to-show', () => window.show())

  // Open links in the user's browser and never navigate the app window away.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  return window
}

/** Serves downloaded model files to transformers.js in the renderer. */
function registerModelProtocol(modelsDir: string): void {
  protocol.handle(MODEL_PROTOCOL, async (request) => {
    const { pathname } = new URL(request.url)
    const file = normalize(join(modelsDir, decodeURIComponent(pathname)))
    const rel = relative(modelsDir, file)
    if (rel.startsWith('..') || rel.split(sep).includes('..')) {
      return new Response('Forbidden', { status: 403 })
    }
    const [response, info] = await Promise.all([
      net.fetch(pathToFileURL(file).toString()).catch(() => null),
      stat(file).catch(() => null),
    ])
    if (!response?.ok || !info) return new Response('Not found', { status: 404 })
    const headers = new Headers(response.headers)
    // Without a length, transformers.js regrows its buffer for every chunk it reads, which
    // turns loading a few hundred MB into minutes.
    headers.set('Content-Length', String(info.size))
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Cross-Origin-Resource-Policy', 'cross-origin')
    return new Response(response.body, { status: 200, headers })
  })
}

/** Grants mic access and routes getDisplayMedia to system-audio loopback without a picker. */
function configureMediaCapture(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media' || permission === 'display-capture')
  })
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen'] })
        .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
        .catch(() => callback({}))
    },
    { useSystemPicker: false },
  )
}

void app.whenReady().then(() => {
  const userData = app.getPath('userData')
  const store = new Store(join(userData, 'burrow.db'))
  const audio = new AudioStore(join(userData, 'audio'))
  const notesFolder = new NotesFolder(store, () => store.getSettings())
  store.onChange = (meetingId) => notesFolder.schedule(meetingId)
  const models = new ModelManager(
    process.env.BURROW_MODELS_DIR ?? join(userData, 'models'),
    (url, init) => net.fetch(url, init),
  )
  const llm = new LlmService(models, () => store.getSettings())

  registerModelProtocol(models.modelsDir)
  configureMediaCapture()
  registerIpc({ store, audio, notesFolder, models, llm })
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting) return
    // Write pending note changes to the notes folder before closing the database.
    event.preventDefault()
    quitting = true
    void notesFolder.flush().finally(() => {
      llm.dispose()
      store.close()
      app.quit()
    })
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
