import { recordedBranch, scopeName, sourceBinding, sourceBindingIncludes } from './sourceScope.js'
import { parseTypeText, typeChainHtml } from './sourceTypeChain.js'

// The read-only code graph speaks the manual graph's visual language: a call
// is a pill with its name and one slot per argument, a value leaves from the
// port on its right end, a parameter / literal / Output is the same pill with
// the sidebar's glyph, a reference is a small `↪ x` chip, and the type sits
// under each node as the chevron chain. State is a border and a value chip
// (평가 중 · = 값 · 오류), never a fill colour.
const svgNS = 'http://www.w3.org/2000/svg'
function svgElement(name, attrs) {
  const element = document.createElementNS(svgNS, name)
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value)
  return element
}

const OFFSET_Y = 12       // room above the first row for wires that enter a slot from above
const PILL_H = 36
const NAME_X = 38         // border + padding + glyph + gap
const CHAR_W = 7.8        // DM Mono 13px
const SLOT_STRIDE = 20    // a 12px slot and an 8px gap
const SLOT_LEAD = 10      // name → first slot
const PAD_R = 14
const MAX_W = 176         // columns are 200px apart
const REF_H = 28, REF_CHAR_W = 7.2
const VALUE_MAX = 28

const GLYPHS = { call: 'ƒ', function: 'λ', parameter: 'x', number: '#', text: 'Aa', output: '→' }
const KIND_NAMES = { call: '호출', function: '함수 값', parameter: '매개변수', ref: '참조', number: '리터럴', text: '리터럴', output: 'Output' }

function nodeKind(node, typeText) {
  if (node.type === 'function') return parseTypeText(typeText)?.type.kind === 'fun' ? 'function' : 'call'
  if (node.type === 'literal') return 'text'
  return node.type
}

function geometry(node, kind) {
  if (kind === 'ref') {
    const width = Math.min(120, Math.round(28 + (2 + node.label.length) * REF_CHAR_W))
    return { kind, width, slots: [] }
  }
  const slots = kind === 'call' || kind === 'function' ? node.mounted || [] : []
  const room = slots.length ? Math.max(4 * CHAR_W, MAX_W - NAME_X - PAD_R - SLOT_LEAD - slots.length * SLOT_STRIDE + 8) : MAX_W - NAME_X - PAD_R
  const nameWidth = Math.ceil(Math.min(room, Math.max(1, node.label.length) * CHAR_W))
  const slotStart = NAME_X + nameWidth + SLOT_LEAD
  const width = slots.length ? slotStart + slots.length * SLOT_STRIDE - 8 + PAD_R : NAME_X + nameWidth + PAD_R
  return { kind, width: Math.max(width, kind === 'output' ? 100 : 64), nameWidth, slots, slotX: index => slotStart + index * SLOT_STRIDE + 6 }
}

