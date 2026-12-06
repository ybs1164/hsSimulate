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

  // The application consumes the native parser payload as its graph input.
  // The bridge exists only when the application is hosted by VS Code.
  window.hsSimulateHost = { postMessage: message => vscode.postMessage(message) }

  window.addEventListener('message', event => {
    const type = event.data?.type
    if (type === 'sourcePending' || type === 'sourceParsed' || type === 'sourceError' || type === 'hlsResult') {
      window.dispatchEvent(new CustomEvent('hs-simulate:host-message', { detail: event.data }))
    }
  })
  window.addEventListener('load', () => vscode.postMessage({ type: 'ready' }))
})()
