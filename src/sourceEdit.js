// Graph edits as edits of the Haskell source. The code is the one source of
// truth: every node of a compiled document keeps the source range it came
// from (hsLower.js' `locations`), so connecting, filling, deleting or
// changing a node is a replacement of text in that range. Empty slots are
// holes `_` (hsCheck.js accepts them in expressions). Every function here is
// pure: (document, source, …) → the new source, or a thrown EditError saying
// why the edit can't be made; the caller compiles the result and keeps it
// only if it compiles.
import { lexHaskell } from './hsLexer.js'

export class EditError extends Error {}

const span = (doc, bodyId, nodeId) => doc.locations[nodeId === 'output' ? `${bodyId}:output` : nodeId]

/** The node's own text in `source`. */
export function nodeText(doc, source, bodyId, nodeId) {
  const at = span(doc, bodyId, nodeId)
  return at ? source.slice(at.start, at.end) : ''
}

/** Whether `text` is one atom of Haskell expression syntax (no parentheses needed anywhere). */
export function isAtomic(text) {
  const t = text.trim()
  if (!t) return false
  let tokens
  try { tokens = lexHaskell(t).filter((k) => k.kind !== 'eof' && k.kind !== 'comment') } catch { return false }
  if (tokens.length === 1) return /^(varid|qvarid|conid|qconid|integer|float|char|string|_)$/.test(tokens[0].kind)
  const open = tokens[0].text, close = { '(': ')', '[': ']' }[open]
  if (!close || tokens.at(-1).text !== close) return false
  let depth = 0
  for (const [i, k] of tokens.entries()) {
    if (k.text === '(' || k.text === '[') depth++
    else if (k.text === ')' || k.text === ']') depth--
    if (depth === 0 && i < tokens.length - 1) return false
  }
  return true
}
const paren = (text) => (isAtomic(text) ? text.trim() : `(${text.trim()})`)

/** Whether `text` is a function application `f a b` (atoms side by side, nothing looser). */
export function isApplication(text) {
  let tokens
  try { tokens = lexHaskell(text.trim()).filter((k) => k.kind !== 'eof') } catch { return false }
  if (!tokens.length) return false
  let depth = 0
  for (const k of tokens) {
    if (k.text === '(' || k.text === '[') depth++
    else if (k.text === ')' || k.text === ']') depth--
    else if (depth === 0 && !/^(varid|qvarid|conid|qconid|integer|float|char|string|_)$/.test(k.kind)) return false
  }
  return true
}

/**
 * Whether the range `at` of `source` is a whole expression where any
 * expression fits without parentheses: a body (after `=`, `->`, `<-`, `in`,
 * `then`, `else`, `do`…), inside parentheses / brackets / a comma list.
 */
function openContext(source, at) {
  const before = source.slice(0, at.start).replace(/\s+$/, ''), after = source.slice(at.end).replace(/^\s+/, '')
  const left = /(^|[^!#$%&*+./<=>?@\\^|~:-])(=|->|<-|\(|\[|,)$/.test(before) || /(^|\W)(in|then|else|do|of|if)$/.test(before)
  const right = after === '' || /^(\)|\]|,|then\b|else\b|of\b|where\b|\n|--|;)/.test(after) || /^\n/.test(source.slice(at.end))
  return left && right
}