// Into a port on a node's left end: one S-curve. Into a slot inside a pill:
// the manual graph's route (main.js' drawConnections) — down to a lane under
// the node, along it, and up into the slot — so no wire runs over a name.
function edgePath(x1, y1, x2, y2, slotIndex) {
  if (slotIndex === null) {
    const dx = Math.max(24, (x2 - x1) / 2)
    return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`
  }
  const below = y2 + 50 + 5 * slotIndex, g = 30
  if (x1 + 2 * g <= x2 - g) {
    return `M${x1},${y1} C${x1 + g},${y1} ${x1 + g},${below} ${x1 + 2 * g},${below} L${x2 - g},${below} Q${x2},${below} ${x2},${y2}`
  }
  return `M${x1},${y1} C${x1 + 60},${y1} ${x2},${Math.max(below, y1)} ${x2},${y2}`
}

/**
 * `editing` (optional) makes the graph a way to edit the code:
 * `{ canFill(nodeId, index), connect(fromId, toId, index, copy), fill(toId, index, item), wrap(nodeId, item) }`
 * — `toId` is a node id or 'output'; `item` is what was dragged from the sidebar.
 */
/** `layout` (optional): `{ get(node) → { x, y } | null, set(node, x, y) }` — where the user put blocks. */
export function renderSourceBody(doc, bodyId, selectNode, selectPattern, openNode = () => {}, editing = null, layout = null) {
  const graph = doc.functionBodies[bodyId]
  const owner = scopeName(doc, bodyId)
  const equation = doc.nodes[bodyId].equationIndex
  const body = document.createElement('section')
  body.className = 'code-scope'
  body.dataset.codeBody = bodyId
  const title = document.createElement('h3')
  title.className = 'code-scope-title'
  const glyph = document.createElement('span')
  glyph.className = 'code-node-glyph'
  glyph.dataset.kind = 'call'
  glyph.textContent = 'ƒ'
  glyph.setAttribute('aria-hidden', 'true')
  const name = document.createElement('span')
  name.textContent = owner
  title.append(glyph, name)
  body.append(title)
  if (equation !== undefined) {
    const fn = doc.functions.find(fn => fn.id === doc.nodes[bodyId].sourceOwner)
    const patterns = document.createElement('div')
    patterns.className = 'code-patterns'
    for (const pattern of fn.equations[equation].patterns) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'tool-button code-pattern'
      button.textContent = pattern.text
      button.onclick = () => selectPattern(pattern, bodyId)
      patterns.append(button)
    }
    body.append(patterns)
  }

  // Holes `_` are empty slots, not blocks.
  const items = Object.values(graph).filter(node => !node.hole)
  const isHole = id => Boolean(id && graph[id]?.hole)
  const shapes = new Map(items.map(node => {
    const typeText = node.resultType || node.typeLabel || node.annotation || '?'
    const at = layout?.get(node)
    return [node.id, { ...geometry(node, nodeKind(node, typeText)), typeText, x: at?.x ?? node.x, y: (at?.y ?? node.y) + OFFSET_Y }]
  }))
  let width = Math.max(300, ...items.map(node => shapes.get(node.id).x + Math.max(shapes.get(node.id).width, 190) + 30))
  let height = Math.max(...items.map(node => shapes.get(node.id).y)) + 90
  const canvas = document.createElement('div')
  canvas.className = 'code-graph'
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  canvas.setAttribute('role', 'group')
  canvas.setAttribute('aria-label', `${owner} 함수 그래프`)
  const svg = svgElement('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true', class: 'code-edges' })
  const markerId = `${bodyId}:flow-arrow`
  const marker = svgElement('marker', { id: markerId, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 4, markerHeight: 4, orient: 'auto' })
  marker.append(svgElement('path', { d: 'M0,0 L8,4 L0,8 Z', fill: 'context-stroke' }))
  const defs = svgElement('defs', {})
  defs.append(marker)
  svg.append(defs)
  canvas.append(svg)

  const edges = [], cards = []
  for (const to of items) {
    const target = shapes.get(to.id)
    const sources = to.mounted || (to.target ? [to.target] : to.source ? [to.source] : [])
    sources.forEach((id, index) => {
      if (!id || isHole(id)) return
      const from = graph[id], start = shapes.get(id)
      const slot = to.mounted ? target.slotX(index) : null
      const route = () => {
        const x1 = start.x + start.width, y1 = start.y + PILL_H / 2
        return slot === null ? edgePath(x1, y1, target.x, target.y + PILL_H / 2, null)
          : edgePath(x1, y1, target.x + slot, target.y + PILL_H / 2, index)
      }
      const element = svgElement('path', { d: route(), class: 'code-edge' })
      const label = svgElement('title', {})
      label.textContent = `${from.label} → ${to.label}`
      element.append(label)
      edges.push({ element, from, to, index, route })
      svg.append(element)
    })
  }

  for (const node of items) {
    const shape = shapes.get(node.id)
    const key = node.id === 'output' && equation !== undefined ? `${bodyId}:output` : node.id
    const binding = sourceBinding(doc, bodyId, node.id)
    const role = binding ? (node.type === 'ref' ? '참조' : node.sourceCapture ? '캡처' : '선언') : ''
    const description = `${KIND_NAMES[shape.kind] || node.type} · ${shape.typeText}`
    const group = document.createElement('div')
    group.className = 'code-node'
    group.dataset.kind = shape.kind
    group.dataset.codeNode = key
    if (role) group.dataset.bindingRole = role
    if (binding) group.dataset.codeBinding = binding.declaration.id
    Object.assign(group.style, { left: `${shape.x}px`, top: `${shape.y + (shape.kind === 'ref' ? (PILL_H - REF_H) / 2 : 0)}px`, width: `${shape.width}px` })
    group.tabIndex = 0
    group.setAttribute('role', 'button')
    group.setAttribute('aria-pressed', 'false')
    group.setAttribute('aria-label', `${owner} · ${node.label}${role ? ' · ' + role : ''} · 원문 위치`)
    group.setAttribute('aria-description', description)
    group.title = `${owner} · ${node.label} · ${description}`
    const nameText = document.createElement('span')
    nameText.className = 'code-node-name'
    nameText.textContent = shape.kind === 'ref' ? `↪ ${node.label}` : node.label
    if (shape.kind === 'ref') group.append(nameText)
    else {
      const mark = document.createElement('span')
      mark.className = 'code-node-glyph'
      mark.dataset.kind = shape.kind
      mark.textContent = GLYPHS[shape.kind] || '•'
      mark.setAttribute('aria-hidden', 'true')
      nameText.style.width = `${shape.nameWidth}px`
      group.append(mark, nameText)
      shape.slots.forEach((source, index) => {
        const slot = document.createElement('span')
        slot.className = 'code-node-slot'
        slot.dataset.slot = index
        if (!source || isHole(source)) slot.dataset.open = 'true'
        if (editing?.canFill(node.id, index)) slot.dataset.editable = 'true'
        slot.style.left = `${shape.slotX(index) - 8}px` // inside the 2px border: its centre is on the wire's end
        group.append(slot)
      })
    }
    const port = document.createElement('span')
    port.className = shape.kind === 'output' ? 'code-node-inport' : 'code-node-port'
    if (shape.kind === 'output') {
      if (isHole(node.source)) port.dataset.open = 'true'
      if (editing?.canFill('output', 0)) port.dataset.editable = 'true'
    }
    group.dataset.nodeId = node.id
    group.append(port)
    const strip = document.createElement('div')
    strip.className = 'code-node-strip'
    Object.assign(strip.style, { left: `${shape.x + 4}px`, top: `${shape.y + PILL_H + 6}px` })
    if (shape.kind !== 'ref') strip.innerHTML = typeChainHtml(shape.typeText)
    const value = document.createElement('span')
    value.className = 'code-node-value'
    value.hidden = true
    strip.append(value)
    const select = () => selectNode(bodyId, node, key)
    group.addEventListener('click', event => { if (group.dataset.dragged) { delete group.dataset.dragged; event.stopPropagation(); return } select() })
    if (layout) group.addEventListener('pointerdown', event => dragNode(event, node, group, strip))
    group.addEventListener('dblclick', () => openNode(bodyId, node))
    group.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      select()
    })
    cards.push({ group, node, value, functional: shape.kind === 'function' })
    canvas.append(group, strip)
  }
  // Dragging a block moves it (the code doesn't change): its wires follow.
  function dragNode(event, node, group, strip) {
    if (event.button !== 0 || event.target.closest('.code-node-port')) return
    const shape = shapes.get(node.id)
    const rect = canvas.getBoundingClientRect(), scale = rect.width / canvas.offsetWidth || 1
    const start = { x: event.clientX, y: event.clientY, left: shape.x, top: shape.y }
    let moved = false
    const move = e => {
      const dx = (e.clientX - start.x) / scale, dy = (e.clientY - start.y) / scale
      if (!moved && Math.hypot(dx, dy) < 4) return
      moved = true
      shape.x = Math.max(0, Math.round(start.left + dx)); shape.y = Math.max(OFFSET_Y, Math.round(start.top + dy))
      group.style.left = `${shape.x}px`
      group.style.top = `${shape.y + (shape.kind === 'ref' ? (PILL_H - REF_H) / 2 : 0)}px`
      strip.style.left = `${shape.x + 4}px`
      strip.style.top = `${shape.y + PILL_H + 6}px`
      for (const edge of edges) if (edge.from === node || edge.to === node) edge.element.setAttribute('d', edge.route())
      width = Math.max(width, shape.x + Math.max(shape.width, 190) + 30); height = Math.max(height, shape.y + 90)
      canvas.style.width = `${width}px`; canvas.style.height = `${height}px`
      svg.setAttribute('width', width); svg.setAttribute('height', height); svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      canvas.classList.remove('code-dragging')
      if (!moved) return
      group.dataset.dragged = 'true'
      layout.set(node, shape.x, shape.y - OFFSET_Y)
    }
    canvas.classList.add('code-dragging')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  body.append(canvas)
  if (editing) enableEditing(canvas, svg, shapes, graph, editing)
  return {
    body,
    stats: { nodes: items.length, edges: edges.length },
    update(history, callId, selection, step, describe) {
      body.dataset.callId = callId ?? ''
      const binding = selection?.binding
      const inScope = binding?.bodyId === bodyId && binding.callId === (callId ?? null)
      for (const { element, from, to, index } of edges) {
        const linked = inScope && (sourceBindingIncludes(binding, from) || sourceBindingIncludes(binding, to))
        element.classList.toggle('code-binding-edge', Boolean(linked))
        if (linked) element.setAttribute('marker-end', `url(#${markerId})`)
        else element.removeAttribute('marker-end')
        const branch = index > 0 ? recordedBranch(history, callId, to) : null
        element.dataset.branch = branch === null ? '' : branch === index ? 'taken' : 'other'
      }
      for (const { group, node, value, functional } of cards) {
        const selected = selection?.bodyId === bodyId && selection.node.id === node.id
        const current = step?.bodyId === bodyId && step.callId === callId && step.nodeId === node.id
        const record = callId == null ? null : history.nodes.get(`${callId}:${node.id}`)
        const branch = recordedBranch(history, callId, node)
        group.classList.toggle('code-selected', selected)
        group.setAttribute('aria-pressed', String(selected))
        group.classList.toggle('code-related', Boolean(inScope && sourceBindingIncludes(binding, node)))
        group.classList.toggle('code-step-node', current)
        if (current) group.setAttribute('aria-current', 'step')
        else group.removeAttribute('aria-current')
        group.dataset.state = record?.phase === 'start' ? 'running' : record?.phase || 'idle'
        group.dataset.callId = callId ?? ''
        group.dataset.branch = branch ? (branch === 1 ? 'then' : 'else') : ''
        const state = group.dataset.state
        const text = state === 'running' ? '평가 중'
          : state === 'error' ? '오류'
            : state === 'done' && !functional ? '= ' + describe(record.value) : ''
        value.hidden = !text
        value.dataset.state = state
        value.textContent = text.length > VALUE_MAX ? text.slice(0, VALUE_MAX - 1) + '…' : text
        value.title = state === 'error' ? record.message || '오류' : text
      }
    },
  }
}

