import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileSource, compileSourceFiles, evaluateSource } from '../src/sourceGraph.js'
import { createSourceHistory, describeTraceValue } from '../src/sourceHistory.js'
import { recordedBranch, scopeName, scopeTone, sourceArgumentOrigin, sourceBinding, sourceBindingRanges } from '../src/sourceScope.js'

const fixture = name => readFileSync(new URL(`fixtures/source-scope/${name}.hs`, import.meta.url), 'utf8')
const bodyNode = (doc, bodyId, type, label) => Object.values(doc.functionBodies[bodyId]).find(node => node.type === type && node.label === label)

function replay(doc) {
  const result = evaluateSource(doc, doc.functions.find(fn => fn.name === 'result').id)
  assert.equal(result.error, undefined)
  const history = createSourceHistory(() => {})
  const steps = structuredClone(result.debug.steps)
  history.load(steps)
  history.seek(history.length)
  const show = ref => describeTraceValue(ref, history.values)
  const calls = name => [...history.calls.values()].filter(call => scopeName(doc, call.functionId) === name)
  const binding = (call, name, type = 'parameter') =>
    sourceBinding(doc, call.functionId, bodyNode(doc, call.functionId, type, name).id, history.calls.get(call.callId))
  return { result, history, steps, show, calls, binding }
}

test('same-spelled parameters have disjoint lexical ranges and a recorded argument transfer', () => {
  const doc = compileSource(fixture('same-name'))
  const { result, history, steps, calls, binding, show } = replay(doc)
  const [f] = calls('f'), [g] = calls('g')
  assert.equal(result.value, 9)
  assert.equal(doc.functionBodies[f.functionId].output.typeLabel, 'Int')
  const declaration = binding(f, 'i'), reference = binding(f, 'i', 'ref'), other = binding(g, 'i')
  assert.equal(declaration.declaration.id, reference.declaration.id)
  assert.notEqual(declaration.declaration.id, other.declaration.id)
  assert.deepEqual([show(declaration.value), show(other.value)], ['3', '3'])
  const ranges = sourceBindingRanges(doc, declaration)
  assert.deepEqual(ranges.map(({ kind }) => kind), ['parameter', 'reference', 'reference'])
  assert.ok(ranges.every(({ start, end }) => doc.source.slice(start, end) === 'i' && start < doc.source.indexOf('g ::')))
  assert.deepEqual([...history.childCalls(f.callId)].map(call => call.callId), [g.callId])
  const origin = sourceArgumentOrigin(doc, history, other.origin)
  assert.equal(origin.callId, f.callId)
  assert.equal(origin.node.target, declaration.declaration.nodeId)
  const enter = steps.findIndex(event => event.kind === 'enter' && event.callId === g.callId)
  history.seek(enter)
  assert.deepEqual([...history.childCalls(f.callId)], [])
  history.seek(enter + 1)
  assert.equal(show(binding(g, 'i').value), '미평가')
  history.seek(history.length)
  assert.equal(show(binding(g, 'i').value), '3')
})

test('equal arguments in sibling calls share the declaration only', () => {
  const code = 'f :: Int -> Int\nf i = i + i\nresult :: Int\nresult = f 3 + f 3'
  const doc = compileSource(code)
  const { result, calls, show, binding } = replay(doc)
  assert.equal(result.value, 12)
  const first = binding(calls('f')[0], 'i'), second = binding(calls('f')[1], 'i')
  assert.equal(first.declaration.id, second.declaration.id)
  assert.notEqual(first.callId, second.callId)
  assert.equal(show(first.value), show(second.value))
  assert.notEqual(first.origin.nodeId, second.origin.nodeId)
})