const SYMBOL_END = /[!#$%&*+./<=>?@\\^|~:`-]$/
const SYMBOL_START = /^[!#$%&*+./<=>?@\\^|~:`-]/
/** Whether range `at` stands next to an infix operator (an operand). */
function operandContext(source, at) {
  const before = source.slice(0, at.start).replace(/\s+$/, ''), after = source.slice(at.end).replace(/^\s+/, '')
  return SYMBOL_END.test(before) || (SYMBOL_START.test(after) && !/^(--|->|=[^=])/.test(after))
}

/** `source` with the ranges `edits` ([{ start, end, text }], not overlapping) replaced. */
export function applyEdits(source, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start)
  for (let i = 1; i < sorted.length; i++) if (sorted[i].end > sorted[i - 1].start) throw new EditError('겹치는 편집입니다.')
  return sorted.reduce((text, e) => text.slice(0, e.start) + e.text + text.slice(e.end), source)
}

/** The edit that puts expression `text` in place of range `at`. */
function placeAt(source, at, text) {
  // Where an application stood, an application fits too: `f x + 1` → `g y + 1`.
  // An operator's operand takes an application as is too: `3 + _` → `3 + length xs`.
  const bare = openContext(source, at) || (isApplication(text) && (operandContext(source, at) ||
    (!isAtomic(source.slice(at.start, at.end)) && isApplication(source.slice(at.start, at.end)))))
  return { start: at.start, end: at.end, text: bare ? text.trim() : paren(text) }
}

/**
 * Where slot `index` of node `nodeId` (or the Output, `nodeId === 'output'`)
 * is in the source: the range of the expression in it — a hole `_` when it is
 * empty. Null when the slot isn't a piece of the code (a closure the compiler
 * made, an operator section's missing side).
 */
export function slotRange(doc, source, bodyId, nodeId, index) {
  const graph = doc.functionBodies[bodyId]
  const node = graph?.[nodeId]
  if (!node) return null
  const occupant = nodeId === 'output' ? node.source : node.mounted?.[index]
  if (!occupant) return null
  const at = span(doc, bodyId, occupant), own = span(doc, bodyId, nodeId)
  if (!at || !editableNode(doc, source, bodyId, occupant)) return null
  // A slot holding the node's whole range is the compiler's (a do block's bind…).
  if (nodeId !== 'output' && own && at.start === own.start && at.end === own.end) return null
  return { ...at, occupant }
}

/** Whether a node is a piece of the written code (not a closure or match the compiler built around it). */
export function editableNode(doc, source, bodyId, nodeId) {
  const node = doc.functionBodies[bodyId]?.[nodeId]
  const at = span(doc, bodyId, nodeId)
  if (!node || !at || node.type === 'output') return false
  if (node.type !== 'function' || node.hole) return true
  const callee = doc.nodes[node.sourceFunctionId]
  // A function's equations are its definition, not an expression in it.
  if (callee?.sourceMatch) return node.label !== '방정식 선택'
  if (callee?.lambda) return /^\s*\\/.test(source.slice(at.start, at.end))
  return true
}

/** Fill slot `index` of `nodeId` (or the Output) with expression `text`. */
export function fillSlot(doc, source, bodyId, nodeId, index, text) {
  const at = slotRange(doc, source, bodyId, nodeId, index)
  if (!at) throw new EditError('이 자리는 코드에서 직접 고쳐야 합니다.')
  return applyEdits(source, [placeAt(source, at, text)])
}

/** Replace node `nodeId` itself with `text`. */
export function replaceNode(doc, source, bodyId, nodeId, text) {
  if (!editableNode(doc, source, bodyId, nodeId)) throw new EditError('이 블록은 코드에서 직접 고쳐야 합니다.')
  return applyEdits(source, [placeAt(source, span(doc, bodyId, nodeId), text)])
}

/** Delete node `nodeId`: its expression becomes a hole `_`. */
export function deleteNode(doc, source, bodyId, nodeId) {
  const node = doc.functionBodies[bodyId]?.[nodeId]
  if (node?.type === 'parameter') throw new EditError('매개변수는 정의의 왼쪽(패턴)에서 지우세요.')
  if (node?.hole) throw new EditError('이미 빈 자리입니다.')
  return replaceNode(doc, source, bodyId, nodeId, '_')
}

/**
 * Connect node `fromId`'s value to slot `index` of `toId` (or the Output).
 * A variable (parameter or reference) is copied — its name is written in the
 * slot; any other expression moves there, leaving a hole where it was
 * (`copy` keeps it in both places).
 */
export function connect(doc, source, bodyId, fromId, toId, index, { copy = false } = {}) {
  const graph = doc.functionBodies[bodyId]
  const from = graph[fromId]
  if (!from) throw new EditError('연결할 블록이 없습니다.')
  const to = slotRange(doc, source, bodyId, toId, index)
  if (!to) throw new EditError('이 자리는 코드에서 직접 고쳐야 합니다.')
  if (to.occupant === fromId) throw new EditError('이미 연결되어 있습니다.')
  const variable = from.type === 'parameter' || from.type === 'ref'
  const text = variable ? from.label : nodeText(doc, source, bodyId, fromId)
  if (variable || copy) return applyEdits(source, [placeAt(source, to, text)])
  if (!editableNode(doc, source, bodyId, fromId)) throw new EditError('이 블록은 옮길 수 없습니다. 코드에서 직접 고치세요.')
  const at = span(doc, bodyId, fromId)
  if (at.start <= to.start && to.end <= at.end) throw new EditError('블록을 자기 안으로 이을 수 없습니다.')
  // The slot's old expression contains the moved one: the slot simply becomes it.
  if (to.start <= at.start && at.end <= to.end) return applyEdits(source, [placeAt(source, to, text)])
  return applyEdits(source, [placeAt(source, to, text), placeAt(source, at, '_')])
}

/** Put `text` (with holes `_`) on node `nodeId`, the node going into its first hole: wrapping it. */
export function wrapNode(doc, source, bodyId, nodeId, text) {
  const inner = nodeText(doc, source, bodyId, nodeId)
  const tokens = lexHaskell(text).filter((k) => k.kind === '_')
  if (!tokens.length) return replaceNode(doc, source, bodyId, nodeId, text)
  const hole = tokens[0]
  const wrapped = text.slice(0, hole.start) + paren(inner) + text.slice(hole.end)
  return replaceNode(doc, source, bodyId, nodeId, wrapped)
}

/** The Haskell literal for a literal node of kind `kind` ('number' | 'text' | 'char') from what was typed. */
export function literalText(kind, typed) {
  if (kind === 'text') return JSON.stringify(String(typed)).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => `\\${parseInt(h, 16)}\\&`)
  if (kind === 'char') {
    const c = [...String(typed)]
    if (c.length !== 1) throw new EditError('Char는 문자 하나입니다.')
    return c[0] === "'" ? "'\\''" : c[0] === '\\' ? "'\\\\'" : `'${c[0]}'`
  }
  const t = String(typed).trim()
  if (!/^-?(\d+(\.\d+)?([eE][-+]?\d+)?|0[xX][0-9a-fA-F]+|0[oO][0-7]+)$/.test(t)) throw new EditError('수 리터럴이 아닙니다 (예: 42, 3.5, -1).')
  return t.startsWith('-') ? `(${t})` : t
}

