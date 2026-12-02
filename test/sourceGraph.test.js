import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileSource, evaluateSource } from '../src/sourceGraph.js'
import { SourceError, parseSource } from '../src/sourceParser.js'
import { SourceDocument, SOURCE_EXAMPLE } from '../src/sourceDocument.js'
import { createExecutionPlayback } from '../src/executionTrace.js'
import { classNames, setDynamicClasses } from '../src/prelude.js'

const compileRun = (source, name = 'result') => {
  const document = compileSource(source)
  const result = evaluateSource(document, document.functions.find(f => f.name === name).id)
  if (result.error) throw result.error
  return { ...result, document }
}
const valueCode = expr => `result :: Int\nresult = ${expr}`
for (const [label, source, expected] of [
  ['add/result', SOURCE_EXAMPLE, 8],
  ['renamed functions and values', 'sumTwo :: Int -> Int -> Int\nsumTwo left right = left + right\nresult :: Int\nresult = sumTwo 12 9', 21],
  ['precedence', valueCode('2 + 3 * 4'), 14],
  ['parentheses', valueCode('(2 + 3) * 4'), 20],
  ['left-associative subtraction', valueCode('20 - 5 - 3'), 12],
  ['negative values', valueCode('(-7) * 3 + 2'), -19],
  ['prefix minus precedence', valueCode('-3 * 2 + 1'), -5],
  ['nested applications', 'f :: Int -> Int\nf x = x * 2\nresult :: Int\nresult = f (f (3 + 1))', 16],
  ['forward references', 'result :: Int\nresult = twice (inc 2)\ntwice :: Int -> Int\ntwice x = x * 2\ninc :: Int -> Int\ninc x = x + 1', 6],
  ['top-level values and comments', '-- text 😀\r\nresult :: Int\r\nresult = base * base -- square\r\n\r\nbase :: Int\r\nbase = 4\r\n', 16],
  ['local shadowing', 'f :: Int -> Int\nf f = f + 1\nresult :: Int\nresult = f 4', 5],
  ['zero', valueCode('0'), 0],
  ['safe upper bound', valueCode('9007199254740991'), Number.MAX_SAFE_INTEGER],
  ['safe lower bound', valueCode('(-9007199254740991)'), -Number.MAX_SAFE_INTEGER],
  ['where', valueCode('x where x = 1'), 1],
  ['polymorphism', 'f :: a -> a\nf x = x\nresult :: Int\nresult = f 3', 3],
  ['missing signature (inferred)', 'a = 1\nresult :: Int\nresult = a + a', 2],
  ['beyond 2^53 is exact', valueCode('(9007199254740991 + 1) - 1'), 9007199254740991],
  ['long sums', valueCode(Array(200).fill('1').join(' + ')), 200],
]) test(`source compiler: ${label}`, () => assert.equal(compileRun(source).value, expected))

for (const [label, source, pattern] of [
  ['unknown name', valueCode('missing 1'), /정의되지 않은 이름/],
  ['duplicate definition', 'a :: Int\na = 1\na = 2', /중복/],
  ['duplicate signature', 'a :: Int\na :: Int\na = 1', /중복/],
  ['duplicate parameter', 'f :: Int -> Int -> Int\nf x x = x', /변수 x.*중복/],
  ['missing definition', 'a :: Int\nresult :: Int\nresult = 1', /정의가 없습니다/],
  ['a number where a function is declared', 'f :: Int -> Int\nf = 1', /인스턴스가 없습니다/],
  ['function instead of Int', 'f :: Int -> Int\nf x = x\nresult :: Int\nresult = f + 1', /시그니처|인스턴스가 없습니다/],
  ['function argument mismatch', 'f :: Int -> Int\nf x = x\nresult :: Int\nresult = f f', /인자 타입.*Int/],
  ['call Int', valueCode('3 5'), /인스턴스가 없습니다/],
  ['unclosed parenthesis', valueCode('(3 + 4'), /\)가 필요/],
  ['dangling operator', valueCode('3 +'), /식이 필요/],
  ['unknown module', 'import Data.Nowhere\nresult :: Int\nresult = 1', /Data\.Nowhere/],
  ['invalid if condition', valueCode('if 1 then 2 else 3'), /Bool/],
  ['rigid signature variable', 'f :: a -> a\nf x = x + 1', /Num a|보장할 수 없습니다/],
  ['higher-order result mismatch', 'f :: (Int -> Int) -> Int\nf x = x', /시그니처/],
  ['decimal', valueCode('3.5'), /Fractional Int/],
  ['division', valueCode('8 / 2'), /Fractional Int/],
  ['symbol following dashes is not a comment', valueCode('1 --+ 2'), /정의되지 않은 이름 --\+/],
  ['guards need Bool', 'f :: Int -> Int\nf x | x = 1', /Bool/],
  ['negative argument needs grouping', valueCode('3 * -2'), /괄호로/],
]) test(`source compiler rejects ${label} with a source location`, () => {
  assert.throws(() => compileSource(source), error => error instanceof SourceError && pattern.test(error.message) && error.line >= 1 && error.column >= 1 && error.span.start >= 0)
})