test('the pipeline retains deferred origins, selected branches and separate recursive frames', () => {
  const doc = compileSource(fixture('pipeline'))
  const { result, history, steps, calls, binding, show } = replay(doc)
  assert.equal(result.value, 49)
  const [score] = calls('score')
  const nodeEvent = name => history.nodes.get(`${score.callId}:${bodyNode(doc, score.functionId, 'function', name).id}`)
  assert.equal(show(nodeEvent('filter').value), '[2, 4, 6]')
  assert.equal(show(nodeEvent('map').value), '[6, 16, 27]')
  const adjust = calls('adjust').sort((a, b) => Number(show(a.args[1])) - Number(show(b.args[1])))
  assert.deepEqual(adjust.map(call => [show(call.args[0]), show(call.args[1]), show(call.value)]),
    [['3', '2', '6'], ['3', '4', '16'], ['3', '6', '27']])
  assert.equal(new Set(adjust.map(call => call.callId)).size, 3)
  for (const call of adjust) {
    const origin = sourceArgumentOrigin(doc, history, binding(call, 'i').origin)
    assert.equal(origin.callId, score.callId)
    assert.equal(origin.node.target, binding(score, 'i').declaration.nodeId)
    assert.equal(doc.functionBodies[call.site.functionId][call.site.nodeId].label, 'map')
  }
  const six = adjust[2]
  const children = [...history.childCalls(six.callId)]
  assert.deepEqual(children.map(call => scopeName(doc, call.functionId)), ['triangular', 'bonus'])
  const outer = children[0], inner = [...history.childCalls(outer.callId)][0]
  const outerBinding = binding(outer, 'i'), innerBinding = binding(inner, 'i')
  assert.deepEqual([show(outerBinding.value), show(innerBinding.value)], ['6', '5'])
  assert.equal(outerBinding.declaration.id, innerBinding.declaration.id)
  assert.notEqual(outerBinding.callId, innerBinding.callId)
  assert.equal(innerBinding.origin.callId, outerBinding.callId)
  const conditional = bodyNode(doc, six.functionId, 'function', 'if')
  assert.deepEqual(adjust.map(call => recordedBranch(history, call.callId, conditional)), [2, 1, 1])
  assert.ok(!history.nodes.has(`${six.callId}:${conditional.mounted[2]}`))
  const enter = steps.findIndex(event => event.kind === 'enter' && event.callId === six.callId)
  history.seek(enter + 1)
  assert.equal(recordedBranch(history, six.callId, conditional), null)
  assert.equal(show(history.calls.get(six.callId).value), '미평가')
  assert.deepEqual([...history.childCalls(six.callId)], [])
})

test('qualified module functions and independent equation binders have exact ownership', () => {
  const a = { id: 'A.hs', name: 'A.hs', source: 'module A where\nsame :: [Int] -> Int\nsame [i] = i\nsame (i:is) = i + same is' }
  const b = { id: 'B.hs', name: 'B.hs', source: 'module B where\nsame :: [Int] -> Int\nsame [i] = i * 2' }
  const entry = { id: 'Main.hs', name: 'Main.hs', source: 'module Main where\nimport qualified A\nimport qualified B\nresult :: Int\nresult = A.same [2,2] + B.same [2]' }
  const doc = compileSourceFiles([entry, a, b], 8)
  const reordered = compileSourceFiles([b, a, entry], 9)
  const first = doc.functions.find(fn => fn.moduleName === 'A')
  const second = doc.functions.find(fn => fn.moduleName === 'B')
  assert.deepEqual([scopeName(doc, first.id), scopeName(doc, second.id)], ['A.same', 'B.same'])
  assert.equal(scopeTone(doc, first.id), scopeTone(reordered, reordered.functions.find(fn => fn.moduleName === 'A').id))
  const { history, result, calls, binding } = replay(doc)
  assert.equal(result.value, 8)
  const groups = [...first.equations, ...second.equations].map(eq => {
    const [call] = calls(scopeName(doc, eq.id))
    assert.equal(call.functionId, eq.id)
    return binding(history.calls.get(call.callId), 'i')
  })
  assert.equal(new Set(groups.map(item => item.declaration.id)).size, 3)
  assert.deepEqual(groups.map(item => sourceBindingRanges(doc, item)[0].fileId), ['A.hs', 'A.hs', 'B.hs'])
  assert.equal(scopeTone(doc, first.id), scopeTone(doc, first.equations[0].id))
})

test('a lifted lambda distinguishes shadowed parameters and ties captures to their lexical owner', () => {
  const doc = compileSource('f :: Int -> Int\nf i = let outer = i in (\\i -> i + outer) 4 + outer + i\nresult :: Int\nresult = f 3')
  const { result, history, calls, binding, show } = replay(doc)
  assert.equal(result.value, 13)
  const [outer] = calls('f'), [lambda] = calls('f · λ')
  const first = binding(outer, 'i'), shadow = binding(lambda, 'i'), capture = binding(lambda, 'outer')
  assert.notEqual(first.declaration.id, shadow.declaration.id)
  assert.deepEqual([show(first.value), show(shadow.value), show(capture.value)], ['3', '4', '3'])
  assert.equal(capture.capture, true)
  assert.equal(capture.declaration.bodyId, outer.functionId)
  assert.equal(sourceArgumentOrigin(doc, history, capture.origin).callId, outer.callId)
  assert.deepEqual(sourceBindingRanges(doc, capture).map(range => doc.source.slice(range.start, range.end)), ['outer', 'outer', 'outer'])
})

test('large Integer arguments keep their exact recorded value', () => {
  const number = '123456789012345678901234567890'
  const doc = compileSource(`f :: Integer -> Integer\nf i = i\nresult :: Integer\nresult = f ${number}`)
  const { calls, binding, show } = replay(doc)
  assert.equal(show(binding(calls('f')[0], 'i').value), number)
})