// ---- Editing: wires from a port, drops from the sidebar ----------------------
// The target under the pointer: an editable slot or Output port, else a node.
function dropTarget(element) {
  const slot = element?.closest('.code-node-slot[data-editable], .code-node-inport[data-editable]')
  if (slot) {
    const group = slot.closest('.code-node')
    return { element: slot, nodeId: group.dataset.kind === 'output' ? 'output' : group.dataset.nodeId, index: Number(slot.dataset.slot || 0), slot: true }
  }
  const group = element?.closest('.code-node')
  return group && group.dataset.kind !== 'output' ? { element: group, nodeId: group.dataset.nodeId, slot: false } : null
}
function markTarget(canvas, target) {
  canvas.querySelectorAll('.code-drop-target').forEach(el => el.classList.remove('code-drop-target'))
  target?.element.classList.add('code-drop-target')
}
const ITEM_TYPE = 'application/x-hs-item'

function enableEditing(canvas, svg, shapes, graph, editing) {
  // A wire from a node's output port: drop it on a slot to connect (Alt/Ctrl copies).
  canvas.addEventListener('pointerdown', event => {
    const port = event.target.closest('.code-node-port')
    if (!port || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const fromId = port.closest('.code-node').dataset.nodeId
    const start = shapes.get(fromId)
    const x1 = start.x + start.width, y1 = start.y + PILL_H / 2
    const wire = svgElement('path', { class: 'code-edge code-edge-draft', d: '' })
    svg.append(wire)
    canvas.classList.add('code-wiring')
    const local = e => {
      const rect = canvas.getBoundingClientRect(), scale = rect.width / canvas.offsetWidth || 1
      return [(e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale]
    }
    let target = null
    const move = e => {
      const [x, y] = local(e)
      wire.setAttribute('d', edgePath(x1, y1, x, y, null))
      const found = dropTarget(document.elementFromPoint(e.clientX, e.clientY))
      target = found?.slot && canvas.contains(found.element) && found.nodeId !== fromId ? found : null
      markTarget(canvas, target)
    }
    const up = e => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      wire.remove()
      canvas.classList.remove('code-wiring')
      markTarget(canvas, null)
      if (target) editing.connect(fromId, target.nodeId, target.index, e.altKey || e.ctrlKey || e.metaKey)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  })
  // A value or function dragged from the sidebar: onto a slot fills it, onto a block wraps it.
  canvas.addEventListener('dragover', event => {
    if (!event.dataTransfer.types.includes(ITEM_TYPE)) return
    const target = dropTarget(event.target)
    markTarget(canvas, target)
    if (target) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' }
  })
  canvas.addEventListener('dragleave', event => { if (!canvas.contains(event.relatedTarget)) markTarget(canvas, null) })
  canvas.addEventListener('drop', event => {
    const target = dropTarget(event.target)
    markTarget(canvas, null)
    if (!target) return
    event.preventDefault()
    const item = JSON.parse(event.dataTransfer.getData(ITEM_TYPE))
    if (target.slot) editing.fill(target.nodeId, target.index, item)
    else editing.wrap(target.nodeId, item)
  })
  void graph
}
