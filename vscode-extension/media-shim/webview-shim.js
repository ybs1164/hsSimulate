// Runs before the app inside the VS Code webview (see extension.js).
(function () {
  const vscode = acquireVsCodeApi()

  // The calculation Worker: webview resources are cross-origin to the page, so
  // a Worker cannot start from its URL. Its bundled source is embedded in the
  // page and started from a blob instead.
  const sourceTag = document.getElementById('hs-worker-source')
  const workerSource = sourceTag ? JSON.parse(sourceTag.textContent) : ''
  const NativeWorker = window.Worker
  let workerUrl = null
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      if (workerSource && /sourceWorker[^/]*\.js/.test(String(url))) {
        workerUrl ||= URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }))
        super(workerUrl, options)
      } else super(url, options)
    }
  }

  // Downloads (project JSON, exported player HTML) go through a save dialog.
  const click = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function () {
    if (this.download && /^blob:/.test(this.href)) {
      const name = this.download
      fetch(this.href).then(response => response.text())
        .then(text => vscode.postMessage({ type: 'save', name, text }))
      return
    }
    return click.call(this)
  }

  // A .hs file sent from the editor: open the code tab, paste, convert.
  function load({ text, name }) {
    const tab = document.getElementById('code-tab')
    const input = document.getElementById('code-input')
    if (!tab || !input) { setTimeout(() => load({ text, name }), 50); return }
    if (tab.getAttribute('aria-selected') !== 'true') tab.click()
    document.getElementById('code-paste-mode')?.click()
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const label = document.getElementById('code-input-label')
    if (label && name) label.textContent = `편집 원문 · ${name}`
    document.getElementById('code-convert')?.click()
  }
  window.addEventListener('message', event => {
    if (event.data?.type === 'load') load(event.data)
  })
  window.addEventListener('load', () => vscode.postMessage({ type: 'ready' }))
})()
