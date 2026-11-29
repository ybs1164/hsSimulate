import { recordedBranch, scopeName, scopeTone, sourceBinding, sourceBindingIncludes } from './sourceScope.js'

const svgNS = 'http://www.w3.org/2000/svg'
function svgElement(name, attrs) {
  const element = document.createElementNS(svgNS, name)
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value)
  return element
}

export function renderSourceBody(doc, bodyId, selectNode, selectPattern) {
  const graph = doc.functionBodies[bodyId]
  const owner = scopeName(doc, bodyId)
  const equation = doc.nodes[bodyId].equationIndex
  const body = document.createElement('section')
  body.className = 'code-scope'
  body.dataset.codeBody = bodyId
  body.dataset.scopeTone = scopeTone(doc, bodyId)
  const title = document.createElement('h3')
  title.className = 'code-scope-title'
  const name = document.createElement('span')
  name.textContent = owner
  const badge = document.createElement('span')
  badge.className = 'code-call-badge'
  badge.hidden = true
  title.append(name, badge)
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

  const items = Object.values(graph)
  const width = Math.max(500, Math.max(...items.map(node => node.x)) + 185)
  const height = Math.max(...items.map(node => node.y)) + 100
  const svg = svgElement('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-label': `${owner} 함수 그래프` })
  const markerId = `${bodyId}:flow-arrow`
  const marker = svgElement('marker', { id: markerId, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 4, markerHeight: 4, orient: 'auto' })
  marker.append(svgElement('path', { d: 'M0,0 L8,4 L0,8 Z', fill: 'context-stroke' }))
  const defs = svgElement('defs', {})
  const clipId = `${bodyId}:card-type-clip`
  const clip = svgElement('clipPath', { id: clipId })
  clip.append(svgElement('rect', { x: 12, y: 32, width: 126, height: 17 }))
  defs.append(marker, clip)
  svg.append(defs)
  const edges = [], cards = []
  for (const to of items) {
    const sources = to.mounted || (to.target ? [to.target] : to.source ? [to.source] : [])
    sources.forEach((id, index) => {
      if (!id) return
      const from = graph[id], y = to.y + 20 + index * 12
      const element = svgElement('path', {
        d: `M${from.x + 150},${from.y + 26} C${from.x + 180},${from.y + 26} ${to.x - 25},${y} ${to.x},${y}`,
        class: 'code-edge',
      })
      const label = svgElement('title', {})
      label.textContent = `${from.label} → ${to.label}`
      element.append(label)
      edges.push({ element, from, to, index })
      svg.append(element)
    })
  }
  for (const node of items) {
    const key = node.id === 'output' && equation !== undefined ? `${bodyId}:output` : node.id
    const binding = sourceBinding(doc, bodyId, node.id)
    const role = binding ? (node.type === 'ref' ? '참조' : node.sourceCapture ? '캡처' : '선언') : ''
    const group = svgElement('g', {
      transform: `translate(${node.x},${node.y})`, class: 'code-node', tabindex: '0', role: 'button',
      'data-code-node': key, 'aria-pressed': 'false',
      'aria-label': `${owner} · ${node.label}${role ? ' · ' + role : ''} · 원문 위치`,
    })
    if (binding) group.dataset.codeBinding = binding.declaration.id
    group.append(svgElement('rect', { width: 150, height: 56, rx: 12, class: 'code-node-card' }))
    const label = svgElement('text', { x: 12, y: 24 })
    const limit = role ? 12 : 18
    label.textContent = node.label.length > limit ? node.label.slice(0, limit - 1) + '…' : node.label
    const type = svgElement('text', { x: 12, y: 43, class: 'code-node-type', 'clip-path': `url(#${clipId})` })
    const typeText = node.resultType || node.typeLabel || node.annotation || '?'
    const kind = node.type === 'function' ? (typeText.includes('->') ? '함수 값' : '호출') : node.type
    const description = `${kind} · ${typeText}`
    type.textContent = description.length > 23 ? description.slice(0, 21) + '…' : description
    const tooltip = svgElement('title', {})
    tooltip.textContent = `${owner} · ${node.label} · ${description}`
    group.setAttribute('aria-description', description)
    const status = svgElement('text', { x: 0, y: -12, class: 'code-node-state' })
    group.append(label, type, tooltip, status)
    if (role) {
      const badge = svgElement('text', { x: 137, y: 23, 'text-anchor': 'end', class: 'code-binding-role' })
      badge.textContent = role
      group.append(badge)
    }
    group.append(svgElement('rect', { x: -4, y: -4, width: 158, height: 64, rx: 15, class: 'code-binding-outline' }))
    group.append(svgElement('rect', { x: -8, y: -8, width: 166, height: 72, rx: 18, class: 'code-step-outline' }))
    group.append(svgElement('rect', { x: -12, y: -12, width: 174, height: 80, rx: 21, class: 'code-focus-outline' }))
    const select = () => selectNode(bodyId, node, key)
    group.addEventListener('click', select)
    group.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      select()
    })
    cards.push({ group, node, status })
    svg.append(group)
  }
  body.append(svg)
  return {
    body,
    update(history, callId, selection, step) {
      badge.hidden = callId == null
      badge.textContent = callId == null ? '' : `호출 #${callId}`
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
      for (const { group, node, status } of cards) {
        const selected = selection?.bodyId === bodyId && selection.node.id === node.id
        const current = step?.bodyId === bodyId && step.callId === callId && step.nodeId === node.id
        const phase = callId == null ? null : history.nodes.get(`${callId}:${node.id}`)?.phase
        const branch = recordedBranch(history, callId, node)
        group.classList.toggle('code-selected', selected)
        group.setAttribute('aria-pressed', String(selected))
        group.classList.toggle('code-related', Boolean(inScope && sourceBindingIncludes(binding, node)))
        group.classList.toggle('code-step-node', current)
        if (current) group.setAttribute('aria-current', 'step')
        else group.removeAttribute('aria-current')
        group.dataset.state = phase === 'start' ? 'running' : phase || 'idle'
        group.dataset.callId = callId ?? ''
        const state = { running: '계산 중', done: '완료', error: '오류' }[group.dataset.state]
        status.textContent = [current && '현재 단계', state, branch && (branch === 1 ? 'then 선택' : 'else 선택')].filter(Boolean).join(' · ')
      }
    },
  }
}
