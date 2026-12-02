import { formatSourceValue, sourceValueTruncated } from './sourceValue.js'
import { SourceDocument, SOURCE_STORAGE_KEY, SOURCE_FILES_STORAGE_KEY } from './sourceDocument.js'
import { readSelectedSourceFiles } from './sourceFiles.js'
import { createSourceRunner } from './sourceRunner.js'
import { sourceLocation } from './sourceParser.js'
import { createSourceHistory, describeTraceValue } from './sourceHistory.js'
import { addArgumentOrigin, addTraceInspector } from './sourceDebuggerPanel.js'
import { renderSourceBody } from './sourceGraphView.js'
import { typeChainHtml } from './sourceTypeChain.js'
import { createTextHistory } from './sourceUndo.js'
import { openPlayPanel } from './sourcePlayPanel.js'
import { declarationRange, renderTypeView } from './sourceTypeView.js'
import { SOURCE_TEMPLATES } from './sourceTemplates.js'
import { buildPlayerHtml, PLAYER_MODULES } from './exportHtml.js'
import { elaborationData } from './typedEvaluator.js'
import { createLibrary, DECLARATION_TEMPLATES } from './sourceLibrary.js'
import { compileSource, compileSourceFiles, sourceEnvironment } from './sourceGraph.js'
import { EditError, addDefinition, addParameter, connect as connectNodes, deleteNode, fillSlot, isApplication, literalKind, literalText, nodeText, replaceNode, setSignature, slotRange, wrapNode, editableNode } from './sourceEdit.js'
import { scopeName, sourceArgumentOrigin, sourceBinding, sourceBindingRanges } from './sourceScope.js'

const unversioned = id => id?.replace(/^code:\d+:/, '')
const NEW_SOURCE = 'main :: IO ()\nmain = putStrLn "Hello, Haskell!"\n'

