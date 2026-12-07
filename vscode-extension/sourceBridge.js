const path = require('node:path')

const HASKELL_EXTENSION = 'haskell.haskell'
const MAX_FILES = 12
const MAX_FILE_CHARS = 40000
const MAX_PROJECT_CHARS = 120000
const moduleName = /^\p{Lu}[\p{L}\p{N}_']*(?:\.\p{Lu}[\p{L}\p{N}_']*)*$/u

function sourceSnapshot(document) {
  const uri = document.uri.toString()
  return {
    id: uri, uri, name: path.posix.basename(document.uri.path),
    source: document.getText(), documentVersion: document.version,
  }
}

function sourceMessage(type, session, revision, root) {
  return { type, session, revision, uri: root.uri, documentVersion: root.documentVersion, text: root.source, name: root.name }
}

function diagnostic(file, error) {
  return { stage: error.stage || 'parser', message: error.message, span: error.span, uri: file.uri, name: file.name, source: file.source }
}

function sourceDirectories(vscode, document, declaredModule) {
  const uri = document.uri
  const dirname = uri.with({ path: path.posix.dirname(uri.path) })
  const suffix = declaredModule && '/' + declaredModule.replaceAll('.', '/') + '.hs'
  const sourceRoot = suffix && uri.path.endsWith(suffix)
    ? uri.with({ path: uri.path.slice(0, -suffix.length) || '/' }) : dirname
  const workspace = vscode.workspace.getWorkspaceFolder(uri)?.uri
  return workspace
    ? [sourceRoot, dirname, workspace, ...['src', 'app', 'test'].map(name => vscode.Uri.joinPath(workspace, name))]
    : [sourceRoot, dirname]
}

async function openDependency(vscode, name, directories, active) {
  if (!moduleName.test(name)) return null
  const seen = new Set()
  for (const dir of directories) {
    const uri = vscode.Uri.joinPath(dir, ...name.split('.').map((part, i, parts) => i === parts.length - 1 ? part + '.hs' : part))
    const id = uri.toString()
    if (seen.has(id)) continue
    seen.add(id)
    try {
      const doc = await vscode.workspace.openTextDocument(uri)
      return active() ? doc : null
    } catch {
      if (!active()) return null
      // A missing local candidate can be a standard module. The graph
      // compiler checks imports against its own supported module set.
    }
  }
  return null
}

function hoverText(hovers) {
  const parts = (hovers || []).flatMap(hover => hover.contents || [])
    .map(content => typeof content === 'string' ? content : content?.value)
    .filter(content => typeof content === 'string' && content.trim())
  const code = parts.flatMap(part => [...part.matchAll(/\x60{3}(?:haskell|hs)[ \t]*\r?\n([\s\S]*?)\x60{3}/gi)].map(match => match[1].trim())).filter(Boolean)
  return [...new Set(code.length ? code : parts)].join('\n\n').trim().slice(0, 8000)
}

function definitionTarget(definitions) {
  for (const location of definitions || []) {
    if (location?.targetUri && location.targetSelectionRange) {
      return { uri: location.targetUri, range: location.targetSelectionRange }
    }
    if (location?.targetUri && location.targetRange) return { uri: location.targetUri, range: location.targetRange }
    if (location?.uri && location.range) return location
  }
  return null
}

