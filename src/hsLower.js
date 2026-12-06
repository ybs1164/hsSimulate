// The typed core (hsCheck.js) → the app's node graphs: one function body
// per top-level definition, lambda-lifted λs and local functions (their
// free variables become leading parameters, applied at the use site — a
// closure), shared nodes for local values, and a match node per pattern
// match whose rows are closures over their binders (evaluator.js runs it).
// Every node keeps the source range it came from (`locations`).
import { showHsScheme, showHsType, namer } from './hsCheck.js'
import { ftv, scheme, tcon, tfun, tvar, tapp } from './typeSystem.js'

const MAX_NODES = 4000

/** Rigid (signature) variables back to ordinary type variables, for the graph's own type pass. */
function unrigid(t) {
  if (t.kind === 'con' && t.name.startsWith('!')) return tvar(t.name)
  if (t.kind === 'fun') return tfun(unrigid(t.from), unrigid(t.to))
  if (t.kind === 'app') return tapp(unrigid(t.fn), unrigid(t.arg))
  return t
}
const general = (t) => { const u = unrigid(t); return scheme([...ftv(u)], [], u) }
const fnType = (args, result) => args.reduceRight((acc, t) => tfun(t, acc), result)
const label = (t) => (t ? showHsType(t) : '?')

export function lowerProgram(program, version, builtinArity) {
  const nodes = {}, functionBodies = {}, locations = {}, functions = [], sourceBinders = {}
  const bindingReferences = new Map()
  const definitionId = (key) => `code:${version}:${key}`
  const fileOf = (g) => g.file
  const at = (g, span) => {
    const { id: fileId, uri, documentVersion } = fileOf(g)
    return { ...span, fileId, version, ...(uri && { uri, documentVersion }) }
  }
  const builtinNode = (id) => {
    const nodeId = `code:op:${id}`
    if (!nodes[nodeId]) {
      const arity = builtinArity(id)
      nodes[nodeId] = { id: nodeId, type: 'function', builtin: id, label: id, params: Array(arity).fill(''), mounted: Array(arity).fill(null) }
    }
    return nodeId
  }
  for (const def of program.derivedDefs) nodes[def.id] = def
  for (const def of program.methodDefs) nodes[def.id] = def

  // Each global's function node.
  for (const g of program.globals.values()) {
    const id = definitionId(g.key)
    const params = g.core.c === 'lam' ? g.core.params : []
    nodes[id] = { id, type: 'function', custom: true, label: program.files.length > 1 && !g.hidden ? g.key : g.name, params: params.map((p) => p.name), mounted: params.map(() => null), scope: 'main', scheme: g.scheme, sourceHidden: !!g.hidden }
    locations[id] = { ...at(g, g.span), kind: 'definition', signatureSpan: g.sig?.span ? at(g, g.sig.span) : undefined }
  }

  for (const g of program.globals.values()) {
    const owner = definitionId(g.key)
    const fn = { id: owner, name: g.name, moduleName: g.moduleName, fileId: g.file.id, arity: g.core.c === 'lam' ? g.core.params.length : 0, signature: showHsScheme(g.scheme.preds, g.scheme.type), equations: [], hidden: !!g.hidden }
    let serial = 0
    const lifted = (base) => `${owner}:${base}${++serial}`

    /** Lower `body` into a new graph for function `fnId` whose parameters are `params` (core locals). */
    function buildGraph(fnId, params, body, outputType, inherited = [], captureCount = 0) {
      // Registered first, so a function comes before the branches and λs lifted out of it:
      // the type pass then meets each branch's call back into it with its declared type.
      const graph = {}
      functionBodies[fnId] = graph
      let count = 0
      const put = (node, span, kind, extra = {}) => {
        const nid = `${fnId}:n${count++}`
        if (count > MAX_NODES) throw Object.assign(new Error(`한 함수의 그래프는 최대 ${MAX_NODES.toLocaleString()}개 노드입니다.`), { span: at(g, span), stage: 'support' })
        graph[nid] = { ...node, id: nid, scope: 'local' }
        locations[nid] = { ...at(g, span), kind, owner: fnId, ...extra }
        return nid
      }
      const scope = new Map() // local id -> { param: nodeId } | { value: nodeId } | { pendingValue: bind } | { fn: { id, captures } }
      const declare = (v, nodeId) => {
        sourceBinders[v.id] = { id: v.id, name: v.name, bodyId: fnId, kind: v.sourceKind, nodeId, range: { ...at(g, v.span), kind: v.sourceKind } }
        if (v.sourceKind === 'local') graph[nodeId].sourceDeclarationId = v.id
      }
      for (const [parameterIndex, p] of params.entries()) {
        const node = { type: 'parameter', label: p.name, value: p.name, typeLabel: label(p.type), parameterIndex }
        const capture = parameterIndex < captureCount
        if (p.sourceKind) Object.assign(node, { sourceBindingId: p.id, sourceCapture: capture })
        const param = put(node, p.span || body.span, capture ? 'capture' : 'parameter')
        scope.set(p.id, { param })
        if (p.sourceKind && !capture) declare(p, param)
      }
      for (const [id, entry] of inherited) if (!scope.has(id)) scope.set(id, entry)

      function refTo(target, span, v, written) {
        const id = put({ type: 'ref', target, label: v.name, typeLabel: label(v.type),
          ...(v.sourceKind && { sourceBindingId: v.id }),
        }, span, 'reference')
        if (v.sourceKind && written) {
          if (!bindingReferences.has(v.id)) bindingReferences.set(v.id, [])
          bindingReferences.get(v.id).push(id)
        }
        return id
      }
      function call(callee, labelText, args, e, extra = {}) {
        const loc = { ...extra.loc, ...(e.nameSpan && { calleeNameSpan: at(g, e.nameSpan) }) }
        return put({ type: 'function', sourceFunctionId: callee, label: labelText, params: args.map(() => ''), mounted: args, paramScopes: args.map(() => 'local'), resultType: label(e.type), ...extra.node }, e.span, 'call', loc)
      }
      function localValue(v, span, written = true, nameSpan) {
        const entry = scope.get(v.id)
        if (!entry) throw new Error(`unbound local ${v.name}`)
        if (entry.param) return refTo(entry.param, span, v, written)
        if (entry.pending) {
          entry.value = expr(entry.pending.expr)
          if (v.sourceKind) declare(v, entry.value)
          delete entry.pending
        }
        if (entry.value !== undefined) return refTo(entry.value, span, v, written)
        return closureOf(entry.fn, [], { span, nameSpan, type: v.type || v.scheme?.type }, v.name)
      }
      /** A call node to a lifted function: its captures, then `args`, the rest open. */
      function closureOf(fnInfo, args, e, name) {
        // Slots left out are open: the call node is a partial application (a closure).
        return call(fnInfo.id, name, [...fnInfo.captures.map((c) => localValue(c, c.span || e.span, false)), ...args], e)
      }
      function refNode(ref, e) {
        if (ref.kind === 'global') {
          const target = definitionId(ref.key)
          return call(target, ref.name, [], e, { loc: { targetDefinition: target, calleeSpan: at(g, e.span) } })
        }
        if (ref.kind === 'builtin') return call(builtinNode(ref.id), ref.name, [], e, ref.hole ? { node: { hole: true, scheme: general(e.type) } } : {})
        if (ref.kind === 'con') return call(ref.con.defId || builtinNode(ref.con.builtin), ref.con.name, [], e)
        return call(ref.method.id, ref.name, [], e)
      }
      function calleeOf(ref) {
        if (ref.kind === 'global') return definitionId(ref.key)
        if (ref.kind === 'builtin') return builtinNode(ref.id)
        if (ref.kind === 'con') return ref.con.defId || builtinNode(ref.con.builtin)
        return ref.method.id
      }

      function expr(e) {
        switch (e.c) {
          case 'lit': {
            const lit = e.lit
            if (lit.type === 'string') return put({ type: 'text', label: JSON.stringify(lit.value), value: lit.value, typeLabel: 'String' }, e.span, 'literal')
            if (lit.type === 'char') return put({ type: 'literal', label: `'${lit.value}'`, value: `'${lit.value}'`, typeLabel: 'Char' }, e.span, 'literal')
            const text = lit.type === 'int' ? String(lit.value) : String(lit.value)
            return put({ type: 'number', label: text, value: text, typeLabel: label(e.type) }, e.span, 'literal')
          }
          case 'local': return localValue(e.v, e.span, true, e.nameSpan)
          case 'ref': return refNode(e.ref, e)
          case 'app': {
            const args = []
            let head = e
            while (head.c === 'app') { args.unshift(head.arg); head = head.fn }
            let target = null, name = null, captures = []
            if (head.c === 'ref') { target = calleeOf(head.ref); name = head.ref.name || head.ref.con?.name }
            else if (head.c === 'local' && scope.get(head.v.id)?.fn) { const info = scope.get(head.v.id).fn; target = info.id; name = head.v.name; captures = info.captures }
            if (target) {
              const arity = nodes[target].params.length - captures.length
              const now = args.slice(0, Math.max(0, arity))
              const extra = args.slice(now.length)
              const shape = { span: e.span, nameSpan: head.nameSpan, type: extra.length ? null : e.type }
              let node = captures.length
                ? closureOf(scope.get(head.v.id).fn, now.map(expr), shape, name)
                : call(target, name, now.map(expr), shape, head.c === 'ref' && head.ref.kind === 'global' ? { loc: { targetDefinition: target, calleeSpan: at(g, head.span) } } : {})
              for (const a of extra) node = call(builtinNode('apply'), '$', [node, expr(a)], { span: e.span, type: null })
              if (extra.length) graph[node].resultType = label(e.type)
              return node
            }
            return call(builtinNode('apply'), '$', [expr(e.fn), expr(e.arg)], { ...e, nameSpan: head.nameSpan })
          }
          case 'lam': {
            const fnId = lifted('λ')
            const captures = freeLocals(e).filter((v) => scope.has(v.id))
            liftFunction(fnId, 'λ', captures, e.params, e.body, e.type)
            return closureOf({ id: fnId, captures }, [], e, 'λ')
          }
          case 'let': {
            const byId = new Map(e.binds.map((b) => [b.v.id, b]))
            // A binding that can reach itself is recursive: it becomes a function (lazily re-entered).
            const reaches = (b, target, seen = new Set()) => [...freeLocalsOf(b.expr)].some((v) => byId.has(v.id) && (v.id === target || (!seen.has(v.id) && (seen.add(v.id), reaches(byId.get(v.id), target, seen)))))
            const asFunction = (b) => b.expr.c === 'lam' || b.generalized || reaches(b, b.v.id)
            const fnBinds = e.binds.filter(asFunction)
            const fnVars = new Set(fnBinds.map((b) => b.v.id))
            for (const b of e.binds) scope.set(b.v.id, asFunction(b) ? { fn: { id: lifted(b.v.name), captures: null, bind: b } } : { pending: b })
            const groupCaptures = []
            for (const b of fnBinds) for (const v of freeLocals(b.expr)) if (!fnVars.has(v.id) && scope.has(v.id) && !groupCaptures.includes(v)) groupCaptures.push(v)
            const siblings = []
            for (const b of fnBinds) {
              const info = scope.get(b.v.id).fn
              info.captures = groupCaptures
              const params = b.expr.c === 'lam' ? b.expr.params : []
              nodes[info.id] = { id: info.id, type: 'function', custom: true, lambda: true, label: b.v.name, params: [...groupCaptures, ...params].map((p) => p.name), mounted: [...groupCaptures, ...params].map(() => null), scope: 'local', sourceHidden: true }
              siblings.push([b.v.id, { fn: info }])
            }
            for (const b of fnBinds) {
              const info = scope.get(b.v.id).fn
              const params = b.expr.c === 'lam' ? b.expr.params : []
              liftFunction(info.id, b.v.name, groupCaptures, params, b.expr.c === 'lam' ? b.expr.body : b.expr, null, siblings)
            }
            return expr(e.body)
          }
          case 'if': return call(builtinNode('select'), 'if', [expr(e.cond), expr(e.then), expr(e.else)], e)
          case 'fall': return call(builtinNode('fallthrough'), '(다음 방정식)', [], e)
          case 'list': return e.items.length ? call(builtinNode('listOf'), '[ … ]', e.items.map(expr), e) : call(builtinNode('nil'), '[]', [], e)
          case 'ann': {
            const inner = expr(e.e)
            const t = e.type
            return call(builtinNode('identity'), `:: ${label(t)}`, [inner], e, { node: { scheme: general(tfun(t, t)) } })
          }
          case 'rsection': {
            if (e.op.c === 'ref') {
              const target = calleeOf(e.op.ref)
              return call(target, e.op.ref.name, [null, expr(e.arg)], { ...e, nameSpan: e.op.nameSpan })
            }
            return call(builtinNode('flipF'), 'flip', [expr(e.op), expr(e.arg), null], e)
          }
          case 'match': return matchNode(e)
        }
        throw new Error(`cannot lower ${e.c}`)
      }

      function liftFunction(fnId, name, captures, params, body, type, siblings = []) {
        if (!nodes[fnId]) nodes[fnId] = { id: fnId, type: 'function', custom: true, lambda: true, label: name, params: [...captures, ...params].map((p) => p.name), mounted: [...captures, ...params].map(() => null), scope: 'local', sourceHidden: true }
        nodes[fnId].sourceOwner = owner
        locations[fnId] = { ...at(g, body.span), kind: 'lambda', owner }
        // Lifted group members see each other as functions over the same captures.
        buildGraph(fnId, [...captures, ...params], body, null, siblings, captures.length)
        void type
      }

      function matchNode(e) {
        const matchId = lifted('match')
        const resultType = e.type
        const rows = e.rows.map((row, i) => {
          const rowId = lifted('row')
          const free = freeLocals(row.body).filter((v) => !row.binders.includes(v) && scope.has(v.id))
          liftFunction(rowId, `${e.label} ${i + 1}`, free, row.binders, row.body, null)
          // A function's equation is its row's branch function (its frames are the equation's).
          const equationId = row.clause !== undefined && e.label === g.name ? rowId : null
          if (equationId) {
            locations[equationId] = { ...at(g, row.span), kind: 'equation', owner }
            nodes[rowId].label = `${nodes[owner].label} · 방정식 ${row.clause + 1}`
            nodes[rowId].equationIndex = fn.equations.length
            fn.equations.push({ id: equationId, span: at(g, row.span), patterns: row.patSpans.map((s) => ({ span: at(g, s), text: g.file.source.slice(s.start, s.end) })) })
          }
          return { rowId, free, binders: row.binders, equationId, pats: row.pats }
        })
        const scrutTypes = e.scrutTypes
        const rowTypes = rows.map((r) => fnType(r.binders.map((v) => v.type), resultType))
        // A numeric literal pattern at a type other than a builtin number is
        // `x == fromInteger k` (Haskell Report §3.17.2): a check closure the
        // match node is given after its rows, with the type's dictionaries.
        const checks = []
        const litCheck = (p) => {
          if (p.lit.type !== 'int' && p.lit.type !== 'frac') return null
          if (p.type?.kind === 'con' && BUILTIN_NUMBERS.has(p.type.name)) return null
          checks.push(p)
          return checks.length - 1
        }
        const patterns = rows.map((r) => r.pats.map((p) => patternData(p, litCheck)))
        const checkTypes = checks.map((p) => tfun(p.type, tcon('Bool')))
        const params = [...scrutTypes, ...rowTypes, ...checkTypes]
        nodes[matchId] = {
          id: matchId, type: 'function', label: e.label === g.name ? g.name : e.label, params: params.map(() => ''), mounted: params.map(() => null),
          scheme: general(fnType(params, resultType)), sourceHidden: true,
          sourceMatch: { scrutinees: scrutTypes.length, label: e.label, transparent: e.transparent, rows: rows.map((r, i) => ({ patterns: patterns[i], binders: r.binders.map((v) => v.id), equationId: r.equationId })) },
        }
        // A scrutinee that is a parameter is mounted as the parameter itself (as the equations' arguments).
        const scrutinee = (s) => (s.c === 'local' && scope.get(s.v.id)?.param ? scope.get(s.v.id).param : expr(s))
        const checkOf = (p, i) => {
          const t = p.type, span = p.span
          const x = { id: `${matchId}:check${i}`, name: 'x', span, type: t }
          const eq = { c: 'ref', ref: { kind: 'builtin', id: 'eq', name: '==' }, span, type: tfun(t, tfun(t, tcon('Bool'))) }
          const lit = { c: 'lit', lit: { type: p.lit.type, value: p.lit.value, text: String(p.lit.value) }, span, type: t }
          const body = { c: 'app', fn: { c: 'app', fn: eq, arg: { c: 'local', v: x, span, type: t }, span, type: tfun(t, tcon('Bool')) }, arg: lit, span, type: tcon('Bool') }
          return expr({ c: 'lam', params: [x], body, span, type: tfun(t, tcon('Bool')) })
        }
        const mounted = [...e.scruts.map(scrutinee), ...rows.map((r) => closureOf({ id: r.rowId, captures: r.free }, [], { span: e.span, type: null }, `${e.label} 분기`)), ...checks.map(checkOf)]
        return call(matchId, e.label === g.name ? '방정식 선택' : e.label, mounted, e)
      }

      const out = expr(body)
      graph.output = { id: 'output', type: 'output', label: 'Output', source: out, typeLabel: label(outputType || body.type) }
      locations[`${fnId}:output`] = { ...at(g, body.span), kind: 'output', owner: fnId }
      // A simple layered layout: depth by inputs.
      const rowsAt = new Map(), depth = new Map()
      const order = Object.values(graph)
      for (const n of order) {
        if (n.hole) { depth.set(n.id, -1); n.x = n.y = 0; continue } // a hole is an empty slot, not a block
        const inputs = (n.mounted || (n.target ? [n.target] : n.source ? [n.source] : [])).filter(Boolean)
        const d = inputs.length ? 1 + Math.max(...inputs.map((x) => depth.get(x) || 0)) : 0
        const r = rowsAt.get(d) || 0
        rowsAt.set(d, r + 1); depth.set(n.id, d); n.x = 30 + d * 200; n.y = 40 + r * 100
      }
      functionBodies[fnId] = graph
    }

    const params = g.core.c === 'lam' ? g.core.params : []
    const body = g.core.c === 'lam' ? g.core.body : g.core
    const resultType = params.reduce(type => type.kind === 'fun' ? type.to : type, g.scheme.type)
    buildGraph(owner, params, body, resultType)
    if (!g.hidden) functions.push(fn)
  }
  for (const binder of Object.values(sourceBinders)) binder.referenceIds = bindingReferences.get(binder.id) || []
  return { nodes, functionBodies, locations, functions, sourceBinders }
}

