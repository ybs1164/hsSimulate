// The code's types and classes as graphs, in the code graph's visual
// language (what the manual editor's type universe showed): a data type is
// the sum of its constructors — each a block whose slots are its fields,
// injected into the type (ιᵢ, top to bottom in declaration order) — and a
// class is its methods with the instances that implement them. Read from
// the compiled document; clicking a block shows its declaration in the code.
import { typeChainHtml } from './sourceTypeChain.js'

const svgNS = 'http://www.w3.org/2000/svg'
const PILL_H = 36, ROW = 92, CHAR_W = 7.8

function typeText(t) {
  if (!t) return '?'
  if (t.kind === 'con') return t.name.replace(/'$/, '')
  if (t.kind === 'var') return t.name
  if (t.kind === 'fun') return `(${typeText(t.from)} -> ${typeText(t.to)})`
  if (t.kind === 'app') {
    if (t.fn.kind === 'con' && t.fn.name === 'List') return `[${typeText(t.arg)}]`
    return `(${typeText(t.fn)} ${typeText(t.arg)})`
  }
  return '?'
}

function pill({ glyph, kind, label, slots = 0, x, y, title }) {
  const group = document.createElement('div')
  group.className = 'code-node code-type-node'
  group.dataset.kind = kind
  group.tabIndex = 0
  group.setAttribute('role', 'button')
  group.title = title || label
  const mark = Object.assign(document.createElement('span'), { className: 'code-node-glyph', textContent: glyph })
  mark.dataset.kind = kind === 'output' ? 'output' : 'call'
  mark.setAttribute('aria-hidden', 'true')
  const name = Object.assign(document.createElement('span'), { className: 'code-node-name', textContent: label })
  const nameWidth = Math.ceil(Math.min(120, Math.max(1, label.length) * CHAR_W))
  name.style.width = `${nameWidth}px`
  group.append(mark, name)
  const slotStart = 38 + nameWidth + 10
  for (let i = 0; i < slots; i++) {
    const slot = Object.assign(document.createElement('span'), { className: 'code-node-slot' })
    slot.style.left = `${slotStart + i * 20 - 2}px`
    group.append(slot)
  }
  const width = Math.max(kind === 'output' ? 100 : 64, slots ? slotStart + slots * 20 - 8 + 14 : 38 + nameWidth + 14)
  group.append(Object.assign(document.createElement('span'), { className: kind === 'output' ? 'code-node-inport' : 'code-node-port' }))
  Object.assign(group.style, { left: `${x}px`, top: `${y}px`, width: `${width}px` })
  return { group, width }
}

function strip(x, y, type) {
  const el = document.createElement('div')
  el.className = 'code-node-strip'
  Object.assign(el.style, { left: `${x + 4}px`, top: `${y + PILL_H + 6}px` })
  el.innerHTML = typeChainHtml(type)
  return el
}

function section(title, glyph) {
  const body = document.createElement('section')
  body.className = 'code-scope code-type-scope'
  const h = document.createElement('h3')
  h.className = 'code-scope-title'
  const mark = Object.assign(document.createElement('span'), { className: 'code-node-glyph', textContent: glyph })
  mark.dataset.kind = 'call'
  h.append(mark, Object.assign(document.createElement('span'), { textContent: title }))
  body.append(h)
  return body
}

/** One section per data type and class of `doc`; `show(kind, name, member)` is called on a click. */
export function renderTypeView(doc, show = () => {}) {
  const out = []
  for (const t of Object.values(doc.types || {})) {
    const shown = t.name.replace(/'$/, '')
    const head = [shown, ...(t.params || [])].join(' ')
    const body = section(`${t.keyword || 'data'} ${head}`, 'T')
    const canvas = document.createElement('div')
    canvas.className = 'code-graph'
    const rows = Math.max(1, t.constructors.length)
    const height = rows * ROW + 40, width = 560
    Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` })
    const svg = document.createElementNS(svgNS, 'svg')
    svg.setAttribute('class', 'code-edges'); svg.setAttribute('width', width); svg.setAttribute('height', height)
    canvas.append(svg)
    const outY = 12 + ((rows - 1) * ROW) / 2
    const result = pill({ glyph: '→', kind: 'output', label: head, x: 400, y: outY, title: `${head} — ${t.constructors.length}개 생성자의 합` })
    result.group.onclick = () => show('type', t.name)
    canvas.append(result.group)
    t.constructors.forEach((c, i) => {
      const y = 12 + i * ROW
      const fields = c.fields.map((f) => typeText(f.type))
      const block = pill({ glyph: 'C', kind: 'call', label: c.name, slots: c.fields.length, x: 30, y, title: `${c.name} :: ${[...fields, head].join(' -> ')}` })
      block.group.onclick = () => show('constructor', t.name, c.name)
      canvas.append(block.group, strip(30, y, [...fields, head].join(' -> ')))
      if (c.record) {
        const names = document.createElement('div')
        names.className = 'code-type-fields'
        names.textContent = `{ ${c.fields.map((f, k) => `${f.name} :: ${fields[k]}`).join(', ')} }`
        Object.assign(names.style, { left: `${30 + block.width + 12}px`, top: `${y + 10}px` })
        canvas.append(names)
      }
      const x1 = 30 + block.width, y1 = y + PILL_H / 2, x2 = 400, y2 = outY + PILL_H / 2, dx = (x2 - x1) / 2
      const path = document.createElementNS(svgNS, 'path')
      path.setAttribute('class', 'code-edge')
      path.setAttribute('d', `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`)
      const label = document.createElementNS(svgNS, 'title'); label.textContent = `ι${i + 1}: ${c.name} → ${head}`
      path.append(label)
      svg.append(path)
    })
    body.append(canvas)
    if (t.deriving?.length) {
      const derived = document.createElement('p')
      derived.className = 'code-type-deriving'
      derived.textContent = `deriving (${t.deriving.flatMap((d) => d.classes).join(', ')})`
      body.append(derived)
    }
    out.push(body)
  }
  for (const c of Object.values(doc.classes || {})) {
    const body = section(`class ${c.name} ${c.param}`, 'K')
    const canvas = document.createElement('div')
    canvas.className = 'code-graph'
    const height = Math.max(1, c.methods.length) * ROW + 30
    Object.assign(canvas.style, { width: '560px', height: `${height}px` })
    c.methods.forEach((m, i) => {
      const y = 12 + i * ROW
      const block = pill({ glyph: 'ƒ', kind: 'call', label: m.name, x: 30, y, title: `${m.name} :: ${m.sig}` })
      block.group.onclick = () => show('method', c.name, m.name)
      canvas.append(block.group, strip(30, y, m.sig))
    })
    body.append(canvas)
    const instances = document.createElement('p')
    instances.className = 'code-type-deriving'
    instances.textContent = c.instances.length ? `instance ${c.instances.map((i) => `${c.name} ${typeText(typeof i.head === 'string' ? { kind: 'con', name: i.head } : i.head)}`).join(' · ')}` : '인스턴스 없음'
    body.append(instances)
    out.push(body)
  }
  if (!out.length) {
    const empty = document.createElement('p')
    empty.className = 'code-type-empty'
    empty.textContent = '이 코드에는 data·newtype·class 선언이 없습니다. 사이드바의 “타입 · 생성자”에서 + 로 추가하세요.'
    out.push(empty)
  }
  return out
}

/** Where `kind` `name` (`member`) is declared in `source`: a range, or null. */
export function declarationRange(source, kind, name, member) {
  const shown = name.replace(/'$/, '')
  const head = kind === 'method' ? new RegExp(`^class\\b[^\\n]*\\b${shown}\\b`, 'm') : new RegExp(`^(data|newtype)\\s+${shown}\\b`, 'm')
  const m = head.exec(source)
  if (!m) return null
  if (!member) return { start: m.index, end: m.index + m[0].length }
  const rest = source.slice(m.index)
  const end = rest.search(/\n(?=\S)/)
  const block = end < 0 ? rest : rest.slice(0, end)
  const at = new RegExp(`\\b${member.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).exec(block)
  return at ? { start: m.index + at.index, end: m.index + at.index + member.length } : { start: m.index, end: m.index + m[0].length }
}
