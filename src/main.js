const { app, BrowserWindow, Tray, Menu, nativeImage, shell, ipcMain, Notification } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) { app.quit(); process.exit(0) }

const CONFIG_DIR = path.join(os.homedir(), '.codexium-bridge')
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json')
const LOG_FILE = path.join(CONFIG_DIR, 'bridge.log')

function ensureDirs() {
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true })
}

function log(level, msg) {
  const line = `[${new Date().toISOString()}] [${level}] ${msg}`
  console.log(line)
  try { fs.appendFileSync(LOG_FILE, line + '\n') } catch (_) { }
}

const DEFAULT_CONFIG = {
  serverUrl: 'wss://demo.codexiumpos.store/ws/print-bridge',
  apiKey: '',
  shopId: '',
  printerName: '',
  paperWidthMm: 80,
  autoReconnect: true,
  reconnectIntervalMs: 5000,
  launchAtLogin: true
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }
    }
  } catch (e) { log('WARN', 'Could not read config: ' + e.message) }
  return { ...DEFAULT_CONFIG }
}

function saveConfig(cfg) {
  ensureDirs()
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2))
}

let tray = null
let win = null
let bridgeModule = null
let bridgeStatus = 'disconnected'

function getTrayIcon(status) {
  const iconPath = path.join(__dirname, '..', 'assets',
    status === 'connected' ? 'tray-connected.png' :
      status === 'connecting' ? 'tray-connecting.png' :
        'tray-disconnected.png')
  if (fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath)
    return process.platform === 'darwin' ? img.resize({ width: 16, height: 16 }) : img
  }
  const fallback = path.join(__dirname, '..', 'assets', 'icon.png')
  if (fs.existsSync(fallback)) return nativeImage.createFromPath(fallback)
  return nativeImage.createEmpty()
}

function startBridge(config) {
  try {
    if (bridgeModule) {
      try { bridgeModule.stop() } catch (_) { }
    }
    bridgeModule = require('./bridge')
    bridgeModule.start(config, (status, detail) => {
      bridgeStatus = status
      updateTray()
      if (win && !win.isDestroyed()) {
        win.webContents.send('bridge-status', { status, detail })
      }
      if (status === 'connected') {
        showNotification('Print Bridge Connected', 'Connected to ' + config.serverUrl)
      }
    })
  } catch (e) {
    log('ERROR', 'Bridge start error: ' + e.message)
  }
}

function stopBridge() {
  try { if (bridgeModule) bridgeModule.stop() } catch (_) { }
}

function showNotification(title, body) {
  if (Notification.isSupported()) {
    new Notification({
      title,
      body,
      icon: path.join(__dirname, '..', 'assets', 'icon.png')
    }).show()
  }
}

function updateTray() {
  if (!tray) return
  tray.setImage(getTrayIcon(bridgeStatus))
  const label = bridgeStatus === 'connected' ? '● Connected' :
    bridgeStatus === 'connecting' ? '◌ Connecting...' : '○ Disconnected'
  tray.setToolTip('Codexium Print Bridge — ' + label)
  tray.setContextMenu(buildMenu())
}

function buildMenu() {
  return Menu.buildFromTemplate([
    { label: 'Codexium Print Bridge', enabled: false },
    {
      label: bridgeStatus === 'connected' ? '● Connected' :
        bridgeStatus === 'connecting' ? '◌ Connecting...' : '○ Disconnected',
      enabled: false
    },
    { type: 'separator' },
    { label: 'Open Settings', click: () => openWindow() },
    { label: 'View Log', click: () => shell.openPath(LOG_FILE) },
    { type: 'separator' },
    { label: 'Reconnect', click: () => { stopBridge(); startBridge(loadConfig()) } },
    { type: 'separator' },
    { label: 'Quit', click: () => { stopBridge(); app.quit() } }
  ])
}

function createTray() {
  tray = new Tray(getTrayIcon('disconnected'))
  tray.setToolTip('Codexium Print Bridge')
  tray.setContextMenu(buildMenu())
  tray.on('click', () => openWindow())
  tray.on('double-click', () => openWindow())
}

function openWindow() {
  if (win && !win.isDestroyed()) { win.show(); win.focus(); return }

  win = new BrowserWindow({
    width: 520,
    height: 640,
    resizable: false,
    title: 'Codexium Print Bridge',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    },
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#ffffff'
  })

  win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'))
  win.on('closed', () => { win = null })

  if (process.platform === 'darwin') app.dock.hide()
}

ipcMain.handle('get-config', () => loadConfig())
ipcMain.handle('get-log', () => {
  try {
    if (!fs.existsSync(LOG_FILE)) return 'No log yet.'
    return fs.readFileSync(LOG_FILE, 'utf8').split('\n').slice(-80).join('\n')
  } catch (_) { return 'Could not read log.' }
})
ipcMain.handle('open-log-file', () => shell.openPath(LOG_FILE))
ipcMain.handle('reconnect', () => {
  stopBridge(); setTimeout(() => startBridge(loadConfig()), 500)
  return { success: true }
})
ipcMain.handle('get-status', () => ({
  status: bridgeStatus,
  platform: process.platform,
  hostname: os.hostname(),
  version: app.getVersion()
}))
ipcMain.handle('get-printers', () => {
  return new Promise((resolve) => {
    const { exec } = require('child_process')
    if (process.platform === 'win32') {
      exec(`powershell -Command "Get-Printer | Select-Object -ExpandProperty Name"`, (err, out) => {
        resolve(err ? [] : out.split('\n').map(l => l.trim()).filter(Boolean))
      })
    } else {
      exec(`lpstat -a 2>/dev/null | awk '{print $1}'`, (err, out) => {
        resolve(err ? [] : out.split('\n').map(l => l.trim()).filter(Boolean))
      })
    }
  })
})
ipcMain.handle('save-config', (_, cfg) => {
  saveConfig(cfg)
  app.setLoginItemSettings({
    openAtLogin: cfg.launchAtLogin !== false,
    openAsHidden: true,
    name: 'Codexium Print Bridge'
  })
  stopBridge()
  setTimeout(() => startBridge(loadConfig()), 500)
  return { success: true }
})

app.whenReady().then(() => {
  ensureDirs()
  log('INFO', `Starting on ${process.platform} ${os.arch()} v${app.getVersion()}`)
  if (process.platform === 'darwin') app.dock.hide()
  app.on('window-all-closed', (e) => e.preventDefault())
  createTray()
  const config = loadConfig()
  if (!config.serverUrl) {
    log('INFO', 'First run — opening setup window')
    openWindow()
  } else {
    startBridge(config)
  }
  app.setLoginItemSettings({
    openAtLogin: config.launchAtLogin !== false,
    openAsHidden: true,
    name: 'Codexium Print Bridge'
  })
})

app.on('second-instance', () => openWindow())
app.on('before-quit', () => stopBridge())
