// A type the code graph shows as text (`Int -> [Int] -> Int`, `Ord a => a`)
// drawn the way the manual graph draws one: a chain of chevrons, one per
// curried argument and the result last, each a type node in its own colour
// (the same classes and colours as main.js' chainHtml / typeNodeHtml).
import { FN_TYPE_COLOR, NEUTRAL_TYPE_COLOR, TYPE_COLORS, userTypeColor, varColor } from './typeColors.js'

// Prelude types that are not user declarations: drawn neutral, as on the canvas.
const PRELUDE_TYPES = new Set(['Char', 'String', 'IO', 'Maybe', 'Either', 'Ordering', '()', 'List'])

function tokenize(text) {
  return text.match(/->|=>|[()[\],]|[^\s()[\],]+/g) || []
}

/** Parse a printed Haskell type into `{ context, type }`; null if it can't be read. */
export function parseTypeText(text) {
  const tokens = tokenize(String(text ?? ''))
  let at = 0
  const peek = () => tokens[at]
  const take = (want) => {
    if (want !== undefined && tokens[at] !== want) throw new Error(`expected ${want}`)
    return tokens[at++]
  }
  function type() {
    const left = btype()
    if (peek() === '->') { take(); return { kind: 'fun', from: left, to: type() } }
    return left
  }
  function btype() {
    const parts = []
    while (at < tokens.length && !['->', '=>', ')', ']', ','].includes(peek())) parts.push(atype())
    if (!parts.length) throw new Error('empty type')
    return parts.slice(1).reduce((fn, arg) => ({ kind: 'app', fn, arg }), parts[0])
  }
  function atype() {
    const token = take()
    if (token === '[') {
      const item = type(); take(']')
      return item.kind === 'con' && item.name === 'Char' ? { kind: 'con', name: 'String' } : { kind: 'list', item }
    }
    if (token === '(') {
      if (peek() === ')') { take(); return { kind: 'con', name: '()' } }
      const items = [type()]
      while (peek() === ',') { take(); items.push(type()) }
      take(')')
      return items.length === 1 ? items[0] : { kind: 'tuple', items }
    }
    return /^[a-z_]/.test(token) ? { kind: 'var', name: token } : { kind: 'con', name: token }
  }
  try {
    const arrow = tokens.indexOf('=>')
    let context = ''
    if (arrow >= 0) { context = tokens.slice(0, arrow).join(' ').replace(/\( /g, '(').replace(/ \)/g, ')').replace(/ ,/g, ','); at = arrow + 1 }
    const parsed = type()
    if (at !== tokens.length) return null
    return { context, type: parsed }
  } catch { return null }
}

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function head(t) { return t.kind === 'app' ? head(t.fn) : t }
export function typeColor(t) {
  if (!t) return NEUTRAL_TYPE_COLOR
  if (t.kind === 'fun') return FN_TYPE_COLOR
  if (t.kind === 'var') return varColor(t.name)
  if (t.kind === 'con') return TYPE_COLORS[t.name] || (PRELUDE_TYPES.has(t.name) ? NEUTRAL_TYPE_COLOR : userTypeColor(t.name))
  if (t.kind === 'app') return typeColor(head(t))
  return NEUTRAL_TYPE_COLOR
}

function chainOf(t) {
  const segments = []
  while (t.kind === 'fun') { segments.push(t.from); t = t.to }
  segments.push(t)
  return segments
}

function nodeHtml(t) {
  const color = `--tc:${typeColor(t)}`
  if (t.kind === 'var') return `<span class="tn tn-var" style="${color}">${escape(t.name)}</span>`
  if (t.kind === 'con') return `<span class="tn tn-con" style="${color}">${escape(t.name)}</span>`
  if (t.kind === 'list') return `<span class="tn tn-app tn-list"><i>[</i>${nodeHtml(t.item)}<i>]</i></span>`
  if (t.kind === 'tuple') return `<span class="tn tn-app tn-tuple"><i>(</i>${t.items.map(nodeHtml).join('<i>,</i>')}<i>)</i></span>`
  if (t.kind === 'fun') {
    const segments = chainOf(t)
    return `<span class="tn tn-fun">${segments.map((s, i) => `<span class="tc-seg${i === segments.length - 1 ? ' tc-result' : ''}">${nodeHtml(s)}</span>`).join('')}</span>`
  }
  const args = []
  let h = t
  while (h.kind === 'app') { args.unshift(h.arg); h = h.fn }
  return `<span class="tn tn-app" style="${color}"><b>${escape(h.name ?? '')}</b>${args.map(nodeHtml).join('')}</span>`
}

/** The chevron chain for a printed type, as HTML; plain text if it can't be read. */
export function typeChainHtml(text) {
  const parsed = parseTypeText(text)
  if (!parsed) return `<span class="type-chain"><span class="tc-seg tc-result">${escape(text ?? '?')}</span></span>`
  const segments = chainOf(parsed.type)
  const context = parsed.context ? `<span class="tc-ctx"><span class="cc">${escape(parsed.context)}</span> ⇒</span>` : ''
  return `<span class="type-chain" title="${escape(text)}">${context}${segments.map((s, i) =>
    `<span class="tc-seg${i === segments.length - 1 ? ' tc-result' : ''}" style="--sc:${typeColor(s)}">${nodeHtml(s)}</span>`).join('')}</span>`
}
