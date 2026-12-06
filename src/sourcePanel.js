import { formatSourceValue, sourceValueTruncated } from './sourceValue.js'
import { SourceDocument, SOURCE_STORAGE_KEY, SOURCE_FILES_STORAGE_KEY } from './sourceDocument.js'
import { readSelectedSourceFiles } from './sourceFiles.js'
import { createSourceRunner } from './sourceRunner.js'
import { createSourceHistory, describeTraceValue } from './sourceHistory.js'
import { renderSourceBody } from './sourceGraphView.js'
import { typeChainHtml } from './sourceTypeChain.js'
import { createTextHistory } from './sourceUndo.js'
import { openPlayPanel } from './sourcePlayPanel.js'
import { declarationRange, renderTypeView } from './sourceTypeView.js'
import { SOURCE_TEMPLATES } from './sourceTemplates.js'
import { buildPlayerHtml, PLAYER_MODULES } from './exportHtml.js'
import { elaborationData } from './typedEvaluator.js'
import { createLibrary, DECLARATION_TEMPLATES } from './sourceLibrary.js'
import { compileExternalSource, compileSource, compileSourceFiles, sourceEnvironment } from './sourceGraph.js'
import { locateSourceError, SourceError } from './sourceError.js'
import { EditError, addDefinition, addParameter, connect as connectNodes, deleteNode, fillSlot, setSignature, slotRange, wrapNode } from './sourceEdit.js'
import { scopeName, sourceBinding, sourceBindingRanges } from './sourceScope.js'

const unversioned = id => id?.replace(/^code:\d+:/, '')
const NEW_SOURCE = 'main :: IO ()\nmain = putStrLn "Hello, Haskell!"\n'
const editorText = source => source.replace(/\r\n?/g, '\n')

