const WebSocket = require('ws')
const fs        = require('fs')
const os        = require('os')
const path      = require('path')
const { exec }  = require('child_process')

const TMP_DIR  = path.join(os.tmpdir(), 'codexium-bridge')
const LOG_FILE = path.join(os.homedir(), '.codexium-bridge', 'bridge.log')

let ws          = null
let reconnTimer = null
let running     = false
let currentCfg  = {}
let onStatus    = () => {}

function log(level, msg) {
  const line = `[${new Date().toISOString()}] [${level}] ${msg}`
  console.log(line)
  try { fs.appendFileSync(LOG_FILE, line + '\n') } catch (_) {}
}

function start(config, statusCallback) {
  currentCfg = config
  onStatus   = statusCallback || (() => {})
  running    = true
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true })
  connect()
}

function stop() {
  running = false
  if (reconnTimer) clearTimeout(reconnTimer)
  if (ws) { try { ws.terminate() } catch (_) {} }
  ws = null
}

module.exports = { start, stop }

function connect() {
  if (!currentCfg.serverUrl) {
    log('WARN', 'No serverUrl configured')
    onStatus('disconnected', 'Not configured')
    return
  }

  onStatus('connecting', currentCfg.serverUrl)
  log('INFO', `Connecting to ${currentCfg.serverUrl}`)

  const headers = {}
  if (currentCfg.apiKey) headers['x-api-key'] = currentCfg.apiKey
  if (currentCfg.shopId) headers['x-shop-id']  = currentCfg.shopId

  try {
    ws = new WebSocket(currentCfg.serverUrl, { headers, handshakeTimeout: 10000 })
  } catch (e) {
    log('ERROR', 'WS create failed: ' + e.message)
    scheduleReconnect()
    return
  }

  ws.on('open', () => {
    log('INFO', 'Connected')
    onStatus('connected', currentCfg.serverUrl)
    ws.send(JSON.stringify({
      type: 'register',
      platform: os.platform(),
      hostname: os.hostname(),
      shopId: currentCfg.shopId || '',
      printerName: currentCfg.printerName || 'default',
      version: '1.0.0'
    }))
  })

  ws.on('message', async (data) => {
    try {
      const msg = JSON.parse(data.toString())
      await handleMessage(msg)
    } catch (e) {
      log('ERROR', 'Message error: ' + e.message)
    }
  })

  ws.on('close', (code) => {
    log('WARN', `Disconnected (${code})`)
    onStatus('disconnected', 'Connection closed')
    ws = null
    if (running && currentCfg.autoReconnect !== false) scheduleReconnect()
  })

  ws.on('error', (err) => {
    log('ERROR', 'WS error: ' + err.message)
    onStatus('disconnected', err.message)
  })
}

function scheduleReconnect() {
  const ms = currentCfg.reconnectIntervalMs || 5000
  log('INFO', `Reconnecting in ${ms}ms`)
  reconnTimer = setTimeout(() => { if (running) connect() }, ms)
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj))
}

async function handleMessage(msg) {
  switch (msg.type) {
    case 'ping':
      send({ type: 'pong' })
      break

    case 'print': {
      log('INFO', `Print job received: ${msg.jobId}`)
      const buf = Buffer.from(msg.pdf, 'base64')
      const cfg = {
        ...currentCfg,
        printerName:  msg.printerName  || currentCfg.printerName,
        paperWidthMm: msg.paperWidthMm || currentCfg.paperWidthMm || 80
      }
      const result = await printPDF(buf, cfg)
      send({ type: 'print_result', jobId: msg.jobId, ...result })
      break
    }

    case 'get_printers': {
      const printers = await listPrinters()
      send({ type: 'printers_list', printers })
      break
    }

    case 'get_status':
      send({
        type: 'status',
        platform: os.platform(),
        hostname: os.hostname(),
        printerName: currentCfg.printerName || 'default',
        paperWidthMm: currentCfg.paperWidthMm,
        uptime: process.uptime()
      })
      break

    case 'update_config':
      if (msg.config) {
        currentCfg = { ...currentCfg, ...msg.config }
        const cfgPath = path.join(os.homedir(), '.codexium-bridge', 'config.json')
        fs.writeFileSync(cfgPath, JSON.stringify(currentCfg, null, 2))
        send({ type: 'config_updated', success: true })
      }
      break
  }
}

function listPrinters() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      exec(`powershell -Command "Get-Printer | Select-Object -ExpandProperty Name"`, (err, out) => {
        if (err) {
          exec(`wmic printer get name`, (e2, o2) => {
            resolve(e2 ? [] : o2.split('\n').map(l => l.trim()).filter(l => l && l !== 'Name'))
          })
          return
        }
        resolve(out.split('\n').map(l => l.trim()).filter(Boolean))
      })
    } else {
      exec(`lpstat -a 2>/dev/null | awk '{print $1}'`, (err, out) => {
        resolve(err ? [] : out.split('\n').map(l => l.trim()).filter(Boolean))
      })
    }
  })
}

