// hs simulate as a VS Code webview. The web app is built into ./media
// (npm run build:vscode at the repository root) and served unchanged; a small
// shim adapts the calculation Worker, downloads, and the native editor bridge.
const vscode = require('vscode')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { createNativeParser } = require('./nativeParser')
const { createSourceBridge } = require('./sourceBridge')

let panel = null
let ready = false
let pending = null
let bridge
let openIntent = 0

function activate(context) {
  bridge = createSourceBridge(vscode, { send, parse: createNativeParser(vscode, context) })
  context.subscriptions.push(
    vscode.commands.registerCommand('hsSimulate.open', () => open(context)),
    vscode.commands.registerCommand('hsSimulate.openFile', async (uri) => {
      const intent = ++openIntent
      try {
        const doc = uri instanceof vscode.Uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document
        if (intent !== openIntent) return
        if (!doc || !/\.hs$/i.test(doc.uri.path)) {
          vscode.window.showWarningMessage('hs simulate: open a .hs file first.')
          return
        }
        open(context)
        bridge.show(doc)
      } catch (error) {
        if (intent === openIntent) vscode.window.showErrorMessage(`hs simulate: ${error.message}`)
      }
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      if (event.contentChanges.length) bridge.change(event.document)
    }),
  )
}

function send(message) {
  if (panel && ready) panel.webview.postMessage(message)
  else if (panel && message.type.startsWith('source')) pending = message
}

function open(context) {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside)
    return
  }
  const media = vscode.Uri.joinPath(context.extensionUri, 'media')
  const shim = vscode.Uri.joinPath(context.extensionUri, 'media-shim')
  panel = vscode.window.createWebviewPanel('hsSimulate', 'hs simulate', vscode.ViewColumn.Beside, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [media, shim],
  })
  ready = false
  panel.webview.html = html(panel.webview, context.extensionUri)
  panel.webview.onDidReceiveMessage(async (message) => {
    if (message?.type === 'ready') {
      ready = true
      if (pending) { panel.webview.postMessage(pending); pending = null }
    } else if (message?.type === 'save') {
      await save(message)
    } else if (message?.type === 'hlsHover' || message?.type === 'hlsDefinition') {
      await bridge.hls(message)
    } else if (message?.type === 'detachSource' && bridge.detach(message.session)) {
      pending = null
    }
  }, undefined, context.subscriptions)
  panel.onDidDispose(() => {
    panel = pending = null
    ready = false
    bridge.reset()
  }, undefined, context.subscriptions)
}

async function save({ name, text }) {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri
  const target = await vscode.window.showSaveDialog({
    defaultUri: folder ? vscode.Uri.joinPath(folder, name) : undefined,
    saveLabel: 'Save',
  })
  if (!target) return
  await vscode.workspace.fs.writeFile(target, Buffer.from(text, 'utf8'))
  vscode.window.showInformationMessage(`hs simulate: saved ${path.basename(target.fsPath)}`)
}

function html(webview, root) {
  const mediaDir = path.join(root.fsPath, 'media')
  const index = path.join(mediaDir, 'index.html')
  if (!fs.existsSync(index)) {
    return '<!doctype html><body><p>hs simulate is not built. Run <code>npm run build:vscode</code>.</p></body>'
  }
  const asset = rel => webview.asWebviewUri(vscode.Uri.joinPath(root, 'media', rel)).toString()
  const assets = fs.readdirSync(path.join(mediaDir, 'assets'))
  const workerFile = assets.find(file => /^sourceWorker.*\.js$/.test(file))
  const workerSource = workerFile ? fs.readFileSync(path.join(mediaDir, 'assets', workerFile), 'utf8') : ''
  const nonce = crypto.randomBytes(16).toString('base64')
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data: blob:`,
    `style-src ${webview.cspSource} 'unsafe-inline' https://fonts.googleapis.com`,
    `font-src ${webview.cspSource} data: https://fonts.gstatic.com`,
    `script-src 'nonce-${nonce}'`,
    'worker-src blob:',
    `connect-src ${webview.cspSource} blob:`,
  ].join('; ')
  const shimUri = webview.asWebviewUri(vscode.Uri.joinPath(root, 'media-shim', 'webview-shim.js')).toString()
  const head = `<script type="application/json" id="hs-worker-source">${JSON.stringify(workerSource).replace(/</g, '\\u003c')}</script>
    <script src="${shimUri}"></script>`
  // The shim is a classic script, so it runs before the (deferred) app module.
  return fs.readFileSync(index, 'utf8')
    .replace(/ crossorigin/g, '')
    .replace(/(src|href)="\.\/([^"]+)"/g, (_, attr, rel) => `${attr}="${asset(rel)}"`)
    .replace(/<head>/i, `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}">`)
    // Worker source is literal text, including dollars meaningful to replace().
    .replace(/<\/head>/i, () => `  ${head}\n  </head>`)
    .replace(/<script /g, `<script nonce="${nonce}" `)
}

function deactivate() { bridge?.reset() }

module.exports = { activate, deactivate }
