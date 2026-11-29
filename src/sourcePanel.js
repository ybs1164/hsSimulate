import { formatSourceValue, sourceValueTruncated } from './sourceValue.js'
import { SourceDocument, SOURCE_STORAGE_KEY, SOURCE_FILES_STORAGE_KEY } from './sourceDocument.js'
import { readSelectedSourceFiles } from './sourceFiles.js'
import { createSourceRunner } from './sourceRunner.js'
import { sourceLocation } from './sourceParser.js'
import { createSourceHistory, describeTraceValue } from './sourceHistory.js'
import { addArgumentOrigin, addTraceInspector } from './sourceDebuggerPanel.js'
import { renderSourceBody } from './sourceGraphView.js'
import { scopeName, scopeTone, sourceArgumentOrigin, sourceBinding, sourceBindingRanges } from './sourceScope.js'

// Read-only analysis uses the existing Graph area, never loadProject/autosave.
export function initSourcePanel({ onEnter, onLeave, onLayoutChange, onShowGraph, onNeedInput = () => {} }) {
  const workspace = document.querySelector('.workspace'), sidebar = workspace.querySelector('.sidebar')
  const heading = sidebar.querySelector('.side-heading h1')
  const manualTitle = heading.textContent
  const pasted = new SourceDocument({ save: data => localStorage.setItem(SOURCE_STORAGE_KEY, JSON.stringify(data)) })
  const imported = new SourceDocument({ fileMode: true, save: data => localStorage.setItem(SOURCE_FILES_STORAGE_KEY, JSON.stringify(data)) })
  const modeKey = 'hs-simulate:code-source-mode'
  let model = pasted, fileRequest = 0, draftTarget = null
  let active = false, selectedNode = null, calculating = false, generation = 0, stdin = null
  const runner=createSourceRunner()
  const show=formatSourceValue
  const manual = document.createElement('div')
  manual.className = 'code-manual-tools'
  ;[...sidebar.children].filter(el => !el.matches('.side-heading, .workspace-resizer')).forEach(el => manual.append(el))
  const tabs = document.createElement('div')
  tabs.className = 'code-mode-tabs'; tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Workspace 모드')
  tabs.innerHTML = '<button id="code-tab" type="button" role="tab" aria-controls="code-pane" aria-selected="false">코드</button><button id="manual-tab" type="button" role="tab" aria-controls="manual-tools" aria-selected="true">수동 그래프</button>'
  manual.id = 'manual-tools'; manual.setAttribute('role', 'tabpanel'); manual.setAttribute('aria-labelledby', 'manual-tab')
  const pane = document.createElement('section')
  pane.className = 'code-pane'; pane.id = 'code-pane'; pane.hidden = true; pane.setAttribute('role', 'tabpanel'); pane.setAttribute('aria-labelledby', 'code-tab')
  pane.innerHTML = `<div class="code-file-controls">
      <button type="button" class="tool-button" id="code-open-files">.hs 파일 열기</button>
      <button type="button" class="tool-button" id="code-paste-mode">붙여넣기</button>
      <button type="button" class="tool-button" id="code-files-mode">파일 작업</button>
      <input type="file" id="code-file-input" aria-label=".hs 파일 선택" accept=".hs" multiple hidden>
    </div>
    <div id="code-file-controls" hidden>
      <label for="code-file-view">현재 보고 있는 파일</label>
      <select id="code-file-view"></select>
      <button type="button" class="tool-button" id="code-remove-file">현재 파일 제거</button>
    </div>
    <p id="code-file-status" role="status" hidden></p>
    <div id="code-module-controls" hidden><label for="code-module">평가 대상 모듈</label><select id="code-module"></select></div>
    <label id="code-input-label" for="code-input">편집 원문</label><textarea id="code-input" wrap="off" spellcheck="false" aria-describedby="code-support"></textarea>
    <button type="button" id="code-convert" class="tool-button primary">그래프로 변환</button>
    <p id="code-status" role="status" aria-live="polite"></p>
    <button type="button" id="code-error-location" class="tool-button" hidden>편집 원문의 오류 위치 열기</button>
    <section class="code-target" aria-labelledby="code-target-heading">
      <h2 id="code-target-heading">평가 대상</h2>
      <p id="code-target-name"></p>
      <ul id="code-functions" aria-label="분석 함수와 값"></ul>
    </section>
    <details id="code-preview-details"><summary id="code-preview-version">변환된 원문 · 아직 변환되지 않음</summary>
      <pre id="code-source-preview" tabindex="0" aria-label="변환된 원문"></pre>
    </details>
    <details id="code-support"><summary>지원 범위와 제한</summary><p>정의는 한 줄씩, 모든 정의에 구체적인 Int/Bool/Char/String·리스트·함수·IO 시그니처가 필요합니다. main :: IO ()는 IO 런타임이 실행하고 표준 출력을 보여 줍니다: putStrLn·putStr·print·show·return·pure, (&gt;&gt;)·(&gt;&gt;=)·$, 문자열 "…"·문자 'c'·()를 지원합니다(getLine 입력·do 블록은 미지원). 정수·True/False·+ − *·비교·&amp;&amp;·||·if then else·abs/div/mod·백틱 호출·괄호·변수·자기/상호 재귀·빈 줄·-- 주석을 지원합니다. 리스트([Int]·[Bool], 중첩 가능), :·++, 순서 있는 []·[x]·(x:xs)·변수·_ 패턴, 함수 값·부분 적용, map/filter/지연 foldl, 오른쪽 연산자 섹션(< pivot)을 지원합니다. 정의의 인자는 전부 명시합니다. 음수 인자는 (-2)처럼 괄호로 감싸세요.</p><p>사용자가 선택한 UTF-8 .hs 파일만 불러옵니다. 파일당 40,000자, 전체 120,000자, 파일 12개까지 지원합니다. 로컬 module·export·import·qualified·as와 함수/값 목록을 지원합니다. 명시적 Prelude import·hiding·재내보내기·순환 모듈·외부 라이브러리·do 블록·getLine·파일 IO·튜플·가드·let/where·사용자 data·사용자 다형 시그니처는 미지원입니다. 모든 중간 계산은 ±9007199254740991 이내여야 합니다. Graph JS 실행이며 GHC 실행이 아닙니다. 호출 깊이 48·평가 깊이 128, 함수/노드/리스트 검사 각 6,000회, 계산 1.5초(Worker 강제 종료 4초), 노드 기록 20,000개가 상한입니다. 탐색 기록은 최대 4,000단계와 값 참조 10,000개까지 보관하며 초과분은 생략합니다. 리스트 표시는 앞 100개·총 300개·중첩 8단계까지만 요구하며, 나머지는 강제로 계산하지 않고 …로 표시합니다. 계산 한도를 넘으면 오류로 중단합니다. 계산 중단과 기록 재생 중단은 별개입니다.</p><p>분석 문서는 수동 프로젝트와 별도 저장됩니다. 생성 그래프는 읽기 전용이며 원문으로의 역변환은 없습니다.</p></details>
    `
  sidebar.querySelector('.side-heading').after(tabs, manual, pane)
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
  stopButton.textContent = '계산 중단'
  stopButton.hidden = true
  stopButton.disabled = true
  document.querySelector('#run').after(stopButton)
  const surface = document.createElement('div')
  surface.className = 'code-surface'; surface.hidden = true
  surface.innerHTML = `<div class="code-graph-heading"></div>
    <details class="code-call-browser"><summary>호출 요약</summary><div class="code-call-list"></div></details>
    <div class="code-graph-sheet"></div>`
  const graphHeading = surface.querySelector('.code-graph-heading'), graphSheet = surface.querySelector('.code-graph-sheet')
  const callBrowser = surface.querySelector('.code-call-browser')
  const callSummary = callBrowser.querySelector('summary'), callList = callBrowser.querySelector('.code-call-list')
  callBrowser.addEventListener('toggle', renderCallBrowser)
  surface.addEventListener('click', event => {
    if (!event.target.closest('button, summary, .code-node, .code-call-browser')) clearNodeSelection()
  })
  surface.addEventListener('keydown', event => {
    if (event.key === 'Escape') clearNodeSelection()
  })
  document.querySelector('.canvas-wrap').append(surface)
  const inspector = document.createElement('div'); inspector.className = 'code-inspector'; inspector.hidden = true
  document.querySelector('.inspector').append(inspector)
  const summary = document.createElement('span'); summary.className = 'code-runtime-status'; summary.hidden = true; summary.setAttribute('role', 'status'); summary.setAttribute('aria-live', 'polite')
  document.querySelector('.canvas-footer').append(summary)
  const crumb = document.createElement('b'); crumb.className = 'code-crumb'; crumb.hidden = true
  document.querySelector('.breadcrumbs').append(crumb)
  const controls = document.createElement('div')
  controls.className = 'code-history'
  controls.hidden = true
  controls.setAttribute('role', 'group')
  controls.setAttribute('aria-label', '실행 기록 탐색')
  controls.innerHTML = `<div class="code-history-buttons">
    <button type="button" class="tool-button" id="code-history-first">처음</button>
    <button type="button" class="tool-button" id="code-history-prev">이전</button>
    <button type="button" class="tool-button" id="code-history-next">다음</button>
    <button type="button" class="tool-button" id="code-stop-playback">자동 재생</button>
    <button type="button" class="tool-button" id="code-history-find">현재 노드 찾기</button>
    </div><output id="code-history-position"></output>`
  document.querySelector('.canvas-wrap').before(controls)
  const history = createSourceHistory(showStep)
  const savedDisabled = new Map(), viewPositions = new Map()
  const commands = [...document.querySelectorAll('#undo, #redo, #back-graph, .project-menu button, .project-menu select')]
  let frameId = null, selectedCallId = null, graphOwner = null, step = null
  let renderedOwner = null, renderedDoc = null, bodyViews = []
  const current = () => model.document?.functions.find(f => f.id === model.selected)
  const viewFunction = () => {
    const doc = model.document, id = graphOwner || model.selected
    if (!doc?.functionBodies[id]) return null
    return doc.functions.find(fn => fn.id === id) || { id, name: scopeName(doc, id), equations: [] }
  }
  const clear = () => {
    generation++
    runner.cancel()
    calculating = false
    stdin = null
    history.load([])
    selectedNode = frameId = selectedCallId = graphOwner = step = null
    callBrowser.open = false
    viewPositions.clear()
  }
  stopButton.onclick = () => {
    clear()
    model.result = { error: { message: '사용자가 계산을 중단했습니다.' }, events: [] }
    render()
  }
  const control = id => controls.querySelector('#' + id)
  control('code-history-first').onclick = () => history.seek(0)
  control('code-history-prev').onclick = () => { previewDetails.open = true; history.seek(history.position - 1) }
  control('code-history-next').onclick = () => { previewDetails.open = true; history.seek(history.position + 1) }
  control('code-stop-playback').onclick = () => history.playing ? history.pause() : history.play()
  control('code-history-find').onclick = findNode

  function findNode() {
    const node = surface.querySelector('.code-step-node')
    node?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    node?.focus({ preventScroll: true })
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
    if (!active || !model.document) return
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
      if (active) {
        clear()
        chooseSource(imported)
        syncFileView()
      }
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

  function mode(value) {
    if (active === value) return
    clear(); model.result = model.highlight = null
    controls.hidden = true
    active = value
    if (active) onEnter()
    workspace.classList.toggle('code-mode', active)
    heading.textContent = active ? 'Haskell 코드 분석' : manualTitle
    stopButton.hidden = !active
    document.querySelector('.project-menu').open = false
    document.querySelector('.mobile-tabs [data-view="sidebar"]').textContent = active ? '코드' : '블록'
    onLayoutChange(active)
    manual.hidden = active; pane.hidden = !active; surface.hidden = !active; inspector.hidden = !active; summary.hidden = !active; crumb.hidden = !active
    tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', String((b.id === 'code-tab') === active)))
    for (const button of commands) {
      if (active) { savedDisabled.set(button, button.disabled); button.disabled = true }
      else button.disabled = savedDisabled.get(button)
    }
    if (active) { syncFileView(); render() }
    else onLeave()
  }
  tabs.querySelector('#code-tab').onclick = () => mode(true)
  tabs.querySelector('#manual-tab').onclick = () => mode(false)
  tabs.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault(); mode(!active); tabs.querySelector(active ? '#code-tab' : '#manual-tab').focus()
  })
  // Existing global edit shortcuts must never mutate the hidden manual graph.
  window.addEventListener('keydown', event => {
    if (!active) return
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); evaluate() }
  })
  input.addEventListener('input', () => { clear(); model.edit(input.value); render() })
  pane.querySelector('#code-convert').onclick = () => {
    clear()
    if (model.convert(undefined, true, model.files ? (moduleSelect.value || model.moduleName) : undefined) && model.files) {
      draftTarget = null
      if (!model.storageError) {
        try { localStorage.setItem(modeKey, 'files') } catch { /* file data is already saved */ }
      }
    }
    reportFiles('')
    render()
  }
  for (const [target, key] of [[pasted, SOURCE_STORAGE_KEY], [imported, SOURCE_FILES_STORAGE_KEY]]) {
    try { target.restore(JSON.parse(localStorage.getItem(key) || 'null')) }
    catch { /* unreadable analysis storage cannot affect the manual project */ }
  }
  try { if (imported.files.length && localStorage.getItem(modeKey) !== 'paste') model = imported }
  catch { /* paste remains available even if storage is disabled */ }
  syncFileView()

  function refreshRunLabel() {
    if (!active) return
    const button = document.querySelector('#run'), fn = current()
    button.querySelector('span').textContent = fn ? `평가 ${functionName(fn)}` : '분석 값 선택'
    button.disabled = calculating || model.stale || !fn || fn.arity > 0
    button.title = model.stale ? '코드를 그래프로 변환하세요' : fn?.arity ? '인자가 없는 최상위 값만 평가합니다' : 'Graph JS로 선택한 코드 값을 한 번 평가합니다 (Ctrl/⌘+Enter)'
    document.querySelector('#run-shortcut-label').textContent = '선택 값 평가'
  }
  const functionName = fn => model.files && fn.moduleName ? `${fn.moduleName}.${fn.name}` : fn.name
  function renderStatus() {
    const errorLabel = { syntax: '구문 오류', names: '이름 오류', types: '타입 오류', support: '미지원', dependency: '모듈 의존성 오류', range: '범위 오류' }[model.error?.stage]
    status.textContent = model.error ? [model.document && '재변환 필요', errorLabel, model.error.message].filter(Boolean).join(' · ')
      : model.stale ? (model.document ? `재변환 필요 · 아래 그래프는 이전 v${model.document.version}입니다` : model.files ? '.hs 파일을 선택하고 변환하세요.' : '코드를 붙여 넣고 변환하세요')
        : `v${model.document.version} 변환 완료 · 그래프는 읽기 전용`
    if (model.storageError) status.append(' · 브라우저 저장 실패. 현재 편집은 이 탭에 남아 있습니다.')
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
    pane.querySelector('#code-target-name').textContent = model.stale && moduleSelect.value
      ? `${moduleSelect.value} · 변환 후 값을 선택하세요.`
      : current() ? functionName(current()) : '변환 후 함수나 값을 선택하세요.'
    const list = pane.querySelector('ul'); list.replaceChildren()
    for (const fn of model.document?.functions || []) {
      if (fileMode && fn.moduleName !== model.moduleName) continue
      const li = document.createElement('li'), button = document.createElement('button')
      button.type = 'button'; button.dataset.codeFunction = fn.id; button.textContent = `${fn.name} :: ${fn.signature}`
      button.setAttribute('aria-pressed', String(model.selected === fn.id))
      button.onclick = () => { clear(); model.selectFunction(fn.id); highlight(model.highlight); render(); onShowGraph() }
      li.append(button); list.append(li)
    }
    crumb.textContent = `코드 / ${current() ? functionName(current()) : '미변환'}`
    renderSource(); renderGraph(); renderInspector(); renderPlayback()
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
      text(model.stale ? '이전 변환 그래프입니다. 최신 코드는 재변환해야 평가할 수 있습니다.' : current()?.arity ? '매개변수가 있는 함수입니다. 인자가 없는 값에서 호출해 평가하세요.' : '상단 평가 버튼으로 선택한 값을 실행합니다.')
    }
    if (model.highlight && !model.stale) {
      const range = model.highlight, file = model.sourceFile(range.fileId), source = file?.source || ''
      const start = sourceLocation(source, range.start), end = sourceLocation(source, range.end)
      text(`${file?.name ? file.name + ' · ' : ''}원문 v${range.version} · ${start.line}:${start.column}–${end.line}:${end.column} · ${range.kind}`)
      const pre = document.createElement('pre'); pre.textContent = source.slice(range.start, range.end); inspector.append(pre)
      if (range.targetDefinition) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'tool-button'; button.textContent = '호출한 함수 정의로 이동'
        button.onclick = () => {
          previewDetails.open = true
          if (!model.files && model.document.functions.some(fn => fn.id === range.targetDefinition)) {
            clear()
            model.selectFunction(range.targetDefinition)
            render()
            return
          }
          history.pause(false)
          showPosition(range.targetDefinition, null, model.document.locations[range.targetDefinition])
        }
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

  function renderGraph() {
    const viewed = viewFunction(), doc = model.document
    graphHeading.textContent = viewed
      ? `${functionName(viewed)}${viewed.signature ? ' :: ' + viewed.signature : ''} · v${doc.version}${model.stale ? ' · 재변환 필요' : ''}`
      : '코드를 변환하면 이곳에 읽기 전용 그래프가 표시됩니다.'
    surface.classList.toggle('code-stale', model.stale)
    if (viewed?.id === renderedOwner && doc === renderedDoc) return
    if (renderedOwner && doc === renderedDoc) viewPositions.set(renderedOwner, [surface.scrollLeft, surface.scrollTop])
    renderedOwner = viewed?.id
    renderedDoc = doc
    bodyViews = []
    graphSheet.replaceChildren()
    if (!viewed) return
    for (const id of [viewed.id, ...viewed.equations.map(eq => eq.id)]) {
      const view = renderSourceBody(doc, id, selectGraphNode, (pattern, bodyId) => {
        if (model.stale) return
        history.pause(false)
        selectedNode = null
        previewDetails.open = true
        highlight({ ...pattern.span, kind: 'pattern', owner: bodyId })
        renderSource(); renderInspector(); renderPlayback()
      })
      bodyViews.push(view)
      graphSheet.append(view.body)
    }
    surface.scrollTo(...(viewPositions.get(viewed.id) || [0, 0]))
  }

  function renderCallBrowser() {
    callBrowser.hidden = !history.length
    if (!history.length) { callList.replaceChildren(); return }
    const frame = history.calls.get(frameId)
    const children = frame ? [...history.childCalls(frame.callId)] : []
    callSummary.textContent = frame ? `호출 요약 · #${frame.callId}의 하위 호출 ${children.length}개` : '호출 요약'
    if (!callBrowser.open) { callList.replaceChildren(); return }
    const doc = model.document
    const rows = document.createDocumentFragment()
    const parent = history.calls.get(frame?.parentCallId)
    const button = (call, text) => {
      const control = document.createElement('button')
      control.type = 'button'
      control.className = 'tool-button code-call-open'
      control.dataset.openCall = call.callId
      control.textContent = text
      control.onclick = () => { showCall(call); callSummary.focus({ preventScroll: true }) }
      return control
    }
    if (parent) rows.append(button(parent, `기록상 부모 · ${scopeName(doc, parent.functionId)} · #${parent.callId}`))
    for (const call of children) {
      const row = document.createElement('div')
      row.className = 'code-call-row'
      row.dataset.scopeTone = scopeTone(doc, call.functionId)
      const name = scopeName(doc, call.functionId)
      const open = button(call, `${name} · #${call.callId} · 본문 보기`)
      const argumentsText = call.args.map((arg, index) => `${doc.nodes[call.functionId].params[index] || index + 1}=${showTrace(arg)}`)
      const status = call.status === 'running' ? '평가 중' : call.status === 'error' ? '오류' : showTrace(call.value)
      const summary = document.createElement('span')
      summary.className = 'code-call-values'
      summary.textContent = `${argumentsText.join(', ')}${argumentsText.length ? ' → ' : ''}${status}`
      summary.title = summary.textContent
      row.dataset.callStatus = call.status
      row.append(open, summary)
      rows.append(row)
    }
    if (!children.length) {
      const message = document.createElement('p')
      message.textContent = '현재 단계까지 이 본문에서 기록된 하위 호출이 없습니다.'
      rows.append(message)
    }
    callList.replaceChildren(rows)
  }

  function renderPlayback() {
    const frame = history.calls.get(frameId)
    for (const view of bodyViews) {
      const callId = view.body.dataset.codeBody === frame?.functionId ? frameId : null
      view.update(history, callId, selectedNode, step)
    }
    surface.style.scrollPaddingTop = `${graphHeading.offsetHeight + 12}px`
    renderCallBrowser()
    if (!active) return
    stopButton.disabled=!calculating&&!stdin
    controls.hidden = !history.length
    const { position, length, playing } = history
    control('code-history-first').disabled = position === 0
    control('code-history-prev').disabled = position === 0
    control('code-history-next').disabled = position === length
    control('code-history-find').disabled = !surface.querySelector('.code-step-node')
    control('code-stop-playback').disabled = position === length
    control('code-stop-playback').textContent = playing ? '일시정지' : '자동 재생'
    control('code-stop-playback').setAttribute('aria-pressed', String(playing))
    const omitted = model.result?.debug?.omitted || 0
    const clipped = omitted ? ` · 기록 ${omitted}단계 생략` : ''
    const valuesClipped = model.result?.debug?.valuesOmitted ? ' · 일부 값 생략' : ''
    const phase = { start: '노드 진입', done: '노드 평가됨', error: '노드 오류' }[history.event?.phase]
      || { enter: '호출 진입', return: '호출 반환', equation: '방정식 선택', 'call-error': '호출 오류', finish: '실행 종료' }[history.event?.kind]
      || '실행 전'
    control('code-history-position').textContent = `기록 ${position}/${length}${omitted ? ` (전체 ${length + omitted})` : ''} · ${phase}${clipped}${valuesClipped}`
    surface.dataset.calculating=String(calculating)
    const final = history.position === history.length ? model.result : null
    summary.textContent = stdin ? '입력 대기 중 (getLine) · 오른쪽 입력 칸에 한 줄을 입력하세요' : calculating ? 'Graph JS 계산 중 · 계산 중단 가능' : model.stale ? '재변환 필요 · 이전 결과 표시 안 함' : history.playing ? '실행 기록 재생 중 · 계산은 한 번만 실행' : final?.error ? `Graph JS 오류: ${final.error.message}` : final ? `Graph JS 결과: ${show(final.value)}${sourceValueTruncated(final.value)?' · 표시 일부 생략':''}` : history.length ? '실행 기록 탐색 중' : '읽기 전용 코드 그래프 · Graph JS'
  }
  async function evaluate() {
    if (!active || model.stale || !current() || current().arity) return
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
    if (result?.error) {
      if (history.length) {
        history.seek(history.length)
        if (result.debug.omitted && result.error.span) {
          showPosition(result.error.span.owner, null, { ...result.error.span, kind: 'error' })
        }
      }
    } else history.play()
  }
  return { get active() { return active }, refreshRunLabel, evaluate }
}