async function printPDF(buf, cfg) {
  const tmp = path.join(TMP_DIR, `receipt_${Date.now()}.pdf`)
  try {
    fs.writeFileSync(tmp, buf)
    log('INFO', `Saved PDF: ${tmp} (${buf.length} bytes)`)
    const printer = cfg.printerName || await getDefaultPrinter()
    log('INFO', `Printing to: "${printer || 'default'}"`)

    if (process.platform === 'win32') {
      await printWindows(tmp, printer, cfg)
    } else {
      await printMac(tmp, printer, cfg)
    }

    log('INFO', 'Print job sent successfully')
    return { success: true }
  } catch (e) {
    log('ERROR', 'Print failed: ' + e.message)
    return { success: false, error: e.message }
  } finally {
    setTimeout(() => { try { fs.unlinkSync(tmp) } catch (_) {} }, 30000)
  }
}

function getDefaultPrinter() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      exec(`powershell -Command "(Get-WmiObject -Query 'SELECT * FROM Win32_Printer WHERE Default=True').Name"`,
        (err, out) => resolve(err ? '' : out.trim()))
    } else {
      exec(`lpstat -d 2>/dev/null`, (err, out) => {
        const m = out && out.match(/system default destination:\s+(.+)/)
        resolve(m ? m[1].trim() : '')
      })
    }
  })
}

function printWindows(pdfPath, printerName, cfg) {
  return new Promise((resolve, reject) => {
    const sumatraCandidates = [
      path.join(process.resourcesPath || __dirname, '..', 'bin', 'SumatraPDF.exe'),
      path.join(__dirname, '..', 'bin', 'SumatraPDF.exe'),
      'C:\\Program Files\\SumatraPDF\\SumatraPDF.exe',
      'C:\\Program Files (x86)\\SumatraPDF\\SumatraPDF.exe',
    ]
    const sumatraPath = sumatraCandidates.find(p => fs.existsSync(p))

    if (sumatraPath) {
      const printer = printerName ? `-print-to "${printerName}"` : '-print-to-default'
      const paper   = `custom,${cfg.paperWidthMm}x300mm`
      const cmd = `"${sumatraPath}" ${printer} -print-settings "${paper},fit,noscale" -silent "${pdfPath}"`
      log('INFO', `SumatraPDF: ${cmd}`)
      exec(cmd, { timeout: 20000 }, (err) => {
        if (err) {
          log('WARN', 'SumatraPDF failed, trying PowerShell: ' + err.message)
          printWindowsPS(pdfPath, printerName).then(resolve).catch(reject)
        } else resolve()
      })
    } else {
      log('INFO', 'SumatraPDF not found — using PowerShell fallback')
      printWindowsPS(pdfPath, printerName).then(resolve).catch(reject)
    }
  })
}

function printWindowsPS(pdfPath, printerName) {
  return new Promise((resolve, reject) => {
    const safe = pdfPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    const prt  = (printerName || '').replace(/"/g, '\\"')
    const ps = prt
      ? `Start-Process -FilePath "${safe}" -Verb PrintTo -ArgumentList '"${prt}"' -Wait -WindowStyle Hidden`
      : `Start-Process -FilePath "${safe}" -Verb Print -Wait -WindowStyle Hidden`
    exec(`powershell -Command "${ps}"`, { timeout: 30000 }, (err) => {
      if (err) reject(err); else resolve()
    })
  })
}

function printMac(pdfPath, printerName, cfg) {
  return new Promise((resolve, reject) => {
    const pArg    = printerName ? `-d "${printerName}"` : ''
    const mArg    = `-o media=Custom.${cfg.paperWidthMm}x300mm -o fit-to-page`
    const margins = `-o page-left=0 -o page-right=0 -o page-top=0 -o page-bottom=0`
    const cmd     = `lp ${pArg} ${mArg} ${margins} "${pdfPath}"`
    log('INFO', `lp cmd: ${cmd}`)
    exec(cmd, { timeout: 20000 }, (err, _, stderr) => {
      if (err) {
        log('WARN', `lp failed (${stderr}), trying osascript`)
        printAppleScript(pdfPath, printerName).then(resolve).catch(reject)
      } else resolve()
    })
  })
}

function printAppleScript(pdfPath, printerName) {
  return new Promise((resolve, reject) => {
    const printerClause = printerName
      ? `with properties {target printer:printer "${printerName}"}`
      : ''
    const script = `tell application "Preview"
      open POSIX file "${pdfPath}"
      delay 2
      print front document ${printerClause}
      delay 4
      close front document saving no
    end tell`
    exec(`osascript -e '${script}'`, { timeout: 30000 },
      (err) => { if (err) reject(err); else resolve() })
  })
}
