const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')

test('the VS Code webview embeds bundled Worker code without applying replacement tokens', () => {
  const worker = 'const $ = true; if($&&$) self.postMessage("$$ <");'
  const project = path.resolve(__dirname, '..')
  const extension = path.join(project, 'extension.js')
  const commands = new Map()
  const webview = { asWebviewUri: uri => 'https://webview.example/' + path.basename(uri.fsPath), onDidReceiveMessage() {} }
  const panel = { webview, onDidDispose() {} }
  const vscode = {
    Uri: { joinPath: (uri, ...parts) => ({ fsPath: path.join(uri.fsPath, ...parts) }) },
    ViewColumn: { Beside: -2 },
    commands: { registerCommand: (id, handler) => commands.set(id, handler) },
    workspace: { onDidChangeTextDocument() {} },
    window: { createWebviewPanel: () => panel },
  }
  const bundleFs = {
    existsSync: () => true,
    readdirSync: () => ['sourceWorker-test.js'],
    readFileSync: name => name.endsWith('index.html') ? '<html><head></head><body></body></html>' : worker,
  }
  const load = createRequire(extension)
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(extension, 'utf8'), {
    module,
    require: name => name === 'vscode' ? vscode : name === 'fs' ? bundleFs : load(name),
  }, { filename: extension })
  module.exports.activate({ subscriptions: [], extensionUri: { fsPath: project } })
  commands.get('hsSimulate.open')()
  const encoded = webview.html.match(/id="hs-worker-source">([^<]*)<\/script>/)?.[1]
  assert.equal(JSON.parse(encoded), worker)
})