/** The kind of literal a node shows, or null. */
export function literalKind(node) {
  if (node?.type === 'number') return 'number'
  if (node?.type === 'text') return 'text'
  if (node?.type === 'literal') return 'char'
  return null
}

/** What a dropped library item writes: a function with a hole per parameter (`map _ _`). */
export function applicationText(name, arity) {
  const head = /^[A-Za-z_]/.test(name) ? name : `(${name})`
  return arity ? `${head}${' _'.repeat(arity)}` : head
}

// ---- Definitions --------------------------------------------------------------

/** The source with a new top-level definition `name` (an IO main's sibling: `name = _`) appended. */
export function addDefinition(source, name, signature = '') {
  if (!/^[a-z_][A-Za-z0-9_']*$/.test(name)) throw new EditError('함수 이름은 소문자로 시작하는 Haskell 이름입니다.')
  const tail = source.endsWith('\n') || !source ? '' : '\n'
  const sig = signature.trim() ? `${name} :: ${signature.trim()}\n` : ''
  return `${source}${tail}\n${sig}${name} = _\n`
}

/** Top-level arrows of a type, as text (`Int -> (a -> b) -> c` → three pieces); its context apart. */
export function splitArrows(type) {
  let context = '', body = type
  const ctx = topLevel(type, '=>')
  if (ctx.length > 1) { context = ctx.slice(0, -1).join('=>') + '=>'; body = ctx.at(-1) }
  return { context, pieces: topLevel(body, '->').map((p) => p.trim()) }
}
function topLevel(text, sep) {
  const out = []
  let depth = 0, last = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && text.startsWith(sep, i)) { out.push(text.slice(last, i)); last = i + sep.length; i += sep.length - 1 }
  }
  out.push(text.slice(last))
  return out
}

