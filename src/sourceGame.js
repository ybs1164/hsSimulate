// A game from the code: `main = play (program …)` hands its Program to the
// game runtime (runtime.js), which keeps it here, in the calculation
// Worker, and answers the page with plain frames — the widget tree (each
// button's message as an index into this frame's messages), the time, the
// model shown as Haskell, the message log's length. Every step of the game
// is one evaluator call with its own limits (evaluator.js' guarded).
import { createGame } from './runtime.js'
import { showValue } from './evaluator.js'

export function createSourceGame(ev, program, document, within = (run) => run()) {
  const game = within(() => createGame(ev, program))
  let messages = []
  const plain = (w) => {
    if (w.kind === 'button') { messages.push(w.msg); return { ...w, msg: messages.length - 1 } }
    if (w.children) return { ...w, children: w.children.map(plain) }
    if (w.child) return { ...w, child: plain(w.child) }
    return w
  }
  function frame() {
    messages = []
    let view
    try { view = plain(within(() => game.view())) } catch (error) { view = { kind: 'error', text: `view: ${error.message}` } }
    let model
    try { model = showValue(game.model, document.types || {}) } catch { model = '…' }
    return { view, model, time: game.time, log: game.log.length, stepsPerSecond: game.stepsPerSecond, keys: within(() => game.subscriptions().keys.length) > 0 }
  }
  return {
    frame,
    /** One request from the page: { game: 'dispatch' | 'tick' | 'key' | 'reset', … } → the next frame. */
    handle(request) {
      within(() => {
        if (request.game === 'dispatch') { const msg = messages[request.msg]; if (msg !== undefined) game.dispatch(msg) }
        else if (request.game === 'tick') game.tick(Math.max(0, Math.min(1, Number(request.dt) || 0)))
        else if (request.game === 'key') game.keyPressed(String(request.key))
        else if (request.game === 'reset') game.reset()
      })
      return frame()
    },
  }
}
