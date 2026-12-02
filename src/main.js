import './style.css'
import { initSourcePanel } from './sourcePanel.js'
import { initWorkspaceResize } from './workspaceResize.js'
import { setClassLabels } from './typeSystem.js'
import { classLabel } from './classGroups.js'

// The app is one workspace: Haskell source on the left (the single source of
// truth), its graph in the middle — read from the code and edited back into
// it — and the inspector on the right. sourcePanel.js does the work; this file
// only lays out the shell it fills in.
setClassLabels(classLabel)

const shortcutModifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

document.querySelector('#app').innerHTML = `
  <main class="shell">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">λ</span><span>hs / simulate</span><span class="beta">v2</span></div>
      <div class="top-actions"><button class="tool-button" id="help">도움말</button></div>
    </header>
    <section class="workspace code-mode">
      <aside class="sidebar">
        <div class="side-heading"><div><span class="eyebrow">작업 공간</span><h1>Haskell 코드</h1></div></div>
      </aside>
      <section class="canvas-panel">
        <div class="canvas-toolbar"><div class="breadcrumbs"></div><div class="toolbar-actions"><button class="tool-button icon-only" id="undo" disabled>↶</button><button class="tool-button icon-only" id="redo" disabled>↷</button><details class="project-menu"><summary class="tool-button">프로젝트</summary><div class="project-menu-items"></div></details><button class="tool-button primary" id="run">▶ <span>실행</span></button></div></div>
        <div class="canvas-wrap"><div id="play-panel" hidden></div></div>
        <footer class="canvas-footer"><span class="footer-spacer"></span><span class="shortcut"><kbd data-shortcut="Enter"></kbd><span id="run-shortcut-label">실행</span></span></footer>
      </section>
      <aside class="inspector" id="inspector-panel"><div class="inspector-title"><span>속성</span></div></aside>
    </section>
  </main>
`

function setupShortcutHints() {
  document.querySelector('#undo').title = `실행 취소 (${shortcutModifier} Z)`
  document.querySelector('#redo').title = `다시 실행 (${shortcutModifier} Shift Z)`
  document.querySelectorAll('[data-shortcut]').forEach((el) => { el.textContent = `${shortcutModifier} ${el.dataset.shortcut}` })
}

function setupTopBar() {
  document.querySelector('#help').onclick = () => {
    const dialog = document.createElement('dialog')
    dialog.className = 'help-dialog'
    dialog.innerHTML = `<h2>코드와 그래프</h2><ul>
      <li>왼쪽의 Haskell 코드가 원본이에요. 고친 뒤 <b>그래프로 변환</b>하면 가운데 그래프가 바뀌어요.</li>
      <li>그래프를 고치면 코드가 다시 쓰여요: 블록 오른쪽 출력 포트를 다른 블록의 슬롯이나 Output으로 끌어 잇고, 사이드바의 값·함수를 슬롯에 끌어 놓아요. 빈 슬롯은 구멍 <code>_</code>이에요.</li>
      <li>블록을 고르고 Delete를 누르면 그 식이 <code>_</code>로 바뀌어요. 오른쪽 속성 패널에는 보고 있는 함수와 실행 결과가 나와요.</li>
      <li>호출 블록을 두 번 누르면 그 호출(실행 기록이 있으면) 또는 정의로 들어가요. 경로의 ← 코드로 돌아와요.</li>
      <li><code>main :: IO ()</code>는 실행하고, 인자 없는 값은 평가해요. <code>import Game</code>의 <code>play</code>로 게임을 실행해요.</li>
    </ul><p>${shortcutModifier} K: 사이드바 검색 · ${shortcutModifier} Enter: 실행 · ${shortcutModifier} Z: 실행 취소</p><p>코드는 이 브라우저에 자동으로 저장돼요. 실행기(Graph JS)는 이 컴퓨터에서 돌아가요.</p><form method="dialog"><button class="tool-button">닫기</button></form>`
    document.body.append(dialog)
    dialog.addEventListener('close', () => dialog.remove())
    dialog.showModal()
  }
  const menu = document.querySelector('.project-menu')
  document.addEventListener('click', (event) => { if (!event.target.closest('.project-menu')) menu.open = false })
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') menu.open = false })
  menu.addEventListener('click', (event) => { if (event.target.closest('button')) menu.open = false })
  menu.addEventListener('change', () => { menu.open = false })
}

// On a phone-width screen the workspace shows one column at a time, picked
// from a tab bar at the bottom: the code, the graph, or the inspector.
const mobileQuery = matchMedia('(max-width:680px)')
const MOBILE_VIEWS = [['sidebar', '코드'], ['canvas', '그래프'], ['inspector', '속성']]
function showMobileView(view) {
  if (!mobileQuery.matches) return
  const workspace = document.querySelector('.workspace')
  workspace.dataset.view = view
  document.querySelectorAll('.mobile-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)))
}
function setupMobileTabs() {
  const bar = document.createElement('nav')
  bar.className = 'mobile-tabs'
  bar.setAttribute('role', 'tablist')
  bar.setAttribute('aria-label', '화면')
  bar.innerHTML = MOBILE_VIEWS.map(([view, label]) => `<button type="button" role="tab" data-view="${view}" aria-selected="false">${label}</button>`).join('')
  document.querySelector('.shell').append(bar)
  bar.querySelectorAll('button').forEach((b) => { b.onclick = () => showMobileView(b.dataset.view) })
  document.querySelector('.workspace').dataset.view = 'canvas'
  showMobileView('canvas')
  mobileQuery.addEventListener('change', () => showMobileView(document.querySelector('.workspace').dataset.view))
}

function main() {
  setupShortcutHints()
  setupTopBar()
  const workspace = document.querySelector('.workspace')
  const setWorkspaceMode = initWorkspaceResize({ workspace, sidebar: workspace.querySelector('.sidebar'), onResizeStart() {} })
  setWorkspaceMode(true)
  setupMobileTabs()
  initSourcePanel({
    onShowGraph() { showMobileView('canvas') },
    // getLine is answered in the inspector: make sure it's showing.
    onNeedInput() { showMobileView('inspector') },
  })
}
main()