/**
 * Add a parameter `name` to function `fnId`: each equation gets a variable
 * pattern after its last one, and the signature (if any) a fresh type
 * variable before its result.
 */
export function addParameter(doc, source, fnId, name) {
  if (!/^[a-z_][A-Za-z0-9_']*$/.test(name)) throw new EditError('매개변수 이름은 소문자로 시작하는 Haskell 이름입니다.')
  const fn = doc.functions.find((f) => f.id === fnId)
  const at = doc.locations[fnId]
  if (!fn || !at) throw new EditError('최상위 함수가 아닙니다.')
  const edits = []
  const tokens = lexHaskell(source).filter((k) => k.kind !== 'comment' && k.start >= at.start && k.end <= at.end)
  // Each equation starts at a line's first token with the function's name.
  const starts = tokens.filter((k, i) => k.text === fn.name && (i === 0 || k.line !== tokens[i - 1].line) && k.col === tokens[0].col)
  for (const head of starts) {
    let depth = 0, last = head
    for (const k of tokens.slice(tokens.indexOf(head) + 1)) {
      if (depth === 0 && (k.text === '=' || k.text === '|')) break
      if (k.text === '(' || k.text === '[') depth++
      if (k.text === ')' || k.text === ']') depth--
      last = k
    }
    edits.push({ start: last.end, end: last.end, text: ` ${name}` })
  }
  if (!edits.length) throw new EditError('정의의 왼쪽을 찾지 못했습니다. 코드에서 직접 고치세요.')
  if (at.signatureSpan) {
    const sig = source.slice(at.signatureSpan.start, at.signatureSpan.end)
    const colons = sig.indexOf('::')
    const type = sig.slice(colons + 2)
    const { context, pieces } = splitArrows(type)
    const used = new Set(type.match(/\b[a-z][A-Za-z0-9_']*/g) || [])
    const fresh = 'abcdefghijklmnopqrstuvwxyz'.split('').find((v) => !used.has(v)) || 't1'
    const result = pieces.pop()
    const next = `${context ? context.trim() + ' ' : ''}${[...pieces, fresh, result].join(' -> ')}`
    edits.push({ start: at.signatureSpan.start + colons + 2, end: at.signatureSpan.end, text: ` ${next}` })
  }
  return applyEdits(source, edits)
}

/** Replace the type in function `fnId`'s signature (adding a signature line if it has none). */
export function setSignature(doc, source, fnId, type) {
  const fn = doc.functions.find((f) => f.id === fnId)
  const at = doc.locations[fnId]
  if (!fn || !at) throw new EditError('최상위 함수가 아닙니다.')
  if (!type.trim()) throw new EditError('타입을 적으세요.')
  if (at.signatureSpan) {
    const sig = source.slice(at.signatureSpan.start, at.signatureSpan.end)
    const colons = sig.indexOf('::')
    return applyEdits(source, [{ start: at.signatureSpan.start + colons + 2, end: at.signatureSpan.end, text: ` ${type.trim()}` }])
  }
  const lineStart = source.lastIndexOf('\n', at.start - 1) + 1
  const indent = source.slice(lineStart, at.start)
  return applyEdits(source, [{ start: at.start, end: at.start, text: `${fn.name} :: ${type.trim()}\n${indent}` }])
}
