import test from 'node:test'
import assert from 'node:assert/strict'
import { compileSource, evaluateSource } from '../src/sourceGraph.js'
import { addDefinition, addParameter, applicationText, connect, deleteNode, EditError, fillSlot, isAtomic, literalText, replaceNode, setSignature, slotRange, wrapNode } from '../src/sourceEdit.js'

const find = (doc, bodyName, label) => {
  const [bodyId, graph] = Object.entries(doc.functionBodies).find(([id]) => id.endsWith(`.${bodyName}`))
  const node = Object.values(graph).find((n) => n.label === label)
  return { bodyId, graph, node }
}
const run = (source, name = 'result') => {
  const doc = compileSource(source)
  const r = evaluateSource(doc, doc.functions.find((f) => f.name === name).id)
  if (r.error) throw r.error
  return r.output ?? r.value
}

test('holes compile, default like GHCi, and fail only when evaluated', () => {
  const doc = compileSource('main :: IO ()\nmain = print _\n')
  const { node } = find(doc, 'main', '_')
  assert.equal(node.hole, true)
  const r = evaluateSource(doc, doc.functions[0].id)
  assert.match(r.error.message, /구멍 _/)
})

test('atoms need no parentheses', () => {
  for (const t of ['x', '42', '"a b"', "'c'", '(f x)', '[1, 2]', '_', 'Just', '(+)']) assert.equal(isAtomic(t), true, t)
  for (const t of ['f x', 'a + b', '(a) + (b)', '-1', '\\x -> x', '+']) assert.equal(isAtomic(t), false, t)
})

test('filling a hole writes the expression, parenthesized only where needed', () => {
  const source = 'result :: Int\nresult = negate _\n'
  const doc = compileSource(source)
  const { bodyId, node } = find(doc, 'result', 'negate')
  const next = fillSlot(doc, source, bodyId, node.id, 0, 'length [1, 2, 3]')
  assert.equal(next, 'result :: Int\nresult = negate (length [1, 2, 3])\n')
  assert.equal(run(next), -3)
  const body = fillSlot(doc, source, bodyId, 'output', 0, '7 + 1')
  assert.equal(body, 'result :: Int\nresult = 7 + 1\n')
})

test('connecting moves an expression and leaves a hole; variables are copied', () => {
  const source = 'f :: Int -> Int -> Int\nf x y = x * 2 + _\n'
  const doc = compileSource(source)
  const graph = Object.values(doc.functionBodies).find((g) => Object.values(g).some((n) => n.label === '+'))
  const bodyId = Object.keys(doc.functionBodies).find((id) => doc.functionBodies[id] === graph)
  const plus = Object.values(graph).find((n) => n.label === '+')
  const y = Object.values(graph).find((n) => n.type === 'parameter' && n.label === 'y')
  assert.equal(connect(doc, source, bodyId, y.id, plus.id, 1), 'f :: Int -> Int -> Int\nf x y = x * 2 + y\n')
  const times = Object.values(graph).find((n) => n.label === '*')
  assert.equal(connect(doc, source, bodyId, times.id, plus.id, 1), 'f :: Int -> Int -> Int\nf x y = _ + (x * 2)\n')
  assert.throws(() => connect(doc, source, bodyId, plus.id, times.id, 0), EditError)
})

test('deleting a node makes it a hole; a node can be wrapped by a function', () => {
  const source = 'result :: Int\nresult = length [1, 2] + 3\n'
  const doc = compileSource(source)
  const { bodyId, node } = find(doc, 'result', 'length')
  assert.equal(deleteNode(doc, source, bodyId, node.id), 'result :: Int\nresult = _ + 3\n')
  assert.equal(wrapNode(doc, source, bodyId, node.id, 'negate _'), 'result :: Int\nresult = negate (length [1, 2]) + 3\n')
  assert.equal(run(wrapNode(doc, source, bodyId, node.id, 'negate _')), 1)
  const three = Object.values(find(doc, 'result', '3').graph).find((n) => n.label === '3')
  assert.equal(replaceNode(doc, source, bodyId, three.id, literalText('number', '-4')), 'result :: Int\nresult = length [1, 2] + (-4)\n')
})

test('literals are written in Haskell syntax', () => {
  assert.equal(literalText('text', 'say "hi"\n'), '"say \\"hi\\"\\n"')
  assert.equal(literalText('char', "'"), "'\\''")
  assert.equal(literalText('number', '3.5'), '3.5')
  assert.throws(() => literalText('number', 'x'), EditError)
  assert.equal(applicationText('map', 2), 'map _ _')
  assert.equal(applicationText('+', 2), '(+) _ _')
  assert.equal(applicationText('True', 0), 'True')
})

test('compiler-made slots are not editable', () => {
  const source = 'main :: IO ()\nmain = do\n  line <- getLine\n  putStrLn line\n'
  const doc = compileSource(source)
  const { bodyId, node } = find(doc, 'main', 'bind')
  assert.ok(slotRange(doc, source, bodyId, node.id, 0))
  assert.equal(slotRange(doc, source, bodyId, node.id, 1), null)
})

test('definitions: add a function, a parameter, a signature', () => {
  const added = addDefinition('main :: IO ()\nmain = print 1\n', 'double', 'Int -> Int')
  assert.equal(added, 'main :: IO ()\nmain = print 1\n\ndouble :: Int -> Int\ndouble = _\n')
  const source = 'f :: Int -> Int\nf 0 = 1\nf n = n * f (n - 1)\n'
  const doc = compileSource(source)
  const fn = doc.functions.find((f) => f.name === 'f')
  const next = addParameter(doc, source, fn.id, 'k')
  assert.equal(next, 'f :: Int -> a -> Int\nf 0 k = 1\nf n k = n * f (n - 1)\n')
  const plain = 'g x = x + 1\n'
  const gdoc = compileSource(plain)
  const g = gdoc.functions.find((f) => f.name === 'g')
  assert.equal(addParameter(gdoc, plain, g.id, 'y'), 'g x y = x + 1\n')
  assert.equal(setSignature(gdoc, plain, g.id, 'Int -> Int'), 'g :: Int -> Int\ng x = x + 1\n')
  assert.equal(setSignature(doc, source, fn.id, 'Integer -> Integer'), 'f :: Integer -> Integer\nf 0 = 1\nf n = n * f (n - 1)\n')
})