// The whole workspace: the Haskell source (left), its graph (middle) and the inspector (right).
export function initSourcePanel({ onShowGraph = () => {}, onNeedInput = () => {} } = {}) {
  const workspace = document.querySelector('.workspace'), sidebar = workspace.querySelector('.sidebar')
  const pasted = new SourceDocument({ save: data => localStorage.setItem(SOURCE_STORAGE_KEY, JSON.stringify(data)) })
  const imported = new SourceDocument({ fileMode: true, save: data => localStorage.setItem(SOURCE_FILES_STORAGE_KEY, JSON.stringify(data)) })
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
      <label id="code-input-label" for="code-input" class="code-visually-hidden">편집 원문</label><textarea id="code-input" wrap="off" spellcheck="false" aria-describedby="code-support"></textarea>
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
    <details id="code-preview-details"><summary id="code-preview-version">변환된 원문 · 아직 변환되지 않음</summary>
      <pre id="code-source-preview" tabindex="0" aria-label="변환된 원문"></pre>
    </details>
    <details id="code-support"><summary>지원 범위와 제한</summary><p>정의는 한 줄씩, 모든 정의에 구체적인 Int/Bool/Char/String·리스트·함수·IO 시그니처가 필요합니다. main :: IO ()는 IO 런타임이 실행하고 표준 출력을 보여 줍니다: putStrLn·putStr·print·show·return·pure, (&gt;&gt;)·(&gt;&gt;=)·$, 문자열 "…"·문자 'c'·()를 지원합니다(getLine 입력·do 블록은 미지원). 정수·True/False·+ − *·비교·&amp;&amp;·||·if then else·abs/div/mod·백틱 호출·괄호·변수·자기/상호 재귀·빈 줄·-- 주석을 지원합니다. 리스트([Int]·[Bool], 중첩 가능), :·++, 순서 있는 []·[x]·(x:xs)·변수·_ 패턴, 함수 값·부분 적용, map/filter/지연 foldl, 오른쪽 연산자 섹션(< pivot)을 지원합니다. 정의의 인자는 전부 명시합니다. 음수 인자는 (-2)처럼 괄호로 감싸세요.</p><p>사용자가 선택한 UTF-8 .hs 파일만 불러옵니다. 파일당 40,000자, 전체 120,000자, 파일 12개까지 지원합니다. 로컬 module·export·import·qualified·as와 함수/값 목록을 지원합니다. 명시적 Prelude import·hiding·재내보내기·순환 모듈·외부 라이브러리·do 블록·getLine·파일 IO·튜플·가드·let/where·사용자 data·사용자 다형 시그니처는 미지원입니다. 모든 중간 계산은 ±9007199254740991 이내여야 합니다. Graph JS 실행이며 GHC 실행이 아닙니다. 호출 깊이 48·평가 깊이 128, 함수/노드/리스트 검사 각 6,000회, 계산 1.5초(Worker 강제 종료 4초), 노드 기록 20,000개가 상한입니다. 탐색 기록은 최대 4,000단계와 값 참조 10,000개까지 보관하며 초과분은 생략합니다. 리스트 표시는 앞 100개·총 300개·중첩 8단계까지만 요구하며, 나머지는 강제로 계산하지 않고 …로 표시합니다. 계산 한도를 넘으면 오류로 중단합니다. 계산 중단과 기록 재생 중단은 별개입니다.</p><p>분석 문서는 수동 프로젝트와 별도 저장됩니다. 생성 그래프는 읽기 전용이며 원문으로의 역변환은 없습니다.</p></details>
    `
  sidebar.querySelector('.side-heading').after(pane)
  const input = pane.querySelector('textarea'), status = pane.querySelector('#code-status'), preview = pane.querySelector('pre')
  const fileInput = pane.querySelector('#code-file-input'), fileView = pane.querySelector('#code-file-view')
  const moduleSelect = pane.querySelector('#code-module'), fileStatus = pane.querySelector('#code-file-status')
  const fileButton = pane.querySelector('#code-open-files'), removeButton = pane.querySelector('#code-remove-file')
  const previewDetails = pane.querySelector('#code-preview-details'), previewVersion = pane.querySelector('#code-preview-version')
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
    previewDetails.open = true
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
    previewDetails.open = true
    selectedCallId = call.callId
    const site = atSite ? call.site : null
    showPosition(site?.functionId || call.functionId, site?.callId || call.callId,
      site?.span || call.span || model.document.locations[site?.nodeId || call.functionId])
  }

  function selectGraphNode(bodyId, node, key) {
    if (model.stale) return
    history.pause(false)
    previewDetails.open = true
    const doc = model.document
    const binding = sourceBinding(doc, bodyId, node.id, history.calls.get(frameId))
    selectedNode = { bodyId, node, binding }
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
  function showOrigin(origin) {
    history.pause(false)
    const { functionId, callId, node } = origin
    selectedCallId = callId
    showPosition(functionId, callId, origin.range)
    selectGraphNode(functionId, node, node.id)
    onShowGraph()
    const target = surface.querySelector(`[data-code-node="${CSS.escape(node.id)}"]`)
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    target?.focus({ preventScroll: true })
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
    input.setSelectionRange(error.span.start, error.span.end)
  }
  previewDetails.addEventListener('toggle', () => { if (previewDetails.open) scrollPreview() })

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
    undoButton.disabled = !textHistory.canUndo
    redoButton.disabled = !textHistory.canRedo
  }
  function convertNow() {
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
  input.addEventListener('input', () => { clear(); model.edit(input.value); textHistory.push(input.value, { typing: true }); syncHistory(); render() })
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
    pane.querySelector('#code-paste-mode').setAttribute('aria-pressed', String(!fileMode))
    pane.querySelector('#code-files-mode').setAttribute('aria-pressed', String(fileMode))
    fileButton.hidden = !fileMode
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
    removeButton.disabled = input.disabled
    pane.querySelector('#code-convert').disabled = input.disabled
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
  function renderSource() {
    preview.replaceChildren()
    const file = model.sourceFile(), source = file?.source || '', range = model.highlight
    preview.dataset.fileId = file?.id || ''
    preview.dataset.filename = file?.name || ''
    fileView.title = fileView.selectedOptions[0]?.textContent || ''
    previewVersion.textContent = file ? `변환된 원문 v${model.document.version}${file.name ? ' · ' + file.name : ''}` : '변환된 원문 · 아직 변환되지 않음'
    if (!range || model.stale || range.fileId !== file?.id) { preview.textContent = source; return }
    const mark = document.createElement('mark'); mark.textContent = source.slice(range.start, range.end)
    mark.dataset.start = range.start; mark.dataset.end = range.end; mark.dataset.version = range.version
    mark.dataset.fileId = file.id
    const related = sourceBindingRanges(model.document, selectedNode?.binding)
      .filter(item => item.fileId === file.id && (item.end <= range.start || item.start >= range.end))
    let offset = 0
    for (const item of [...related, range].sort((a, b) => a.start - b.start)) {
      preview.append(source.slice(offset, item.start))
      if (item === range) preview.append(mark)
      else {
        const occurrence = document.createElement('span')
        occurrence.className = 'code-source-related'
        Object.assign(occurrence.dataset, { start: item.start, end: item.end })
        occurrence.textContent = source.slice(item.start, item.end)
        preview.append(occurrence)
      }
      offset = item.end
    }
    preview.append(source.slice(offset))
    input.setSelectionRange(range.start, range.end)
    scrollPreview()
  }
  function scrollPreview() {
    const mark = preview.querySelector('mark')
    if (!mark || !previewDetails.open) return
    const top = mark.offsetTop
    if (top < preview.scrollTop || top + mark.offsetHeight > preview.scrollTop + preview.clientHeight) {
      preview.scrollTop = Math.max(0, top - preview.clientHeight / 3)
    }
  }
  function renderInspector() {
    inspector.replaceChildren()
    const heading = document.createElement('h2')
    // All user source is inserted as text, never HTML.
    heading.textContent = selectedNode ? `노드 · ${selectedNode.node.label}` : viewFunction() ? functionName(viewFunction()) : '코드 분석'; inspector.append(heading)
    const text = value => { const p = document.createElement('p'); p.textContent = value; inspector.append(p); return p }
    addNodeEditor()
    const binding = selectedNode?.binding
    if (binding) {
      const { declaration } = binding
      const destination = `${scopeName(model.document, binding.bodyId)} · ${declaration.name}`
      const call = binding.callId == null ? '' : ` · 호출 #${binding.callId}`
      const settled = history.nodes.get(`${binding.callId}:${binding.anchorId}`)
      const value = call ? ` · 현재 값 ${showTrace(binding.value ?? settled?.value)}` : ''
      const kind = declaration.kind === 'parameter' ? '매개변수' : '지역 변수'
      const capture = binding.capture ? ' · 캡처' : ''
      const field = text(`${scopeName(model.document, declaration.bodyId)}의 ${kind} ${declaration.name}${capture}${call}${value}`)
      field.className = 'code-binding-detail'
      const origin = sourceArgumentOrigin(model.document, history, binding.origin)
      addArgumentOrigin(inspector, origin, destination + call, showOrigin)
    } else if (!selectedNode) {
      text(model.stale ? '이전 변환 그래프입니다. 최신 코드는 재변환해야 평가할 수 있습니다.' : current()?.arity ? '매개변수가 있는 함수입니다. 인자가 없는 값에서 호출해 평가하세요.' : '상단 실행 버튼으로 실행합니다. 호출 노드를 두 번 누르면 그 호출의 본문(없으면 정의)으로 들어갑니다.')
    }
    if (model.highlight && !model.stale) {
      const range = model.highlight, file = model.sourceFile(range.fileId), source = file?.source || ''
      const start = sourceLocation(source, range.start), end = sourceLocation(source, range.end)
      text(`${file?.name ? file.name + ' · ' : ''}원문 v${range.version} · ${start.line}:${start.column}–${end.line}:${end.column} · ${range.kind}`)
      const pre = document.createElement('pre'); pre.textContent = source.slice(range.start, range.end); inspector.append(pre)
      if (range.targetDefinition) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'tool-button'; button.textContent = '호출한 함수 정의로 이동'
        button.onclick = () => openDefinition(range.targetDefinition)
        inspector.append(button)
      }
    }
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
    if (model.result) {
      const visibleBody = selectedNode?.bodyId || step?.bodyId
      const frame = history.calls.get(frameId)
      const node = visibleBody === frame?.functionId && history.nodes.get(frameId + ':' + (selectedNode?.node.id || step?.nodeId))
      if (node?.phase === 'done') {
        text('이 단계의 노드 값 · ' + describeTraceValue(node.value, history.values, id => model.document.nodes[id]?.label || id))
      } else if (node?.phase === 'error') {
        text('이 단계의 오류 · ' + node.message)
      }
      if (history.position === history.length) {
        const result = text(model.result.error ? '최종 오류 · ' + model.result.error.message : `최종 Graph JS 결과: ${show(model.result.value)}`)
        if (model.result.debug?.omitted) result.append(' · 나머지 실행 기록 생략')
        if(sourceValueTruncated(model.result.value))result.append(' · 표시 일부 생략 (전체 값의 계산 완료를 뜻하지 않음)')
        result.dataset.truncated=String(sourceValueTruncated(model.result.value))
        result.className = 'code-result'; result.dataset.result = model.result.error ? 'error' : show(model.result.value)
        result.setAttribute('role', 'status')
        if (typeof model.result.output === 'string') {
          const label = document.createElement('label'); label.textContent = '표준 출력 (IO)'
          const out = document.createElement('pre'); out.className = 'code-output'; out.textContent = model.result.output || '(출력 없음)'
          inspector.append(label, out)
        }
      }
      addTraceInspector(inspector, model.document, history, selectedCallId, {
        pause() { history.pause(false); renderPlayback() },
        select(id) { showCall(history.calls.get(id)); inspector.querySelector('#code-trace-call')?.focus() },
        definition: call => showCall(call), site: call => showCall(call, true), origin: showOrigin,
      })
      const equations=new Map((model.document?.functions||[]).flatMap(fn=>(fn.equations||[]).map((eq,i)=>[eq.id,{name:fn.name,index:i+1,calls:new Set()}])))
      for(const call of history.calls.values())equations.get(call.functionId)?.calls.add(call.callId)
      const entered=[...equations.values()].filter(eq=>eq.calls.size)
      if(entered.length){
        const details=document.createElement('details');details.className='code-equation-trace'
        const summary=document.createElement('summary');summary.textContent='실제 진입한 방정식 · 호출별 기록';details.append(summary)
        for(const eq of entered.slice(0,40)){const p=document.createElement('p');p.textContent=`${eq.name} · 방정식 ${eq.index}: ${eq.calls.size}개 호출`;details.append(p)}
        if(entered.length>40)details.append('나머지 방정식 표시는 생략했습니다.')
        inspector.append(details)
      }
      if(model.result.error?.callSpan && history.position === history.length){
        const button=document.createElement('button');button.type='button';button.className='tool-button';button.textContent='오류가 전달된 호출 위치'
        button.onclick=()=>{const range=model.result.error.callSpan;history.pause(false);previewDetails.open=true;showPosition(range.owner,null,range)};inspector.append(button)
      }
    }
  }
  function showTrace(reference) {
    return describeTraceValue(reference, history.values, id => scopeName(model.document, id))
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
      if (input.disabled) return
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
    if (!['Delete', 'Backspace'].includes(event.key) || !selectedNode || event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return
    event.preventDefault()
    const { bodyId, node } = selectedNode
    applyEdit(bodyId, (d, s) => deleteNode(d, s, bodyId, node.id))
  })
  /** The inspector's controls for changing the selected node's code. */
  function addNodeEditor() {
    if (!selectedNode || model.stale) return
    const { bodyId, node } = selectedNode, doc = model.document
    const source = sourceOf(doc, bodyId)
    if (!editableNode(doc, source, bodyId, node.id)) return
    const box = document.createElement('div')
    box.className = 'code-node-editor'
    const kind = literalKind(node)
    if (kind) {
      const form = document.createElement('form')
      const label = document.createElement('label'); label.textContent = { number: '수 리터럴', text: '문자열 리터럴', char: 'Char 리터럴' }[kind]
      const field = document.createElement('input'); field.id = 'code-literal'; field.autocomplete = 'off'; field.spellcheck = false
      field.value = kind === 'char' ? String(node.value).slice(1, -1) : String(node.value)
      label.htmlFor = field.id
      const apply = document.createElement('button'); apply.type = 'submit'; apply.className = 'tool-button'; apply.textContent = '적용'
      form.append(label, field, apply)
      form.onsubmit = event => {
        event.preventDefault()
        let text
        try { text = literalText(kind, field.value) } catch (error) { toast(error.message); return }
        applyEdit(bodyId, (d, s) => replaceNode(d, s, bodyId, node.id, text))
      }
      box.append(form)
    }
    const actions = document.createElement('div'); actions.className = 'code-node-actions'
    if (node.type === 'function') {
      const more = document.createElement('button'); more.type = 'button'; more.className = 'tool-button'; more.textContent = '인자 하나 더 (_)'
      more.title = '이 식을 인자 하나에 더 적용해요: f x → f x _'
      more.onclick = () => applyEdit(bodyId, (d, s) => {
        const text = nodeText(d, s, bodyId, node.id).trim()
        return replaceNode(d, s, bodyId, node.id, `${isApplication(text) ? text : `(${text})`} _`)
      })
      actions.append(more)
    }
    if (node.type !== 'parameter') {
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'tool-button'; remove.textContent = '지우기 (→ _)'
      remove.title = '이 식을 구멍 _ 으로 바꿔요 (Delete)'
      remove.onclick = () => applyEdit(bodyId, (d, s) => deleteNode(d, s, bodyId, node.id))
      actions.append(remove)
    }
    box.append(actions)
    inspector.append(box)
  }
  /** The signature card's controls: edit the type, add a parameter. */
  function signatureControls(card, viewed) {
    const top = model.document.functions.some(fn => fn.id === viewed.id)
    if (!top || model.stale) return
    const inline = (labelText, initial, onApply) => {
      const form = document.createElement('form'); form.className = 'code-inline-edit'
      const field = document.createElement('input'); field.value = initial; field.autocomplete = 'off'; field.spellcheck = false
      field.setAttribute('aria-label', labelText)
      form.append(field)
      form.onsubmit = event => { event.preventDefault(); onApply(field.value) }
      field.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); renderedOwner = null; renderGraph() } })
      return { form, field }
    }
    const typeButton = document.createElement('button'); typeButton.type = 'button'; typeButton.className = 'tool-button code-signature-action'; typeButton.textContent = '타입'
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
    const note = Object.assign(document.createElement('span'), { className: 'code-type-note', textContent: '타입은 생성자(곱)들의 합, 클래스는 메서드와 인스턴스예요. 고치려면 코드의 선언을 고치세요.' })
    graphHeading.append(back, note)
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
      previewDetails.open = true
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
    } else graphHeading.textContent = '코드를 변환하면 이곳에 그래프가 표시됩니다. 그래프를 고치면 코드가 다시 쓰여요.'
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
        previewDetails.open = true
        highlight({ ...pattern.span, kind: 'pattern', owner: bodyId })
        renderSource(); renderInspector(); renderPlayback()
      }, openNode, model.stale ? null : bodyEditing(doc, id), blockLayout(id))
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
  return { refreshRunLabel, evaluate }
}