// The whole workspace: the Haskell source (left), its graph (middle) and the inspector (right).
export function initSourcePanel({ onShowGraph = () => {}, onNeedInput = () => {} } = {}) {
  const workspace = document.querySelector('.workspace'), sidebar = workspace.querySelector('.sidebar')
  const pasted = new SourceDocument({ save: data => localStorage.setItem(SOURCE_STORAGE_KEY, JSON.stringify(data)) })
  const imported = new SourceDocument({ fileMode: true, save: data => localStorage.setItem(SOURCE_FILES_STORAGE_KEY, JSON.stringify(data)) })
  const native = new SourceDocument({ fileMode: true, compileFiles: compileExternalSource })
  const host = window.hsSimulateHost
  let nativeRevision = -1, nativeSession = -1, detachedSession = -1, nativePending = false, hlsRequestId = 0
  const modeKey = 'hs-simulate:code-source-mode'
  let model = pasted, fileRequest = 0, draftTarget = null
  let selectedNode = null, calculating = false, generation = 0, stdin = null
  const runner=createSourceRunner()
  const show=formatSourceValue
  const pane = document.createElement('section')
  pane.className = 'code-pane'; pane.id = 'code-pane'
  pane.innerHTML = `<div class="code-editor">
      <div class="code-file-controls">
        <button type="button" class="tool-button" id="code-paste-mode">붙여넣기</button>
        <button type="button" class="tool-button" id="code-files-mode">파일 작업</button>
        <button type="button" class="tool-button" id="code-open-files">.hs 열기</button>
        <input type="file" id="code-file-input" aria-label=".hs 파일 선택" accept=".hs" multiple hidden>
      </div>
      <label id="code-input-label" for="code-input" class="code-visually-hidden">편집 원문</label><div class="code-input-wrap"><pre class="code-input-highlight" aria-hidden="true"></pre><textarea id="code-input" wrap="off" spellcheck="false"></textarea></div>
    </div>
    <div id="code-file-controls" hidden>
      <label for="code-file-view">현재 보고 있는 파일</label>
      <select id="code-file-view"></select>
      <button type="button" class="tool-button" id="code-remove-file">현재 파일 제거</button>
    </div>
    <p id="code-file-status" role="status" hidden></p>
    <div id="code-module-controls" hidden><label for="code-module">평가 대상 모듈</label><select id="code-module"></select></div>
    <button type="button" id="code-convert" class="tool-button primary">그래프로 변환</button>
    <p id="code-status" role="status" aria-live="polite"></p>
    <button type="button" id="code-error-location" class="tool-button" hidden>편집 원문의 오류 위치 열기</button>
    `
  sidebar.querySelector('.side-heading').after(pane)
  const input = pane.querySelector('textarea'), status = pane.querySelector('#code-status'), layer = pane.querySelector('.code-input-highlight')
  const fileInput = pane.querySelector('#code-file-input'), fileView = pane.querySelector('#code-file-view')
  const moduleSelect = pane.querySelector('#code-module'), fileStatus = pane.querySelector('#code-file-status')
  const fileButton = pane.querySelector('#code-open-files'), removeButton = pane.querySelector('#code-remove-file')
  const errorLocation = pane.querySelector('#code-error-location')
  const stopButton = document.createElement('button')
  stopButton.type = 'button'
  stopButton.id = 'code-stop'
  stopButton.className = 'tool-button'
  stopButton.textContent = '중단'
  stopButton.disabled = true
  document.querySelector('#run').after(stopButton)
  document.querySelector('#run').onclick = () => evaluate()
  const surface = document.createElement('div')
  surface.className = 'code-surface'
  // The function's signature card: `name :: A ▸ B`.
  surface.innerHTML = `<div class="code-graph-heading"></div>
    <div class="code-graph-sheet"></div>`
  const graphHeading = surface.querySelector('.code-graph-heading'), graphSheet = surface.querySelector('.code-graph-sheet')
  surface.addEventListener('click', event => {
    if (!event.target.closest('button, summary, .code-node')) clearNodeSelection()
  })
  surface.addEventListener('keydown', event => {
    if (event.key === 'Escape') clearNodeSelection()
  })
  document.querySelector('.canvas-wrap').append(surface)
  // Zoom control for the graph.
  const zoomControl = document.createElement('div')
  zoomControl.className = 'zoom-control code-zoom'
  zoomControl.innerHTML = '<button type="button" id="code-zoom-out" aria-label="축소">−</button><span id="code-zoom-level">100%</span><button type="button" id="code-zoom-in" aria-label="확대">+</button><button type="button" id="code-fit" aria-label="화면에 맞추기" title="화면에 맞추기">⌗</button>'
  document.querySelector('.canvas-wrap').append(zoomControl)
  let zoom = 1
  function setZoom(value) {
    zoom = Math.round(Math.min(2, Math.max(0.3, value)) * 100) / 100
    graphSheet.style.zoom = String(zoom)
    zoomControl.querySelector('#code-zoom-level').textContent = `${Math.round(zoom * 100)}%`
  }
  zoomControl.querySelector('#code-zoom-out').onclick = () => setZoom(zoom - 0.1)
  zoomControl.querySelector('#code-zoom-in').onclick = () => setZoom(zoom + 0.1)
  zoomControl.querySelector('#code-fit').onclick = () => {
    const width = graphSheet.scrollWidth / zoom, height = graphSheet.scrollHeight / zoom
    if (!width || !height) return
    setZoom(Math.min(1.5, surface.clientWidth / width, (surface.clientHeight - graphHeading.offsetHeight) / height))
    surface.scrollTo(0, 0)
  }
  const inspector = document.createElement('div'); inspector.className = 'code-inspector'
  document.querySelector('.inspector').append(inspector)
  const stats = document.createElement('span'); stats.className = 'code-graph-stats'
  const summary = document.createElement('span'); summary.className = 'code-runtime-status'; summary.setAttribute('role', 'status'); summary.setAttribute('aria-live', 'polite')
  document.querySelector('.canvas-footer').append(stats, summary)
  // `← 코드 / ƒ name · 호출 #n`.
  const crumb = document.createElement('span'); crumb.className = 'code-crumb'
  crumb.innerHTML = '<button type="button" class="crumb-back code-crumb-back">← 코드</button><span aria-hidden="true">/</span><b class="code-crumb-name"></b><span class="code-crumb-call" hidden></span>'
  document.querySelector('.breadcrumbs').append(crumb)
  const crumbBack = crumb.querySelector('.code-crumb-back'), crumbName = crumb.querySelector('.code-crumb-name'), crumbCall = crumb.querySelector('.code-crumb-call')
  crumbBack.onclick = goBack
  const history = createSourceHistory(showStep)
  const viewPositions = new Map()
  let frameId = null, selectedCallId = null, graphOwner = null, step = null
  let renderedOwner = null, renderedDoc = null, bodyViews = []
  const current = () => model.document?.functions.find(f => f.id === model.selected)
  const viewFunction = () => {
    const doc = model.document, id = graphOwner || model.selected
    if (!doc?.functionBodies[id]) return null
    return doc.functions.find(fn => fn.id === id) || { id, name: scopeName(doc, id), equations: [] }
  }
  let game = null // the play panel of a game main is playing
  let typeView = false // the graph area shows the code's types and classes
  const clear = () => {
    generation++
    game?.close(); game = null
    runner.cancel()
    calculating = false
    stdin = null
    history.load([])
    selectedNode = frameId = selectedCallId = graphOwner = step = null
  }
  stopButton.onclick = () => {
    clear()
    model.result = { error: { message: '사용자가 계산을 중단했습니다.' }, events: [] }
    render()
  }

  // The program's entry: main :: IO () (else a value), as the run button runs it.
  const entryFunction = () => model.document && model.defaultFunction(model.document.functions.filter(fn => !model.files || fn.moduleName === model.moduleName))
  const rootCall = () => history.childCalls(0).next().value
  const atEntry = () => {
    const viewed = viewFunction()
    return !viewed || (viewed.id === entryFunction()?.id && (!history.length || frameId === (rootCall()?.callId ?? null)))
  }
  // `← 코드`: back to the entry — its recorded root call if there is a run.
  function goBack() {
    if (typeView) { typeView = false; render(); return }
    if (!model.document || model.stale) return
    const root = rootCall()
    if (history.length && root) { selectedCallId = root.callId; showCall(root); return }
    const entry = entryFunction()
    if (entry && entry.id !== model.selected) { clear(); model.selectFunction(entry.id); render(); return }
    graphOwner = null
    render()
  }
  function openDefinition(target) {
    if (!model.files && model.document.functions.some(fn => fn.id === target)) {
      clear()
      model.selectFunction(target)
      render()
      return
    }
    history.pause(false)
    showPosition(target, null, model.document.locations[target])
  }
  // Double-clicking a call opens what it ran: the recorded call made from this
  // node in the shown call (with its values), else the function's definition.
  function openNode(bodyId, node) {
    if (model.stale || node.type !== 'function') return
    const callId = history.calls.get(frameId)?.functionId === bodyId ? frameId : null
    if (callId != null) {
      for (const call of history.calls.values()) {
        if (call.site?.callId === callId && call.site.nodeId === node.id) { showCall(call); return }
      }
    }
    const target = model.document.locations[node.id]?.targetDefinition
    if (target) { openDefinition(target); return }
    // A λ, a local function or a do block's rest: open the body the compiler lifted out.
    const lifted = node.sourceFunctionId
    if (lifted && model.document.functionBodies[lifted] && !model.document.nodes[lifted]?.sourceMatch) {
      history.pause(false)
      showPosition(lifted, null, model.document.locations[lifted])
    }
  }
  function showPosition(owner, callId, range, keepSelection = false) {
    const preserve = keepSelection && selectedNode?.binding && owner === selectedNode.bodyId && callId === frameId
    const def = model.document.nodes[owner]
    graphOwner = def?.equationIndex !== undefined ? def.sourceOwner : owner || null
    frameId = callId
    if (!preserve) {
      selectedNode = null
      highlight(range)
    }
    renderGraph()
    renderSource(); renderInspector(); renderPlayback()
  }
  function showStep() {
    if (!model.document) return
    const event = history.event
    const root = history.childCalls(0).next().value
    selectedCallId = event?.callId || (event?.kind === 'finish' ? root?.callId : null)
    const owner = event?.functionId || model.selected
    const locationId = event?.equationId || event?.nodeId || (event?.kind === 'finish' ? owner : '')
    const range = event?.span || model.document.locations[locationId]
    step = event?.nodeId ? { bodyId: owner, callId: selectedCallId, nodeId: event.nodeId } : null
    if (!event && model.viewFile(current()?.fileId)) syncFileView()
    showPosition(owner, selectedCallId, range, true)
  }
  function showCall(call, atSite = false) {
    if (!call) return
    history.pause(false)
    selectedCallId = call.callId
    const site = atSite ? call.site : null
    showPosition(site?.functionId || call.functionId, site?.callId || call.callId,
      site?.span || call.span || model.document.locations[site?.nodeId || call.functionId])
  }

  function selectGraphNode(bodyId, node, key) {
    if (model.stale) return
    history.pause(false)
    const doc = model.document
    const binding = sourceBinding(doc, bodyId, node.id, history.calls.get(frameId))
    selectedNode = { bodyId, node, binding }
    const range = node.type === 'function' && doc.locations[key]?.calleeNameSpan
    if (model === native && range?.uri) {
      const { uri, documentVersion, start, end } = range
      const symbol = doc.files.find(file => file.id === range.fileId)?.source.slice(start, end)
      selectedNode.hls = { uri, documentVersion, start, end, symbol }
      askHls('hover')
    }
    const declaration = binding && node.sourceDeclarationId === binding.declaration.id && !node.sourceBindingId
    highlight(declaration ? { ...binding.declaration.range, kind: 'declaration' }
      : doc.locations[node.id === 'output' ? `${bodyId}:output` : key])
    renderSource(); renderInspector(); renderPlayback()
  }
  function clearNodeSelection() {
    if (!selectedNode) return
    selectedNode = null
    highlight(history.event?.span || null)
    renderSource(); renderInspector(); renderPlayback()
  }
  function syncFileView() {
    input.value = model.draft
    syncHistory()
    fileView.value = model.fileId || ''
    const filename = model.files?.find(file => file.id === model.fileId)?.name
    pane.querySelector('#code-input-label').textContent = filename ? `편집 원문 · ${filename}` : '편집 원문 · Haskell'
  }
  function highlight(range) {
    model.highlight = range && !model.stale ? { ...range, version: model.document.version } : null
    if (model.highlight && model.viewFile(range.fileId)) syncFileView()
  }
  function reportFiles(message, error = false) {
    fileStatus.textContent = message
    fileStatus.hidden = !message
    fileStatus.dataset.state = error ? 'read-error' : 'ready'
  }
  function chooseSource(next) {
    if (model !== next) {
      if (model === native) {
        detachedSession = nativeSession
        host.postMessage({ type: 'detachSource', session: nativeSession })
      }
      clear()
      model.result = model.highlight = null
      model = next
      model.result = model.highlight = null
      syncFileView()
      try {
        if (next === pasted || next.document) localStorage.setItem(modeKey, next === pasted ? 'paste' : 'files')
      } catch { /* mode preference is optional */ }
    }
    render()
  }
  function receiveHostMessage(event) {
    const message = event.detail
    if (!message || !Number.isSafeInteger(message.revision) || message.revision < nativeRevision) return
    if (message.type === 'hlsResult') {
      const result = selectedNode?.hls?.[message.action]
      if (model !== native || message.revision !== nativeRevision || !result || result.requestId !== message.requestId) return
      Object.assign(result, { status: message.status, text: message.text, message: message.message })
      renderInspector()
      return
    }
    if (!['sourcePending', 'sourceParsed', 'sourceError'].includes(message.type)) return
    if (!Number.isSafeInteger(message.session) || message.session <= detachedSession) return
    if (message.revision === nativeRevision && (model !== native || !nativePending)) return
    const { uri, documentVersion, text, name } = message
    if (typeof uri !== 'string' || typeof text !== 'string' || typeof name !== 'string') return

    clear()
    model = native
    nativeRevision = message.revision
    nativeSession = message.session
    nativePending = message.type === 'sourcePending'
    typeView = false
    native.invalidate()
    native.document = null
    native.selected = native.moduleName = null
    const entry = { id: uri, uri, documentVersion, source: text, name, parsed: message.parsed }
    native.files = [entry]
    native.viewed = uri
    if (message.type === 'sourceParsed') {
      native.files = (message.files || [entry]).map(file => ({ ...file, id: file.uri }))
      native.convert(nativeRevision, false)
      if (native.error?.fileId) native.viewFile(native.error.fileId)
    } else if (message.type === 'sourceError') {
      const error = message.error
      const failed = error.uri && error.uri !== uri && typeof error.source === 'string'
        ? { id: error.uri, uri: error.uri, source: error.source, name: error.name || error.uri }
        : entry
      if (failed !== entry) native.files.push(failed)
      native.viewed = failed.id
      native.error = error.span
        ? locateSourceError(new SourceError(error.stage, error.message, failed.source, error.span), failed)
        : error
    }
    reportFiles('')
    syncFileView()
    render()
    if (message.type === 'sourceParsed' && !native.stale) onShowGraph()
  }
  pane.querySelector('#code-paste-mode').onclick = () => { reportFiles(''); chooseSource(pasted) }
  pane.querySelector('#code-files-mode').onclick = () => { reportFiles(''); chooseSource(imported) }
  fileButton.onclick = () => fileInput.click()
  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files)
    fileInput.value = ''
    if (!files.length) return
    const request = ++fileRequest, revision = imported.revision
    try {
      const loaded = await readSelectedSourceFiles(files)
      if (request !== fileRequest) return
      if (revision !== imported.revision) throw new Error('읽는 동안 파일이 편집됐습니다. 현재 편집을 보존했습니다. 다시 선택하세요.')
      const duplicates = loaded.filter(file => imported.files.some(previous => previous.id === file.id))
      if (duplicates.length && !window.confirm(`${duplicates.map(file => file.name).join(', ')}의 현재 편집 내용을 선택한 파일로 교체할까요?`)) return
      imported.replaceFiles(loaded)
      clear()
      chooseSource(imported)
      syncFileView()
      reportFiles(`${loaded.length}개 파일을 읽었습니다. 그래프로 변환하세요.`)
    } catch (error) {
      if (request === fileRequest) reportFiles(error.message, true)
    }
  })
  fileView.onchange = () => {
    if (!model.viewFile(fileView.value, true)) return
    history.pause(false)
    syncFileView()
    renderSource(); renderPlayback()
    renderStatus()
  }
  removeButton.onclick = () => {
    clear()
    model.removeFile(model.fileId)
    syncFileView()
    reportFiles('파일을 제거했습니다. 저장된 변환을 갱신하려면 다시 변환하세요.')
    render()
  }
  moduleSelect.onchange = () => {
    if (model.stale) {
      draftTarget = moduleSelect.value
      render()
      return
    }
    clear()
    model.selectModule(moduleSelect.value)
    const file = model.document.files.find(file => file.moduleName === model.moduleName)
    if (model.viewFile(file?.id, true)) syncFileView()
    render()
  }
  errorLocation.onclick = () => {
    const error = model.error
    if (!error?.span) return
    if (model.viewFile(error.fileId)) syncFileView()
    input.focus()
    const source = model.draft
    input.setSelectionRange(editorText(source.slice(0, error.span.start)).length, editorText(source.slice(0, error.span.end)).length)
  }
  // The highlight layer scrolls with the code over it.
  // It covers only the editor's visible text area (its scrollbars excluded), so both scroll alike.
  function syncLayer() {
    layer.style.right = `${input.offsetWidth - input.clientWidth}px`
    layer.style.bottom = `${input.offsetHeight - input.clientHeight}px`
    layer.scrollTop = input.scrollTop; layer.scrollLeft = input.scrollLeft
  }
  input.addEventListener('scroll', syncLayer)
  new ResizeObserver(syncLayer).observe(input)

  window.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); evaluate() }
  })
  // One undo history over the source text (typing, graph edits, templates).
  const textHistory = createTextHistory('')
  let historyKey = null
  const undoButton = document.querySelector('#undo'), redoButton = document.querySelector('#redo')
  function syncHistory() {
    const key = model === pasted ? 'paste' : model.fileId
    if (key !== historyKey) { historyKey = key; textHistory.reset(model.draft) }
    undoButton.disabled = model === native || !textHistory.canUndo
    redoButton.disabled = model === native || !textHistory.canRedo
  }
  function convertNow() {
    if (model === native) return false
    clear()
    const ok = model.convert(undefined, true, model.files ? (moduleSelect.value || model.moduleName) : undefined)
    if (ok && model.files) {
      draftTarget = null
      if (!model.storageError) {
        try { localStorage.setItem(modeKey, 'files') } catch { /* file data is already saved */ }
      }
    }
    reportFiles('')
    render()
    return ok
  }
  /** Replace the source with `text` (one undo step) and convert it. */
  function applySource(text, { record = true, convert = true } = {}) {
    if (record) textHistory.push(text)
    clear()
    model.edit(text)
    input.value = text
    syncHistory()
    return convert ? convertNow() : (render(), false)
  }
  undoButton.onclick = () => { if (textHistory.canUndo) applySource(textHistory.undo(), { record: false }) }
  redoButton.onclick = () => { if (textHistory.canRedo) applySource(textHistory.redo(), { record: false }) }
  window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'z' || key === 'y') {
      event.preventDefault()
      ;(key === 'y' || event.shiftKey ? redoButton : undoButton).click()
    }
  })
  input.addEventListener('input', () => {
    if (model === native) return
    clear(); model.edit(input.value); textHistory.push(input.value, { typing: true }); syncHistory(); render()
  })
  pane.querySelector('#code-convert').onclick = convertNow

  // The project menu: the code is the project.
  const menu = document.querySelector('.project-menu-items')
  menu.innerHTML = `<button type="button" class="tool-button" id="code-new" title="빈 main으로 시작 (실행 취소 가능)">✦ <span>새 코드</span></button>
    <button type="button" class="tool-button" id="code-save" title="지금 코드를 .hs 파일로 내려받기">⤓ <span>코드 저장 (.hs)</span></button>
    <button type="button" class="tool-button" id="code-open" title=".hs 파일을 편집기로 불러오기 (실행 취소 가능)">⤒ <span>코드 열기 (.hs)</span></button>
    <input type="file" id="code-open-input" accept=".hs" hidden>
    <select class="tool-select" id="code-template" title="템플릿에서 시작 (실행 취소 가능)"><option value="">✦ 템플릿…</option></select>
    <button type="button" class="tool-button" id="code-export-game" title="main이 play하는 게임을 독립 HTML 파일 하나로 내려받기">⬇ <span>게임 내보내기 (.html)</span></button>`
  const templateSelect = menu.querySelector('#code-template')
  templateSelect.append(...SOURCE_TEMPLATES.map(t => new Option(t.title, t.id)))
  templateSelect.onchange = () => {
    const template = SOURCE_TEMPLATES.find(t => t.id === templateSelect.value)
    templateSelect.value = ''
    if (!template) return
    chooseSource(pasted)
    applySource(template.source)
    onShowGraph()
  }
  menu.querySelector('#code-export-game').onclick = exportGame
  menu.querySelector('#code-new').onclick = () => { chooseSource(pasted); applySource(NEW_SOURCE) }
  menu.querySelector('#code-save').onclick = () => {
    const name = model.files ? (model.files.find(file => file.id === model.fileId)?.name || 'Main.hs') : 'Main.hs'
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([model.draft], { type: 'text/x-haskell' }))
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  const openInput = menu.querySelector('#code-open-input')
  menu.querySelector('#code-open').onclick = () => openInput.click()
  openInput.addEventListener('change', async () => {
    const [file] = openInput.files
    openInput.value = ''
    if (!file) return
    try {
      const [loaded] = await readSelectedSourceFiles([file])
      chooseSource(pasted)
      applySource(loaded.source)
    } catch (error) { reportFiles(error.message, true) }
  })
  for (const [target, key] of [[pasted, SOURCE_STORAGE_KEY], [imported, SOURCE_FILES_STORAGE_KEY]]) {
    try { target.restore(JSON.parse(localStorage.getItem(key) || 'null')) }
    catch { /* unreadable storage leaves the example in place */ }
  }
  try { if (imported.files.length && localStorage.getItem(modeKey) !== 'paste') model = imported }
  catch { /* paste remains available even if storage is disabled */ }
  syncFileView()

  function refreshRunLabel() {
    const button = document.querySelector('#run'), fn = current()
    // An IO action is run (실행), a value is evaluated (평가).
    const verb = fn?.signature.startsWith('IO ') ? '실행' : '평가'
    button.querySelector('span').textContent = fn ? `${verb} ${functionName(fn)}` : '값 없음'
    button.disabled = calculating || model.stale || !fn || fn.arity > 0
    button.title = model.stale ? '코드를 그래프로 변환하세요' : fn?.arity ? '인자가 없는 최상위 값만 평가합니다' : `Graph JS로 ${functionName(fn)}을(를) 한 번 ${verb}합니다 (Ctrl/⌘+Enter)`
    document.querySelector('#run-shortcut-label').textContent = fn ? `${verb} ${functionName(fn)}` : '값 없음'
  }
  const functionName = fn => model.files && fn.moduleName ? `${fn.moduleName}.${fn.name}` : fn.name
  function renderStatus() {
    const errorLabel = { syntax: '구문 오류', names: '이름 오류', types: '타입 오류', support: '미지원', dependency: '모듈 의존성 오류', range: '범위 오류' }[model.error?.stage]
    status.textContent = model.error ? [model.document && '재변환 필요', errorLabel, model.error.message].filter(Boolean).join(' · ')
      : model === native ? (nativePending ? 'VS Code 원문을 Haskell 파서로 분석 중…' : 'VS Code 원문 · Haskell JSON')
      : model.stale ? (model.document ? `재변환 필요 · 아래 그래프는 이전 v${model.document.version}입니다` : model.files ? '.hs 파일을 선택하고 변환하세요.' : '코드를 붙여 넣고 변환하세요')
        : ''
    if (model.storageError) status.append(`${status.textContent ? ' · ' : ''}브라우저 저장 실패. 현재 편집은 이 탭에 남아 있습니다.`)
    // Only what needs attention is said here: a successful conversion is the graph itself.
    status.hidden = !status.textContent
    status.dataset.state = model.error ? 'error' : model.stale ? 'stale' : 'ready'
    status.dataset.stage = model.error?.stage || ''
    errorLocation.hidden = !model.error?.span || !model.error.fileId
  }
  function render() {
    refreshRunLabel()
    renderStatus()
    const fileMode = Boolean(model.files)
    const fromHost = model === native
    pane.querySelector('#code-paste-mode').setAttribute('aria-pressed', String(!fileMode))
    pane.querySelector('#code-files-mode').setAttribute('aria-pressed', String(fileMode && !fromHost))
    fileButton.hidden = !fileMode || fromHost
    pane.querySelector('#code-file-controls').hidden = !fileMode
    fileView.replaceChildren(...(model.files || []).map(file => {
      const name = model.sourceFile(file.id)?.moduleName || file.moduleName || '모듈 미확인'
      const option = new Option(`${file.name} · ${name}`, file.id)
      option.title = option.textContent
      return option
    }))
    fileView.value = model.fileId || ''
    const modules = fileMode ? (model.stale ? model.files.filter(file => file.moduleName) : model.document.files) : []
    pane.querySelector('#code-module-controls').hidden = modules.length === 0
    moduleSelect.replaceChildren(...modules.map(file => new Option(`${file.moduleName} · ${file.name}`, file.moduleName)))
    const wanted = model.stale ? (draftTarget || model.moduleName) : model.moduleName
    moduleSelect.value = modules.find(file => file.moduleName === wanted)?.moduleName ||
      modules.find(file => file.id === model.fileId)?.moduleName || modules[0]?.moduleName || ''
    moduleSelect.title = moduleSelect.selectedOptions[0]?.textContent || ''
    input.disabled = fileMode && !model.fileId
    input.readOnly = fromHost
    removeButton.hidden = fromHost
    removeButton.disabled = input.disabled || fromHost
    pane.querySelector('#code-convert').hidden = fromHost
    pane.querySelector('#code-convert').disabled = input.disabled || fromHost
    library.update(model.document, model.moduleName)
    renderSource(); renderGraph(); renderInspector(); renderPlayback()
  }
  function renderCrumb() {
    const viewed = viewFunction()
    crumbName.textContent = typeView ? '◎ 타입 · 클래스' : viewed ? `ƒ ${functionName(viewed)}` : '미변환'
    crumbBack.hidden = !typeView && atEntry()
    const frame = history.calls.get(frameId)
    crumbCall.hidden = !frame
    crumbCall.textContent = frame ? `호출 #${frame.callId}` : ''
  }
  // What the selected block (and its variable's other uses) is in the code:
  // marked on a layer under the editor, while the code is what the graph shows.
  function renderSource() {
    layer.replaceChildren()
    fileView.title = fileView.selectedOptions[0]?.textContent || ''
    const file = model.sourceFile(), range = model.highlight
    // A textarea displays LF, while native spans retain CRLF offsets for VS Code.
    const source = model === native ? model.draft : input.value
    if (!range || model.stale || !file || range.fileId !== file.id || source !== file.source) { layer.textContent = input.value + '\n'; syncLayer(); return }
    const mark = document.createElement('mark'); mark.textContent = editorText(source.slice(range.start, range.end))
    mark.dataset.start = range.start; mark.dataset.end = range.end; mark.dataset.version = range.version
    mark.dataset.fileId = file.id
    const related = sourceBindingRanges(model.document, selectedNode?.binding)
      .filter(item => item.fileId === file.id && (item.end <= range.start || item.start >= range.end))
    let offset = 0
    for (const item of [...related, range].sort((a, b) => a.start - b.start)) {
      layer.append(editorText(source.slice(offset, item.start)))
      if (item === range) layer.append(mark)
      else {
        const occurrence = document.createElement('span')
        occurrence.className = 'code-source-related'
        Object.assign(occurrence.dataset, { start: item.start, end: item.end })
        occurrence.textContent = editorText(source.slice(item.start, item.end))
        layer.append(occurrence)
      }
      offset = item.end
    }
    layer.append(editorText(source.slice(offset)) + '\n')
    // Bring the mark into view in the editor.
    const top = mark.offsetTop - layer.offsetTop, left = mark.offsetLeft
    if (top < input.scrollTop || top + mark.offsetHeight > input.scrollTop + input.clientHeight) input.scrollTop = Math.max(0, top - input.clientHeight / 3)
    if (left < input.scrollLeft || left > input.scrollLeft + input.clientWidth - 40) input.scrollLeft = Math.max(0, left - 40)
    syncLayer()
  }
  function askHls(action) {
    const info = selectedNode?.hls
    if (!info || model.stale || model !== native) return
    const { uri, documentVersion, start, end } = info
    const requestId = ++hlsRequestId
    info[action] = { requestId, status: 'pending' }
    host.postMessage({
      type: action === 'hover' ? 'hlsHover' : 'hlsDefinition',
      requestId, revision: nativeRevision, uri, documentVersion, start, end,
    })
  }
  function renderHlsInfo() {
    const info = selectedNode?.hls
    if (!info) return
    const section = document.createElement('section')
    section.className = 'code-hls'
    const label = document.createElement('h3')
    label.textContent = `HLS 타입 · ${info.symbol || selectedNode.node.label}`
    const value = document.createElement(info.hover.status === 'ok' ? 'pre' : 'p')
    value.className = 'code-hls-type'
    value.dataset.state = info.hover.status
    value.setAttribute('role', 'status')
    value.textContent = info.hover.status === 'pending' ? '타입 조회 중…'
      : info.hover.text || info.hover.message || 'HLS가 타입을 반환하지 않았습니다.'
    const button = document.createElement('button')
    button.type = 'button'
    button.id = 'code-hls-definition'
    button.className = 'tool-button'
    button.textContent = '정의로 이동'
    button.disabled = info.definition?.status === 'pending' || info.hover.status === 'stale'
    button.onclick = () => { askHls('definition'); renderInspector() }
    section.append(label, value, button)
    if (info.definition && info.definition.status !== 'ok') {
      const status = document.createElement('p')
      status.className = 'code-hls-definition-status'
      status.setAttribute('role', 'status')
      status.textContent = info.definition.status === 'pending' ? '정의 조회 중…'
        : info.definition.message || 'HLS가 정의 위치를 반환하지 않았습니다.'
      section.append(status)
    }
    inspector.append(section)
  }
  function renderInspector() {
    inspector.replaceChildren()
    const heading = document.createElement('h2')
    // All user source is inserted as text, never HTML.
    heading.textContent = viewFunction() ? functionName(viewFunction()) : '코드'
    inspector.append(heading)
    renderHlsInfo()
    // main is waiting for a line of input (getLine): its output so far, and where to type.
    if (stdin) {
      const label = document.createElement('label'); label.textContent = '표준 출력 (IO) · 입력 대기 중'
      const out = document.createElement('pre'); out.className = 'code-output'; out.textContent = stdin.output || '(출력 없음)'
      const form = document.createElement('form'); form.className = 'code-stdin'
      const field = document.createElement('input'); field.id = 'code-stdin'; field.autocomplete = 'off'; field.placeholder = 'getLine 입력 후 Enter'
      field.setAttribute('aria-label', '표준 입력 한 줄')
      const send = document.createElement('button'); send.type = 'submit'; send.className = 'tool-button'; send.textContent = '입력'
      form.append(field, send)
      form.onsubmit = event => {
        event.preventDefault()
        const { answer } = stdin
        stdin = null; calculating = true; render()
        answer(field.value)
      }
      inspector.append(label, out, form)
      queueMicrotask(() => field.focus())
    }
    if (model.result && history.position === history.length) {
      const result = document.createElement('p')
      result.textContent = model.result.error ? '오류 · ' + model.result.error.message : `결과: ${show(model.result.value)}`
      if (sourceValueTruncated(model.result.value)) result.append(' · 표시 일부 생략')
      result.dataset.truncated = String(sourceValueTruncated(model.result.value))
      result.className = 'code-result'; result.dataset.result = model.result.error ? 'error' : show(model.result.value)
      result.setAttribute('role', 'status')
      inspector.append(result)
      if (typeof model.result.output === 'string') {
        const label = document.createElement('label'); label.textContent = '표준 출력 (IO)'
        const out = document.createElement('pre'); out.className = 'code-output'; out.textContent = model.result.output || '(출력 없음)'
        inspector.append(label, out)
      }
    }
  }

  // ---- Editing the code from the graph -------------------------------------
  function toast(message) {
    let el = document.querySelector('#toast')
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.append(el) }
    el.textContent = message
    el.classList.add('visible')
    clearTimeout(toast.timer)
    toast.timer = setTimeout(() => el.classList.remove('visible'), 3600)
  }
  const fileOf = bodyId => model.document?.locations[bodyId]?.fileId || model.fileId
  const sourceOf = (doc, bodyId) => doc.files.find(file => file.id === doc.locations[bodyId]?.fileId)?.source ?? model.draft
  /**
   * Make an edit of the code: `make(document, source)` gives the new source
   * of the file holding `bodyId`. It is kept (one undo step) only if it
   * compiles; the graph stays on the same function.
   */
  function applyEdit(bodyId, make) {
    if (model === native) return false
    if (model.stale || calculating) { toast(calculating ? '실행이 끝난 뒤 고치세요.' : '코드를 먼저 그래프로 변환하세요.'); return false }
    const doc = model.document, fileId = fileOf(bodyId)
    if (model.files && fileId !== model.fileId && model.viewFile(fileId)) syncFileView()
    const source = model.draft
    let next
    try { next = make(doc, source) }
    catch (error) { if (error instanceof EditError) { toast(error.message); return false } throw error }
    if (next === source) return false
    try { model.files ? compileSourceFiles(model.files.map(file => file.id === model.fileId ? { ...file, source: next } : file)) : compileSource(next) }
    catch (error) { toast(`편집을 적용하지 않았습니다 — ${error.message}`); return false }
    const owner = graphOwner
    viewPositions.set(unversioned(viewFunction()?.id), [surface.scrollLeft, surface.scrollTop])
    applySource(next)
    const back = owner && `code:${model.document.version}:${unversioned(owner)}`
    if (back && model.document.functionBodies[back]) { graphOwner = back; render() }
    return true
  }
  /** A whole-file edit of the code on screen (`make(source)`), kept only if it compiles. */
  function applyCodeEdit(make) {
    if (model === native) return false
    if (calculating) { toast('실행이 끝난 뒤 고치세요.'); return false }
    const source = model.draft
    let next
    try { next = make(source) }
    catch (error) { if (error instanceof EditError) { toast(error.message); return false } throw error }
    try { model.files ? compileSourceFiles(model.files.map(file => file.id === model.fileId ? { ...file, source: next } : file)) : compileSource(next) }
    catch (error) { toast(`편집을 적용하지 않았습니다 — ${error.message}`); return false }
    applySource(next)
    return true
  }
  const library = createLibrary(document.createElement('div'), {
    insert(text) {
      if (input.disabled || input.readOnly) return
      const start = input.selectionStart, end = input.selectionEnd
      const next = input.value.slice(0, start) + text + input.value.slice(end)
      clear(); model.edit(next); input.value = next
      textHistory.push(next)
      syncHistory()
      input.focus()
      input.setSelectionRange(start + text.length, start + text.length)
      render()
    },
    open(id) {
      if (model.stale) { toast('코드를 먼저 그래프로 변환하세요.'); return }
      typeView = false
      clear(); model.selectFunction(id); render(); onShowGraph()
    },
    addFunction(name) {
      if (!applyCodeEdit(source => addDefinition(source, name))) return false
      const fn = model.document?.functions.find(f => f.name === name && (!model.files || f.moduleName === model.moduleName))
      if (fn) { clear(); model.selectFunction(fn.id); render(); onShowGraph() }
    },
    addDeclaration(kind, name) {
      if (!/^[A-Z][A-Za-z0-9_']*$/.test(name)) { toast('타입·클래스 이름은 대문자로 시작하는 Haskell 이름입니다.'); return false }
      return applyCodeEdit(source => `${source}${source.endsWith('\n') || !source ? '' : '\n'}\n${DECLARATION_TEMPLATES[kind](name)}`)
    },
  })
  pane.append(library.root)
  // Where the user dragged blocks, per function body: kept by the block's place
  // in the body and its label, so it survives recompiling while the block does.
  const LAYOUT_KEY = 'hs-simulate:code-layout:v1'
  let blockPositions = {}
  try { blockPositions = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}') || {} } catch { /* layout is optional */ }
  function blockLayout(bodyId) {
    const body = unversioned(bodyId)
    const key = node => `${node.id.split(':').pop()}|${node.label}`
    return {
      get: node => blockPositions[body]?.[key(node)] || null,
      set(node, x, y) {
        ;(blockPositions[body] ??= {})[key(node)] = { x, y }
        try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(blockPositions)) } catch { /* layout is optional */ }
      },
    }
  }
  function bodyEditing(doc, bodyId) {
    const source = sourceOf(doc, bodyId)
    return {
      canFill: (nodeId, index) => Boolean(slotRange(doc, source, bodyId, nodeId, index)),
      connect: (fromId, toId, index, copy) => applyEdit(bodyId, (d, s) => connectNodes(d, s, bodyId, fromId, toId, index, { copy })),
      fill: (toId, index, item) => applyEdit(bodyId, (d, s) => fillSlot(d, s, bodyId, toId, index, item.text)),
      wrap: (nodeId, item) => applyEdit(bodyId, (d, s) => wrapNode(d, s, bodyId, nodeId, item.text)),
    }
  }
  window.addEventListener('keydown', event => {
    if (model === native || !['Delete', 'Backspace'].includes(event.key) || !selectedNode || event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return
    event.preventDefault()
    const { bodyId, node } = selectedNode
    applyEdit(bodyId, (d, s) => deleteNode(d, s, bodyId, node.id))
  })
  /** The signature card's controls: edit the type, add a parameter. */
  function signatureControls(card, viewed) {
    const top = model.document.functions.some(fn => fn.id === viewed.id)
    if (!top || model.stale || model === native) return
    const inline = (labelText, initial, onApply) => {
      const form = document.createElement('form'); form.className = 'code-inline-edit'
      const field = document.createElement('input'); field.value = initial; field.autocomplete = 'off'; field.spellcheck = false
      field.setAttribute('aria-label', labelText)
      form.append(field)
      form.onsubmit = event => { event.preventDefault(); onApply(field.value) }
      field.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); renderedOwner = null; renderGraph() } })
      return { form, field }
    }
    const typeButton = document.createElement('button'); typeButton.type = 'button'; typeButton.className = 'tool-button code-signature-action'; typeButton.textContent = '시그니처'
    typeButton.title = '타입 시그니처 고치기'
    typeButton.onclick = () => {
      const { form, field } = inline('타입 시그니처', viewed.signature || '', value => applyEdit(viewed.id, (d, s) => setSignature(d, s, viewed.id, value)))
      card.replaceChildren(Object.assign(document.createElement('span'), { className: 'code-signature-name', textContent: functionName(viewed) }), ' :: ', form)
      field.focus(); field.select()
    }
    const paramButton = document.createElement('button'); paramButton.type = 'button'; paramButton.className = 'tool-button code-signature-action'; paramButton.textContent = '+ 매개변수'
    paramButton.onclick = () => {
      const { form, field } = inline('새 매개변수 이름', '', value => applyEdit(viewed.id, (d, s) => addParameter(d, s, viewed.id, value.trim())))
      field.placeholder = '이름 (예: n)'
      paramButton.replaceWith(form)
      field.focus()
    }
    graphHeading.append(typeButton, paramButton)
  }

  /** The types view: every data type and class of the code, as graphs. */
  function renderTypes() {
    const doc = model.document
    graphHeading.replaceChildren()
    const back = document.createElement('button'); back.type = 'button'; back.className = 'tool-button code-signature-action'; back.textContent = '← 함수 그래프'
    back.onclick = () => { typeView = false; render() }
    graphHeading.append(back)
    if (renderedOwner === 'types' && renderedDoc === doc) return
    if (renderedOwner) viewPositions.set(unversioned(renderedOwner), [surface.scrollLeft, surface.scrollTop])
    renderedOwner = 'types'; renderedDoc = doc
    bodyViews = []
    stats.replaceChildren()
    graphSheet.replaceChildren(...(doc ? renderTypeView(doc, (kind, name, member) => {
      const file = model.sourceFile()
      const range = file && declarationRange(file.source, kind, name, member)
      if (!range) return
      selectedNode = null
      highlight({ ...range, fileId: file.id, kind: kind === 'type' ? 'declaration' : kind })
      renderSource(); renderInspector()
    }) : []))
    surface.scrollTo(0, 0)
  }
  function renderGraph() {
    if (typeView && model.document) return renderTypes()
    const viewed = viewFunction(), doc = model.document
    graphHeading.replaceChildren()
    graphHeading.hidden = false
    if (viewed) {
      const card = document.createElement('div')
      card.className = 'code-signature'
      const name = document.createElement('span')
      name.className = 'code-signature-name'
      name.textContent = functionName(viewed)
      card.append(name)
      if (viewed.signature) {
        const colons = document.createElement('i')
        colons.textContent = '::'
        const chain = document.createElement('span')
        chain.innerHTML = typeChainHtml(viewed.signature)
        card.append(' ', colons, ' ', chain)
      }
      graphHeading.append(card)
      signatureControls(card, viewed)
      const types = document.createElement('button'); types.type = 'button'; types.className = 'tool-button code-signature-action'; types.textContent = '◎ 타입'
      types.title = '이 코드의 모든 타입과 클래스를 그래프로'
      types.onclick = () => { typeView = true; render() }
      graphHeading.append(types)
      if (model.stale) {
        const stale = document.createElement('span')
        stale.className = 'code-stale-chip'
        stale.textContent = '재변환 필요'
        graphHeading.append(stale)
      }
    } else graphHeading.textContent = model === native ? 'VS Code 원문의 그래프가 이곳에 표시됩니다.' : '코드를 변환하면 이곳에 그래프가 표시됩니다. 그래프를 고치면 코드가 다시 쓰여요.'
    surface.classList.toggle('code-stale', model.stale)
    if (viewed?.id === renderedOwner && doc === renderedDoc) return
    if (renderedOwner) viewPositions.set(unversioned(renderedOwner), [surface.scrollLeft, surface.scrollTop])
    renderedOwner = viewed?.id
    renderedDoc = doc
    bodyViews = []
    graphSheet.replaceChildren()
    stats.replaceChildren()
    if (!viewed) return
    for (const id of [viewed.id, ...viewed.equations.map(eq => eq.id)]) {
      const view = renderSourceBody(doc, id, selectGraphNode, (pattern, bodyId) => {
        if (model.stale) return
        history.pause(false)
        selectedNode = null
        highlight({ ...pattern.span, kind: 'pattern', owner: bodyId })
        renderSource(); renderInspector(); renderPlayback()
      }, openNode, model.stale || model === native ? null : bodyEditing(doc, id), blockLayout(id))
      bodyViews.push(view)
      graphSheet.append(view.body)
    }
    surface.scrollTo(...(viewPositions.get(unversioned(viewed.id)) || [0, 0]))
    const count = bodyViews.reduce((sum, view) => ({ nodes: sum.nodes + view.stats.nodes, edges: sum.edges + view.stats.edges }), { nodes: 0, edges: 0 })
    stats.innerHTML = `<span>블록 <b>${count.nodes}</b>개</span><span>연결 <b>${count.edges}</b>개</span>`
  }

  function renderPlayback() {
    const frame = history.calls.get(frameId)
    const describe = reference => describeTraceValue(reference, history.values, id => scopeName(model.document, id))
    for (const view of bodyViews) {
      const callId = view.body.dataset.codeBody === frame?.functionId ? frameId : null
      view.update(history, callId, selectedNode, step, describe)
    }
    surface.style.scrollPaddingTop = `${graphHeading.offsetHeight + 12}px`
    renderCrumb()
    stopButton.disabled=!calculating&&!stdin
    surface.dataset.calculating=String(calculating)
    const omitted = model.result?.debug?.omitted || 0
    const clipped = omitted ? ` · 기록 ${omitted}단계 생략` : ''
    const valuesClipped = model.result?.debug?.valuesOmitted ? ' · 일부 값 생략' : ''
    const final = history.position === history.length ? model.result : null
    summary.textContent = stdin ? '입력 대기 중 (getLine) · 오른쪽 입력 칸에 한 줄을 입력하세요' : calculating ? 'Graph JS 평가 중 · 중단 가능' : model.stale ? '재변환 필요 · 이전 결과 표시 안 함' : final?.error ? `Graph JS 오류: ${final.error.message}${clipped}` : final ? `Graph JS 결과: ${show(final.value)}${sourceValueTruncated(final.value)?' · 표시 일부 생략':''}${clipped}${valuesClipped}` : 'Graph JS'
  }
  // The player's modules' source text, bundled into an exported game (Vite inlines these).
  const playerSources = Object.fromEntries(Object.entries(import.meta.glob(['./typeSystem.js', './classEnv.js', './dataTypes.js', './literals.js', './classMethods.js', './matchGraph.js', './ioRuntime.js', './sourcePrimitives.js', './evaluator.js', './runtime.js', './player.js'], { query: '?raw', import: 'default', eager: true })).map(([path, code]) => [path.slice(2, -3), code]))
  /** Download the game main plays as one HTML file (exportHtml.js, player.js). */
  function exportGame() {
    const fn = current(), doc = model.document
    if (model.stale || !fn || fn.name !== 'main' || !fn.signature.startsWith('IO ')) { toast('main :: IO ()가 play하는 게임을 변환한 뒤 내보내세요.'); return }
    if (!/\bplay\b/.test(model.draft)) { toast('main이 play (program …)로 게임을 실행해야 내보낼 수 있어요.'); return }
    let html
    try {
      const registry = { ...doc, types: doc.types || {}, classes: doc.classes || {}, instances: doc.instances || {} }
      const elaboration = sourceEnvironment(doc, () => elaborationData(registry, { [fn.id]: doc.nodes[fn.id] }))
      const heading = model.draft.match(/\bheading\s+"([^"\\]{1,60})"/)?.[1]
      const title = heading || 'hs-simulate game'
      // Each program keeps its own save in the player (a hash of its code).
      const saveKey = `code-${[...model.draft].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`
      const data = { title, saveKey, definitions: doc.nodes, functionBodies: doc.functionBodies, types: doc.types || {}, entry: fn.id, exactTime: false, elaboration, source: true }
      html = buildPlayerHtml(data, Object.fromEntries(PLAYER_MODULES.map(name => [name, playerSources[name]])))
    } catch (error) { toast(`내보내지 못했습니다 — ${error.message}`); return }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    link.download = `${(html.match(/<title>([^<]*)<\/title>/)?.[1] || 'game').replace(/[^\w가-힣-]+/g, '-').replace(/^-|-$/g, '') || 'game'}.html`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    toast(`${link.download}을(를) 내려받았어요 — 아무 브라우저에서 열어 플레이하세요.`)
  }
  async function evaluate() {
    if (model.stale || !current() || current().arity) return
    clear()
    const token=generation
    calculating=true; stdin=null; model.result=model.highlight=null; render()
    const onWaiting=(output,answer)=>{ if(token!==generation)return; stdin={output,answer}; calculating=false; onNeedInput(); render() }
    const result=await model.evaluateWith((doc,id)=>runner.run(doc,id,{onWaiting}))
    if(token!==generation)return
    calculating=false; stdin=null
    if (model.highlight) highlight(model.highlight)
    history.load(result?.debug?.steps || [])
    render()
    // main played a game: it runs in the play panel over the graph until closed.
    if (result?.game) game = openPlayPanel(document.querySelector('#play-panel'), result.game, result.play, { title: functionName(current()), onClose() { game = null } })
    if (result?.error) {
      if (history.length) {
        history.seek(history.length)
        if (result.debug.omitted && result.error.span) {
          showPosition(result.error.span.owner, null, { ...result.error.span, kind: 'error' })
        }
      }
    } else history.seek(history.length)
  }
  syncFileView()
  render()
  if (host) window.addEventListener('hs-simulate:host-message', receiveHostMessage)
  return { refreshRunLabel, evaluate }
}