const BUILTIN_NUMBERS = new Set(['Int', 'Integer', 'Double', 'Float', 'Word', 'Natural', 'Rational'])
function patternData(p, litCheck) {
  const sub = (q) => patternData(q, litCheck)
  switch (p.p) {
    case 'var': return { k: 'var', name: p.v.id }
    case 'wild': return { k: 'wild' }
    case 'as': return { k: 'as', name: p.v.id, pat: sub(p.pat) }
    case 'lazy': return { k: 'lazy', pat: sub(p.pat), names: p.vars.map((v) => v.id) }
    case 'bang': return { k: 'bang', pat: sub(p.pat) }
    case 'lit': {
      const check = litCheck?.(p)
      return check == null ? { k: 'lit', type: p.lit.type, value: String(p.lit.value) } : { k: 'litEq', check, type: p.lit.type, value: String(p.lit.value) }
    }
    case 'con': return { k: 'con', name: p.con.name, args: p.args.map(sub) }
  }
  throw new Error(`unknown pattern ${p.p}`)
}

/** Free local variables of a core expression (in first-use order). */
export function freeLocals(e) {
  const out = []
  const seen = new Set()
  const walk = (x, bound) => {
    if (!x) return
    switch (x.c) {
      case 'local': if (!bound.has(x.v.id) && !seen.has(x.v.id)) { seen.add(x.v.id); out.push(x.v) } break
      case 'app': walk(x.fn, bound); walk(x.arg, bound); break
      case 'lam': walk(x.body, new Set([...bound, ...x.params.map((p) => p.id)])); break
      case 'let': { const inner = new Set([...bound, ...x.binds.map((b) => b.v.id)]); x.binds.forEach((b) => walk(b.expr, inner)); walk(x.body, inner); break }
      case 'match': x.scruts.forEach((s) => walk(s, bound)); x.rows.forEach((r) => walk(r.body, new Set([...bound, ...r.binders.map((v) => v.id)]))); break
      case 'if': walk(x.cond, bound); walk(x.then, bound); walk(x.else, bound); break
      case 'list': x.items.forEach((i) => walk(i, bound)); break
      case 'ann': walk(x.e, bound); break
      case 'rsection': walk(x.op, bound); walk(x.arg, bound); break
    }
  }
  walk(e, new Set())
  return out
}
const freeLocalsOf = (e) => new Set(freeLocals(e))
void namer
