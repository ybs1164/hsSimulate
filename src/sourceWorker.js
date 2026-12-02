import { evaluateSource } from './sourceGraph.js'

// One run per Worker. A program waiting on getLine keeps its continuation
// here; the page answers with `{ input }` and the run goes on.
let pending = null
let game = null // a program's game, once main has played it

self.onmessage = ({ data }) => {
  if (data && 'game' in data) {
    if (!game) return
    try { self.postMessage({ frame: game.handle(data) }) }
    catch (error) { self.postMessage({ gameError: error.message }) }
    return
  }
  if (data && 'input' in data) {
    if (!pending) return
    const resume = pending
    pending = null
    report(() => resume(data.input))
    return
  }
  report(() => evaluateSource(data.document, data.functionId))
}

function report(run) {
  try {
    const result = run()
    if (result.waiting) {
      pending = result.resume
      self.postMessage({ waiting: result.waiting, output: result.output })
      return
    }
    // Graph/Map references stay inside the worker. IDs identify each invocation.
    const events = result.allEvents.map(({ graph, frame, ...event }) => event)
    const error = result.error && Object.fromEntries(['message', 'stage', 'span', 'fileId', 'line', 'column', 'callSpan'].map((k) => [k, result.error[k]]))
    if (result.game) game = result.game
    self.postMessage({ value: result.value, output: result.output, error, events: result.events, allEvents: events, debug: result.debug, ...(result.game && { play: result.game.frame() }) })
  } catch (error) {
    self.postMessage({ error: { message: error.message, stage: error.stage, span: error.span, fileId: error.fileId }, events: [], allEvents: [] })
  }
}
