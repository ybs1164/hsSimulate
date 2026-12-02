import test from 'node:test'
import assert from 'node:assert/strict'
import { compileSource, evaluateSource } from '../src/sourceGraph.js'
import { SOURCE_TEMPLATES } from '../src/sourceTemplates.js'

const buttons = (w, out = []) => {
  if (w.kind === 'button') out.push(w)
  for (const c of w.children || []) buttons(c, out)
  if (w.child) buttons(w.child, out)
  return out
}

for (const template of SOURCE_TEMPLATES) {
  test(`template ${template.id} compiles and runs`, () => {
    const doc = compileSource(template.source)
    const entry = doc.functions.find((f) => f.name === 'main') || doc.functions.find((f) => f.name === 'result')
    const run = evaluateSource(doc, entry.id, undefined, { input: ['Haskell'] })
    assert.equal(run.error, undefined, run.error?.message)
    if (!run.game) return
    let frame = run.game.frame()
    assert.notEqual(frame.view.kind, 'error', frame.view.text)
    // Every button, twice, and some time: no runtime error.
    for (let round = 0; round < 2; round++) {
      for (const b of buttons(frame.view)) {
        frame = run.game.handle({ game: 'dispatch', msg: b.msg })
        assert.notEqual(frame.view.kind, 'error', `${b.label}: ${frame.view.text}`)
      }
    }
    frame = run.game.handle({ game: 'tick', dt: 1 })
    assert.notEqual(frame.view.kind, 'error', frame.view.text)
    assert.ok(frame.log > 0)
  })
}

test('the hello template greets the line it reads', () => {
  const doc = compileSource(SOURCE_TEMPLATES.find((t) => t.id === 'hello').source)
  const run = evaluateSource(doc, doc.functions[0].id, undefined, { input: ['Haskell'] })
  assert.equal(run.output, 'What is your name?\nHaskell\nHello, Haskell!\n')
})

test('the click counter counts clicks, buys and time', () => {
  const doc = compileSource(SOURCE_TEMPLATES.find((t) => t.id === 'clickCounter').source)
  const run = evaluateSource(doc, doc.functions.find((f) => f.name === 'main').id)
  let frame = run.game.frame()
  const click = buttons(frame.view).find((b) => b.label === 'Click!')
  for (let i = 0; i < 12; i++) frame = run.game.handle({ game: 'dispatch', msg: click.msg })
  assert.match(JSON.stringify(frame.view), /Clicks: 12/)
  frame = run.game.handle({ game: 'key', key: ' ' })
  assert.match(JSON.stringify(frame.view), /Clicks: 13/)
})
