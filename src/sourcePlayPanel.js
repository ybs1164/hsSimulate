// The play panel over the graph: a game the code's main played
// (`play (program …)`), running in the calculation Worker (sourceRunner.js'
// game session). The page only draws frames — the widget tree with player.js'
// renderWidget — and sends what happens back: a button's message, the time
// passing (`stepsPerSecond` ticks a second), a key, a restart.
import { renderWidget } from './player.js'

export function openPlayPanel(panel, session, first, { title = 'main', onClose = () => {} } = {}) {
  panel.hidden = false
  panel.innerHTML = `<div class="play-bar"><b></b><span class="play-time"></span>
      <button type="button" class="tool-button icon-only" data-play="toggle" title="일시 정지 / 계속"></button>
      <button type="button" class="tool-button" data-play="step" title="시간 1초 진행">+1s</button>
      <button type="button" class="tool-button" data-play="reset" title="처음 모델로">↺ 다시</button>
      <button type="button" class="tool-button icon-only" data-play="close" title="게임 닫기">×</button></div>
    <div class="play-body"><div class="play-view"></div>
      <aside class="play-side"><label>MODEL</label><pre class="play-model"></pre><label class="play-log-label"></label><p class="play-error" role="alert" hidden></p></aside></div>`
  panel.querySelector('.play-bar b').textContent = `▶ ${title}`
  const $ = (selector) => panel.querySelector(selector)
  let frame = first, running = true, busy = false, closed = false, msgs = [], timer = null

  function render() {
    msgs = []
    const view = $('.play-view')
    if (frame.view.kind === 'error') view.replaceChildren(Object.assign(document.createElement('p'), { className: 'w-error', textContent: frame.view.text }))
    else view.replaceChildren(renderWidget(frame.view, msgs))
    $('.play-time').textContent = `t = ${frame.time.toFixed(1)}s`
    $('[data-play="toggle"]').textContent = running ? '⏸' : '▶'
    $('.play-model').textContent = frame.model
    $('.play-log-label').textContent = `메시지 ${frame.log}개`
  }
  function fail(error) {
    if (closed) return
    running = false
    const note = $('.play-error')
    note.hidden = false
    note.textContent = `게임 오류: ${error.message}`
    render()
  }
  // One request at a time; ticks are skipped while the game is busy.
  async function send(message, { tick = false } = {}) {
    if (closed || (tick && busy)) return
    busy = true
    try { frame = await session.request(message); if (!closed) render() }
    catch (error) { fail(error) }
    finally { busy = false }
  }
  function schedule() {
    clearInterval(timer)
    const slice = 1 / Math.max(1, Math.min(60, frame.stepsPerSecond || 10))
    timer = setInterval(() => { if (running) send({ game: 'tick', dt: slice }, { tick: true }) }, slice * 1000)
  }
  $('.play-view').addEventListener('pointerdown', (event) => {
    const button = event.target.closest('.w-button')
    if (!button) return
    event.preventDefault()
    send({ game: 'dispatch', msg: msgs[Number(button.dataset.msg)] })
  })
  $('[data-play="toggle"]').onclick = () => { running = !running; render() }
  $('[data-play="step"]').onclick = () => send({ game: 'tick', dt: 1 })
  $('[data-play="reset"]').onclick = () => { $('.play-error').hidden = true; running = true; send({ game: 'reset' }) }
  $('[data-play="close"]').onclick = () => close()
  const onKey = (event) => {
    if (closed || !frame.keys || event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.('input, textarea, select')) return
    event.preventDefault()
    send({ game: 'key', key: event.key })
  }
  window.addEventListener('keydown', onKey)
  function close() {
    if (closed) return
    closed = true
    clearInterval(timer)
    window.removeEventListener('keydown', onKey)
    session.stop()
    panel.hidden = true
    panel.replaceChildren()
    onClose()
  }
  render()
  schedule()
  return { close, get closed() { return closed } }
}