function createSourceBridge(vscode, { send, parse, debounceMs = 200, providerTimeoutMs = 8000 }) {
  let document = null
  let session = 0
  let revision = 0
  let tracked = new Set()
  let currentFiles = null
  let timer
  let controller
  const operation = { hover: 0, definition: 0 }
  let definitionLocation = null

  function reset() {
    document = currentFiles = null
    definitionLocation = null
    tracked.clear()
    revision++
    clearTimeout(timer)
    controller?.abort()
  }

  function schedule(delay) {
    const openSession = session
    const intent = ++revision
    const root = sourceSnapshot(document)
    const rootDocument = document
    currentFiles = null
    definitionLocation = null
    clearTimeout(timer)
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    const active = () => intent === revision && !signal.aborted
    send(sourceMessage('sourcePending', openSession, intent, root))
    timer = setTimeout(async () => {
      const seen = new Map()
      const modules = new Set()
      const versions = []
      let chars = 0
      let problem
      async function visit(doc, file = sourceSnapshot(doc)) {
        if (seen.has(file.uri) || !active()) return
        tracked.add(file.uri)
        seen.set(file.uri, file)
        versions.push([doc, file.documentVersion])
        chars += file.source.length
        try {
          if (seen.size > MAX_FILES || file.source.length > MAX_FILE_CHARS || chars > MAX_PROJECT_CHARS) {
            throw new Error('파일 12개, 파일당 40,000자, 전체 120,000자까지 변환할 수 있습니다.')
          }
          const parsed = await parse({ uri: file.uri, source: file.source }, signal)
          if (!active()) return
          if (parsed?.version !== 1 || parsed.uri !== file.uri || (!parsed.error && !Array.isArray(parsed.ast?.imports))) {
            throw new Error('Haskell 파서가 올바른 문서 또는 버전의 JSON을 반환하지 않았습니다.')
          }
          if (parsed.error) throw parsed.error
          file.parsed = parsed
        } catch (error) {
          problem = diagnostic(file, error)
          return
        }
        const declared = file.parsed.ast.module?.name
        modules.add(declared || 'Main')
        const dirs = sourceDirectories(vscode, doc, declared)
        for (const entry of file.parsed.ast.imports) {
          if (!active() || problem) break
          if (modules.has(entry.name)) continue
          const dependency = await openDependency(vscode, entry.name, dirs, active)
          if (dependency) await visit(dependency)
        }
      }
      try { await visit(rootDocument, root) }
      catch (error) { problem = diagnostic(root, error) }
      if (!active()) return
      if (versions.some(([doc, version]) => doc.version !== version)) {
        schedule(debounceMs)
        return
      }
      tracked = new Set(seen.keys())
      if (problem) {
        send({ ...sourceMessage('sourceError', openSession, intent, root), error: problem })
      } else {
        currentFiles = seen
        send({ ...sourceMessage('sourceParsed', openSession, intent, root), parsed: seen.get(root.uri).parsed, files: [...seen.values()] })
      }
    }, delay)
  }

  async function hls(message) {
    const action = message.type === 'hlsHover' ? 'hover' : 'definition'
    const { requestId, uri, documentVersion, revision: requested, start, end } = message
    const reply = (status, fields = {}) => send({ type: 'hlsResult', action, requestId, revision: requested, status, ...fields })
    const stale = () => reply('stale', { message: '원문이 바뀌었습니다. 갱신된 그래프에서 다시 선택하세요.' })
    const file = currentFiles?.get(uri)
    if (!file || requested !== revision || file.documentVersion !== documentVersion) return stale()
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > file.source.length) {
      return reply('error', { message: '함수 이름의 원문 위치가 올바르지 않습니다.' })
    }

    const location = `${uri}\0${start}\0${end}`
    if (action === 'definition') definitionLocation = location
    else if (definitionLocation !== null && location !== definitionLocation) {
      operation.definition++
      definitionLocation = null
    }
    const query = ++operation[action]
    let deadline
    try {
      // Reuse the TextDocument for the URI, including unsaved content.
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri))
      const isCurrent = () => requested === revision && query === operation[action] && doc.version === documentVersion && doc.getText() === file.source
      if (!isCurrent()) return stale()
      const position = doc.positionAt(start)
      const command = action === 'hover' ? 'vscode.executeHoverProvider' : 'vscode.executeDefinitionProvider'
      const result = await Promise.race([
        vscode.commands.executeCommand(command, doc.uri, position),
        new Promise(resolve => { deadline = setTimeout(resolve, providerTimeoutMs) }),
      ])
      if (!isCurrent()) return stale()
      const unavailable = () => reply('unavailable', { message: vscode.extensions.getExtension(HASKELL_EXTENSION)
        ? 'HLS에서 응답을 받지 못했습니다. Haskell 확장이 준비되면 다시 선택하세요.'
        : 'Haskell 확장 또는 HLS의 응답이 없습니다. VS Code에서 Haskell 확장을 설치하고 HLS를 시작하세요.' })
      if (action === 'hover') {
        const text = hoverText(result)
        return text ? reply('ok', { text }) : unavailable()
      }
      const target = definitionTarget(result)
      if (!target) return unavailable()
      const definition = await vscode.workspace.openTextDocument(target.uri)
      if (!isCurrent()) return stale()
      await vscode.window.showTextDocument(definition, { viewColumn: vscode.ViewColumn.One, selection: target.range })
      return reply('ok')
    } catch {
      if (requested !== revision || query !== operation[action]) return stale()
      return reply('unavailable', { message: 'HLS 요청을 완료하지 못했습니다. Haskell 확장의 출력과 프로젝트 설정을 확인하세요.' })
    } finally {
      clearTimeout(deadline)
      if (action === 'definition' && query === operation.definition) definitionLocation = null
    }
  }

  return {
    show(doc) {
      session++
      document = doc
      tracked = new Set([doc.uri.toString()])
      schedule(0)
    },
    change(doc) {
      const uri = doc.uri.toString()
      if (!document || !tracked.has(uri)) return
      if (document.uri.toString() === uri) document = doc
      schedule(debounceMs)
    },
    detach(requested) {
      if (!document || requested !== session) return false
      reset()
      return true
    },
    reset,
    hls,
  }
}

module.exports = { createSourceBridge }
