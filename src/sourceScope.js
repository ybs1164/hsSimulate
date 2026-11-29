export function scopeName(doc, bodyId) {
  const def = doc.nodes[bodyId]
  if (def?.sourceOwner && def.equationIndex === undefined) return `${doc.nodes[def.sourceOwner].label} · ${def.label}`
  return def?.label || bodyId
}

export function scopeTone(doc, bodyId) {
  const owner = doc.nodes[bodyId]?.sourceOwner || bodyId
  const fn = doc.functions.find(fn => fn.id === owner)
  let hash = 0
  const name = fn ? `${fn.moduleName}.${fn.name}` : owner.replace(/^code:[^:]+:/, '')
  for (const char of name) hash = (Math.imul(hash, 31) + char.codePointAt(0)) >>> 0
  return hash % 6
}

export function sourceBinding(doc, bodyId, nodeId, call) {
  const graph = doc.functionBodies[bodyId]
  const node = graph?.[nodeId]
  const declaration = doc.sourceBinders[node?.sourceBindingId || node?.sourceDeclarationId]
  if (!declaration) return null
  const anchor = node.type === 'ref' ? graph[node.target] : node
  const frame = call?.functionId === bodyId ? call : null
  return {
    bodyId, declaration, anchorId: anchor.id, capture: anchor.sourceCapture, callId: frame?.callId ?? null,
    value: frame?.args[anchor.parameterIndex],
    origin: frame?.argOrigins?.[anchor.parameterIndex],
  }
}

export function sourceBindingIncludes(binding, node) {
  return Boolean(binding && node && (node.id === binding.anchorId || node.sourceBindingId === binding.declaration.id))
}

export function sourceBindingRanges(doc, binding) {
  if (!binding) return []
  const { declaration } = binding
  const file = doc.files.find(file => file.id === declaration.range.fileId)
  if (!file) return []
  const ranges = [declaration.range]
  const seen = new Set([declaration.range.start])
  for (const id of declaration.referenceIds) {
    const range = doc.locations[id]
    if (range.fileId === file.id && !seen.has(range.start) && file.source.slice(range.start, range.end) === declaration.name) {
      seen.add(range.start)
      ranges.push(range)
    }
  }
  return ranges
}

export function sourceArgumentOrigin(doc, history, origin) {
  const call = history.calls.get(origin?.callId)
  if (!call || call.functionId !== origin.functionId) return null
  const node = doc.functionBodies[origin.functionId]?.[origin.nodeId]
  const range = doc.locations[origin.nodeId]
  if (!node || !range) return null
  const source = doc.files.find(file => file.id === range.fileId)?.source
  const expression = source?.slice(range.start, range.end).replace(/\s+/g, ' ').trim() || node.label
  const excerpt = expression.length > 45 ? expression.slice(0, 44) + '…' : expression
  const label = `${scopeName(doc, origin.functionId)} · 호출 #${origin.callId} · ${excerpt}`
  return { ...origin, node, range, label }
}

export function recordedBranch(history, callId, node) {
  if (!callId || node.sourceFunctionId !== 'code:op:select') return null
  const condition = history.nodes.get(`${callId}:${node.mounted[0]}`)
  if (condition?.phase !== 'done' || typeof condition.value !== 'boolean') return null
  return condition.value ? 1 : 2
}