test('graph mapping distinguishes definitions, call sites and parameter uses, with exact UTF-16 spans', () => {
  const source = '-- 😀\n' + SOURCE_EXAMPLE, doc = compileSource(source, 7)
  const add = doc.functions.find(f => f.name === 'add'), result = doc.functions.find(f => f.name === 'result')
  assert.equal(source.slice(doc.locations[add.id].start, doc.locations[add.id].end), 'add x y = x + y')
  const call = Object.values(doc.functionBodies[result.id]).find(n => n.sourceFunctionId === add.id)
  const location = doc.locations[call.id]
  assert.equal(location.kind, 'call'); assert.equal(location.version, 7)
  assert.equal(source.slice(location.start, location.end), 'add 3 5')
  assert.equal(source.slice(location.calleeSpan.start, location.calleeSpan.end), 'add')
  assert.equal(location.targetDefinition, add.id)
  for (const n of Object.values(doc.functionBodies[add.id]).filter(n => n.type === 'ref')) {
    const range = doc.locations[n.id]
    assert.equal(source.slice(range.start, range.end), n.label)
    assert.equal(doc.functionBodies[add.id][n.target].type, 'parameter')
  }
})
test('generated add and main are namespaced ordinary definitions, with no manual builtin overwrite', () => {
  const doc = compileSource(SOURCE_EXAMPLE + '\nmain :: IO ()\nmain = print result')
  assert.equal(Object.values(doc.nodes).some(n => n.programEntry), false)
  assert.equal(doc.nodes.add, undefined); assert.equal(doc.nodes.main, undefined)
  assert.equal(evaluateSource(doc, doc.functions.find(f => f.name === 'main').id).output, '8\n')
})
test('only actual demand is traced; replay never recalculates and ignores inner call frames', () => {
  const { document, events, allEvents } = compileRun(SOURCE_EXAMPLE + '\nunused :: Int\nunused = 9007199254740991 * 2')
  const fn = document.functions.find(f => f.name === 'result'), body = document.functionBodies[fn.id]
  assert.ok(events.every(e => body[e.nodeId]))
  assert.ok(allEvents.some(e => e.graph === document.functionBodies[document.functions[0].id]))
  assert.ok(!allEvents.some(e => e.nodeId.includes('unused')))
  assert.equal(allEvents.filter(e => e.nodeId === fn.id && e.phase === 'start').length, 1)
  const count = allEvents.length, queue = []
  const player = createExecutionPlayback({ onChange() {}, setTimer(fn) { queue.push(fn); return queue.length }, clearTimer() {} })
  player.play(events, { rootId: fn.id }); while (queue.length) queue.shift()()
  assert.equal(allEvents.length, count)
  assert.equal(player.states.get(body.output.source).state, 'done')
  player.play(events, { rootId: fn.id }); player.cancel(); while (queue.length) queue.shift()()
  assert.equal(player.states.size, 0)
})
test('Int is 64-bit and wraps as GHC does; Integer is unbounded', () => {
  for (const [code, expected] of [
    ['result :: Int\nresult = 9223372036854775807 + 1', -(2n ** 63n)],
    ['result :: Integer\nresult = 2 ^ 100', 2n ** 100n],
    ['result :: Int\nresult = (-9223372036854775807 - 1) * (-1)', -(2n ** 63n)],
    ['result :: Integer\nresult = product [1..25] `div` product [1..23]', 600],
  ]) assert.equal(compileRun(code).value, expected)
})
test('the range policy and animation do not force an unused Int argument', () => {
  const source = 'first :: Int -> Int -> Int\nfirst x y = x\nresult :: Int\nresult = first 8 (9007199254740991 + 1)'
  const { value, document, events } = compileRun(source)
  assert.equal(value, 8)
  const owner = document.functions.find(f => f.name === 'result').id
  const unused = Object.values(document.functionBodies[owner]).find(n => n.sourceFunctionId === 'code:op:plus')
  assert.ok(unused)
  assert.ok(!events.some(e => e.nodeId === unused.id))
})
test('conversion is atomic: failure preserves last document and storage; edits invalidate results and ranges', () => {
  const writes = [], model = new SourceDocument({ save: data => writes.push(data) })
  assert.equal(model.convert(), true)
  const before = JSON.stringify(model.document), first = model.document
  assert.equal(model.evaluate().value, 8)
  model.selectNode(first.functionBodies[model.selected].output.source)
  assert.ok(model.highlight)
  model.edit('result :: Int\nresult = unknown')
  assert.equal(model.stale, true); assert.equal(model.result, null); assert.equal(model.highlight, null)
  // The code is the project: the draft is saved as typed, the last good document stays.
  assert.equal(model.convert(), false); assert.equal(writes.length, 2); assert.equal(writes[1].source, 'result :: Int\nresult = unknown')
  assert.equal(JSON.stringify(model.document), before); assert.equal(model.evaluate(), null)
  model.edit(valueCode('6 * 7')); assert.equal(model.convert(), true)
  assert.equal(model.document.version, 2); assert.equal(model.result, null); assert.equal(model.highlight, null)
  assert.equal(model.evaluate().value, 42)
  assert.equal(JSON.stringify(first), before)
})
test('analysis restoration has no runtime highlights or evaluation and preserves the document version', () => {
  const model = new SourceDocument({ save() { throw new Error('storage unavailable') } })
  assert.equal(model.convert(), true)
  const restored = new SourceDocument()
  restored.edit(model.document.source); assert.equal(restored.convert(model.document.version, false), true)
  assert.equal(restored.result, null); assert.equal(restored.highlight, null); assert.equal(restored.stale, false)
})
test('analysis does not leak or depend on manual dynamic class declarations', () => {
  setDynamicClasses([{ name: 'ManualOnly', supers: [] }])
  const before = classNames()
  try { assert.equal(compileRun(SOURCE_EXAMPLE).value, 8); assert.deepEqual(classNames(), before) } finally { setDynamicClasses([]) }
})
test('bounded nesting is diagnosed instead of overflowing the parser/checker stack', () => {
  assert.equal(compileRun(valueCode('('.repeat(110) + '1' + ')'.repeat(110))).value, 1)
  assert.throws(() => parseSource(valueCode('('.repeat(900) + '1' + ')'.repeat(900))), SourceError)
})
