// A Haskell 2010 parser (Report ch. 3–5, 10.3) with the layout rule applied
// while parsing: an implicit block opens at the column of the token after
// `where`/`let`/`do`/`of`; a line starting at that column begins the next
// item, one left of it closes the block, and so does a token the item can't
// continue with (the parse-error(t) rule — `let x = 1 in …`, `(do …)`).
//
// Infix expressions and patterns are kept as flat operator/operand lists
// and resolved by fixity later (hsCheck.js), since fixities may be declared
// anywhere in the module. Every node carries `span: { start, end }`.
import { lexHaskell } from './hsLexer.js'
import { SourceError } from './sourceError.js'

const span = (a, b = a) => ({ start: a.span ? a.span.start : a.start, end: b.span ? b.span.end : b.end })
const OP_KINDS = new Set(['varsym', 'consym', 'qvarsym', 'qconsym', ':', '`'])
const ATOM_START = new Set(['varid', 'qvarid', 'conid', 'qconid', 'integer', 'float', 'char', 'string', '(', '[', '_'])

export function parseHaskell(source) {
  const tokens = lexHaskell(source)
  let pos = 0, depth = 0
  const layout = [] // { col } implicit, { explicit: true }
  let semiConsumedAt = -1
  const fail = (message, at = tok()) => { throw new SourceError('syntax', message, source, { start: at.start, end: Math.max(at.end, at.start + 1) }) }
  const nested = (fn) => { if (++depth > 400) fail('표현식 중첩이 너무 깊습니다 (최대 400단계).'); try { return fn() } finally { depth-- } }

  // ---- Tokens under layout ------------------------------------------------
  const real = () => tokens[pos]
  function tok() {
    const t = tokens[pos]
    const ctx = layout[layout.length - 1]
    if (ctx && !ctx.explicit) {
      const first = pos === 0 || t.kind === 'eof' || tokens[pos - 1].line !== t.line
      if (t.kind === 'eof' || (first && t.col < ctx.col)) return { ...t, kind: 'v}', virtual: true }
      if (first && t.col === ctx.col && semiConsumedAt !== pos && pos !== ctx.openedAt) return { ...t, kind: ';', virtual: true }
    }
    return t
  }
  const is = (kind, text) => { const t = tok(); return t.kind === kind && (text === undefined || t.text === text) }
  const isVar = (name) => { const t = tok(); return t.kind === 'varid' && t.text === name }
  function next() {
    const t = tok()
    if (t.virtual) {
      if (t.kind === ';') semiConsumedAt = pos
      else if (t.kind === 'v}') layout.pop()
      return t
    }
    pos++
    return t
  }
  function expect(kind, what) {
    const t = tok()
    if (t.kind !== kind) fail(`${what || kind}가 필요합니다. 현재: ${describe(t)}`)
    return next()
  }
  const describe = (t) => (t.kind === 'eof' ? '문서 끝' : t.kind === 'v}' || (t.kind === ';' && t.virtual) ? `줄 바뀜(들여쓰기) 뒤 ${t.text || '문서 끝'}` : t.text)

  /** A block of items: `{ a; b }` or by layout. */
  function block(item) {
    const items = []
    if (is('{')) {
      next()
      layout.push({ explicit: true })
      while (!is('}')) {
        if (is(';')) { next(); continue }
        items.push(item())
        if (!is(';') && !is('}')) fail(`; 또는 } 가 필요합니다. 현재: ${describe(tok())}`)
      }
      layout.pop()
      next()
      return items
    }
    const t = real()
    const enclosing = layout.findLast((c) => !c.explicit)?.col ?? 0
    if (t.kind === 'eof' || t.col <= enclosing) return items
    layout.push({ col: t.col, openedAt: pos })
    const ctx = layout[layout.length - 1]
    for (;;) {
      while (is(';')) next()
      if (is('v}')) { next(); break }
      if (layout[layout.length - 1] !== ctx) break
      items.push(item())
      if (is(';')) { next(); continue }
      if (is('v}')) { next(); break }
      // parse-error(t): the item can't go on with this token, so the block ends here.
      if (layout[layout.length - 1] === ctx) layout.pop()
      break
    }
    return items
  }

  // ---- Names --------------------------------------------------------------
  function varName() { // var | ( varsym )
    if (is('varid')) { const t = next(); return { name: t.text, span: span(t) } }
    if (is('(') && ['varsym', ':', 'consym'].includes(tokens[pos + 1]?.kind) && tokens[pos + 2]?.kind === ')') {
      const a = next(), op = next(), b = next()
      return { name: op.name ?? op.text, span: span(a, b), operator: true }
    }
    fail(`이름이 필요합니다. 현재: ${describe(tok())}`)
  }
  function moduleName() {
    const t = tok()
    if (t.kind === 'conid' || t.kind === 'qconid') { next(); return { name: t.qual ? `${t.qual}.${t.name}` : t.name, span: span(t) } }
    fail('모듈 이름(대문자로 시작)이 필요합니다.')
  }

  // ---- Types --------------------------------------------------------------
  function typeAtom() {
    const t = tok()
    if (t.kind === 'varid') { next(); return { k: 'tvar', name: t.text, span: span(t) } }
    if (t.kind === 'conid' || t.kind === 'qconid') { next(); return { k: 'tcon', name: t.name, qual: t.qual, span: span(t) } }
    if (t.kind === '(') {
      next()
      if (is(')')) return { k: 'tcon', name: '()', span: span(t, next()) }
      if (is('->') && tokens[pos + 1]?.kind === ')') { next(); return { k: 'tcon', name: '->', span: span(t, next()) } }
      if (is(',')) { let n = 1; while (is(',')) { next(); n++ } return { k: 'tcon', name: `(${','.repeat(n - 1)})`, span: span(t, expect(')')) } }
      const items = [nested(type)]
      while (is(',')) { next(); items.push(nested(type)) }
      const end = expect(')', ')')
      return items.length === 1 ? { ...items[0], span: span(t, end) } : { k: 'ttuple', items, span: span(t, end) }
    }
    if (t.kind === '[') {
      next()
      if (is(']')) return { k: 'tcon', name: '[]', span: span(t, next()) }
      const elem = nested(type)
      return { k: 'tlist', elem, span: span(t, expect(']', ']')) }
    }
    if (t.kind === 'varsym' && t.text === '!') { next(); return typeAtom() } // strictness: ignored
    fail(`타입이 필요합니다. 현재: ${describe(t)}`)
  }
  const typeStarts = () => ['varid', 'conid', 'qconid', '(', '['].includes(tok().kind) || (is('varsym') && tok().text === '!')
  function btype() {
    let t = typeAtom()
    while (typeStarts()) { const arg = typeAtom(); t = { k: 'tapp', fn: t, arg, span: span(t, arg) } }
    return t
  }
  function type() {
    const from = btype()
    if (is('->')) { next(); const to = nested(type); return { k: 'tfun', from, to, span: span(from, to) } }
    return from
  }
  /** `[context =>] type`: a context is parsed as a type first. */
  function qualType() {
    const t = type()
    if (!is('=>')) return { ctx: [], type: t, span: t.span }
    next()
    const body = type()
    return { ctx: toContext(t), type: body, span: span(t, body) }
  }
  function toContext(t) {
    const items = t.k === 'ttuple' ? t.items : t.k === 'tcon' && t.name === '()' ? [] : [t]
    return items.map((c) => {
      const args = []
      let h = c
      while (h.k === 'tapp') { args.unshift(h.arg); h = h.fn }
      if (h.k !== 'tcon' || args.length !== 1) fail('제약은 C a 형태(클래스 하나, 타입 하나)로 작성하세요.', { start: c.span.start, end: c.span.end })
      return { cls: h.name, type: args[0], span: c.span }
    })
  }

  // ---- Expressions --------------------------------------------------------
  const isOp = () => { const t = tok(); return OP_KINDS.has(t.kind) && !(t.kind === 'varsym' && t.text === '!' && false) }
  function operator() {
    const t = tok()
    if (t.kind === '`') {
      next()
      const n = tok()
      if (!['varid', 'qvarid', 'conid', 'qconid'].includes(n.kind)) fail('백틱 안에는 함수 이름이 필요합니다.')
      next()
      const end = expect('`', '`')
      return { name: n.name, qual: n.qual, con: n.kind === 'conid' || n.kind === 'qconid', backtick: true, span: span(t, end) }
    }
    next()
    return { name: t.kind === ':' ? ':' : t.name, qual: t.qual, con: t.kind === ':' || t.kind === 'consym' || t.kind === 'qconsym', span: span(t) }
  }
  /** exp → infixexp [:: type] */
  function expression() {
    return nested(() => {
      const e = infixExpression()
      if (is('::')) { next(); const t = qualType(); return { k: 'sig', e, type: t, span: span(e, t) } }
      return e
    })
  }
  function infixExpression() {
    const items = []
    const start = tok()
    for (;;) {
      if (is('varsym') && tok().text === '-') { const t = next(); items.push({ neg: true, span: span(t) }) }
      const operand = lexp()
      items.push(operand)
      if (!isOp()) break
      items.push({ op: operator() })
      if (!startsExpression()) fail(`연산자 뒤에 식이 필요합니다. 현재: ${describe(tok())}`)
    }
    if (items.length === 1) return items[0]
    return { k: 'infix', items, span: span(start, items[items.length - 1]) }
  }
  const startsExpression = () => ATOM_START.has(tok().kind) || ['\\', 'let', 'if', 'case', 'do'].includes(tok().kind) || (is('varsym') && tok().text === '-') || (is('varsym') && tok().text === '~')
  function lexp() {
    const t = tok()
    if (t.kind === '\\') {
      next()
      const pats = []
      while (!is('->')) { if (!startsPattern()) fail(`람다 매개변수(패턴)가 필요합니다. 현재: ${describe(tok())}`); pats.push(apat()) }
      if (!pats.length) fail('람다에는 매개변수가 하나 이상 필요합니다.')
      next()
      const body = expression()
      return { k: 'lam', pats, body, span: span(t, body) }
    }
    if (t.kind === 'let') {
      next()
      const decls = block(decl)
      if (!is('in')) fail(`let 뒤에는 in 이 필요합니다. 현재: ${describe(tok())}`)
      next()
      const body = expression()
      return { k: 'let', decls, body, span: span(t, body) }
    }
    if (t.kind === 'if') {
      next()
      const c = expression()
      if (is(';') && tok().virtual && real().kind === 'then') next()
      expect('then', 'then')
      const a = expression()
      if (is(';') && tok().virtual && real().kind === 'else') next()
      expect('else', 'else')
      const b = expression()
      return { k: 'if', c, t: a, e: b, span: span(t, b) }
    }
    if (t.kind === 'case') {
      next()
      const scrut = expression()
      expect('of', 'of')
      const alts = block(alternative)
      return { k: 'case', scrut, alts, span: { start: t.start, end: lastEnd() } }
    }
    if (t.kind === 'do') {
      next()
      const stmts = block(statement)
      if (!stmts.length) fail('do 블록에 문장이 필요합니다.', t)
      return { k: 'do', stmts, span: { start: t.start, end: lastEnd() } }
    }
    return fexp()
  }
  const lastEnd = () => tokens[Math.max(0, pos - 1)].end
  function fexp() {
    let e = aexp()
    for (;;) {
      if (is('{') && !tok().virtual) { e = recordBraces(e); continue }
      if (!ATOM_START.has(tok().kind)) break
      const arg = aexp()
      e = { k: 'app', fn: e, arg, span: span(e, arg) }
    }
    return e
  }
  function recordBraces(e) {
    next()
    const fields = []
    if (!is('}')) for (;;) {
      const f = tok()
      if (f.kind !== 'varid' && f.kind !== 'qvarid') fail('레코드 필드 이름이 필요합니다.')
      next()
      let value
      if (is('=')) { next(); value = expression() } else value = { k: 'var', name: f.name, span: span(f) } // NamedFieldPuns
      fields.push({ name: f.name, value, span: span(f, value) })
      if (!is(',')) break
      next()
    }
    const end = expect('}', '}')
    return e.k === 'con' ? { k: 'record', con: e, fields, span: span(e, end) } : { k: 'update', e, fields, span: span(e, end) }
  }
  function aexp() {
    const t = tok()
    if (t.kind === 'varid' || t.kind === 'qvarid') {
      next()
      if (is('@') && tokens[pos - 1].end === real().start) { // an as-pattern, allowed where a pattern is parsed as an expression
        next()
        const p = aexp()
        return { k: 'as', name: t.name, pat: p, span: span(t, p) }
      }
      return { k: 'var', name: t.name, qual: t.qual, span: span(t) }
    }
    if (t.kind === 'conid' || t.kind === 'qconid') { next(); return { k: 'con', name: t.name, qual: t.qual, span: span(t) } }
    if (t.kind === '_') { next(); return { k: 'wild', span: span(t) } }
    if (t.kind === 'integer' || t.kind === 'float' || t.kind === 'char' || t.kind === 'string') {
      next()
      return { k: 'lit', lit: { type: t.kind === 'integer' ? 'int' : t.kind === 'float' ? 'frac' : t.kind, value: t.value, text: t.text }, span: span(t) }
    }
    if (t.kind === 'varsym' && t.text === '~') { next(); const p = aexp(); return { k: 'lazy', pat: p, span: span(t, p) } }
    if (t.kind === 'varsym' && t.text === '!') { next(); const p = aexp(); return { k: 'bang', pat: p, span: span(t, p) } }
    if (t.kind === '(') return nested(parenthesized)
    if (t.kind === '[') return nested(bracketed)
    fail(`식이 필요합니다. 현재: ${describe(t)}`)
  }
  function parenthesized() {
    const open = next()
    if (is(')')) return { k: 'con', name: '()', span: span(open, next()) }
    if (is(',')) { // (,) (,,) …
      let n = 1
      while (is(',')) { next(); n++ }
      return { k: 'con', name: `(${','.repeat(n - 1)})`, span: span(open, expect(')', ')')) }
    }
    // (op) and right sections (op e); `(- e)` is negation, not a section.
    if (isOp() && !(is('varsym') && tok().text === '-')) {
      const op = operator()
      if (is(')')) return { k: op.con ? 'con' : 'var', name: op.name, qual: op.qual, operator: true, span: span(open, next()) }
      const e = expression()
      return { k: 'rsection', op, e, span: span(open, expect(')', ')')) }
    }
    if (is('varsym') && tok().text === '-' && tokens[pos + 1]?.kind === ')') { next(); return { k: 'var', name: '-', operator: true, span: span(open, next()) } }
    // A left section (e op): an infix expression followed by an operator and ')'.
    const items = []
    const first = tok()
    for (;;) {
      if (is('varsym') && tok().text === '-') { const n = next(); items.push({ neg: true, span: span(n) }) }
      items.push(lexp())
      if (!isOp()) break
      const op = operator()
      if (is(')')) {
        const e = items.length === 1 ? items[0] : { k: 'infix', items, span: span(first, items[items.length - 1]) }
        return { k: 'lsection', e, op, span: span(open, next()) }
      }
      items.push({ op })
    }
    let e = items.length === 1 ? items[0] : { k: 'infix', items, span: span(first, items[items.length - 1]) }
    if (is('::')) { next(); const ty = qualType(); e = { k: 'sig', e, type: ty, span: span(e, ty) } }
    if (is(',')) {
      const elems = [e]
      while (is(',')) { next(); elems.push(expression()) }
      return { k: 'tuple', items: elems, span: span(open, expect(')', ')')) }
    }
    const close = expect(')', ')')
    return { k: 'paren', e, span: span(open, close) }
  }
  function bracketed() {
    const open = next()
    if (is(']')) return { k: 'con', name: '[]', span: span(open, next()) }
    const first = expression()
    if (is('..')) {
      next()
      if (is(']')) return { k: 'range', from: first, span: span(open, next()) }
      const to = expression()
      return { k: 'range', from: first, to, span: span(open, expect(']', ']')) }
    }
    if (is('|')) {
      next()
      const quals = []
      for (;;) {
        quals.push(qualifier())
        if (!is(',')) break
        next()
      }
      return { k: 'comp', e: first, quals, span: span(open, expect(']', ']')) }
    }
    const items = [first]
    if (is(',')) {
      next()
      const second = expression()
      if (is('..')) {
        next()
        if (is(']')) return { k: 'range', from: first, then: second, span: span(open, next()) }
        const to = expression()
        return { k: 'range', from: first, then: second, to, span: span(open, expect(']', ']')) }
      }
      items.push(second)
      while (is(',')) { next(); items.push(expression()) }
    }
    return { k: 'list', items, span: span(open, expect(']', ']')) }
  }
  /** A list-comprehension qualifier or a guard: `p <- e`, `let decls`, or a Bool. */
  function qualifier() {
    if (is('let')) {
      const t = next()
      const decls = block(decl)
      if (is('in')) { // `let … in e` as a boolean guard
        next()
        const body = expression()
        return { k: 'guard', e: { k: 'let', decls, body, span: span(t, body) } }
      }
      return { k: 'let', decls, span: { start: t.start, end: lastEnd() } }
    }
    const save = saveState()
    if (startsPattern()) {
      try {
        const p = pattern()
        if (is('<-')) { next(); const e = expression(); return { k: 'bind', pat: p, e, span: span(p, e) } }
      } catch (error) { if (!(error instanceof SourceError)) throw error }
      restoreState(save)
    }
    const e = expression()
    return { k: 'guard', e, span: e.span }
  }
  const saveState = () => ({ pos, layout: [...layout], semiConsumedAt })
  function restoreState(s) { pos = s.pos; layout.length = 0; layout.push(...s.layout); semiConsumedAt = s.semiConsumedAt }

  function statement() {
    if (is('let')) {
      const save = saveState()
      const t = next()
      const decls = block(decl)
      if (is('in')) { restoreState(save); const e = expression(); return { k: 'expr', e, span: e.span } }
      return { k: 'let', decls, span: { start: t.start, end: lastEnd() } }
    }
    const q = qualifier()
    return q.k === 'guard' ? { k: 'expr', e: q.e, span: q.e.span } : q
  }
  function alternative() {
    const p = pattern()
    const rhs = rightHandSide('->')
    return { pat: p, rhs, span: { start: p.span.start, end: lastEnd() } }
  }
  /** `= e` / `-> e`, or guarded alternatives, then an optional `where`. */
  function rightHandSide(sep) {
    let body = null
    const guards = []
    if (is('|')) {
      while (is('|')) {
        const bar = next()
        const conds = []
        for (;;) {
          conds.push(qualifier())
          if (!is(',')) break
          next()
        }
        expect(sep, sep)
        const e = expression()
        guards.push({ conds, body: e, span: span(bar, e) })
        if (is(';') && tok().virtual && real().kind === '|') next()
      }
    } else {
      if (!is(sep)) fail(`${sep}가 필요합니다. 현재: ${describe(tok())}`)
      next()
      body = expression()
    }
    let wheres = []
    if (is(';') && tok().virtual && real().kind === 'where') next()
    if (is('where')) { next(); wheres = block(decl) }
    return { body, guards, wheres }
  }

  // ---- Patterns (parsed as expressions, then checked) ----------------------
  const startsPattern = () => ATOM_START.has(tok().kind) || (is('varsym') && ['~', '!', '-'].includes(tok().text))
  function apat() { return toPattern(aexp()) }
  function pattern() {
    const items = []
    const start = tok()
    for (;;) {
      if (is('varsym') && tok().text === '-') { const t = next(); items.push({ neg: true, span: span(t) }) }
      items.push(fexp())
      if (!(isOp() && (is(':') || is('consym') || is('qconsym') || (is('`') && /^[A-Z]/.test(tokens[pos + 1]?.text || ''))))) break
      items.push({ op: operator() })
    }
    const e = items.length === 1 ? items[0] : { k: 'infix', items, span: span(start, items[items.length - 1]) }
    return toPattern(e)
  }
  function toPattern(e) {
    const bad = (what) => fail(`${what}은(는) 패턴에 쓸 수 없습니다.`, { start: e.span.start, end: e.span.end })
    switch (e.k) {
      case 'var': if (e.qual) bad('모듈 한정 이름'); return { k: 'pvar', name: e.name, span: e.span }
      case 'wild': return { k: 'pwild', span: e.span }
      case 'lit': return { k: 'plit', lit: e.lit, span: e.span }
      case 'as': return { k: 'pas', name: e.name, pat: toPattern(e.pat), span: e.span }
      case 'lazy': return { k: 'plazy', pat: toPattern(e.pat), span: e.span }
      case 'bang': return { k: 'pbang', pat: toPattern(e.pat), span: e.span }
      case 'paren': return { ...toPattern(e.e), span: e.span }
      case 'con': return { k: 'pcon', name: e.name, qual: e.qual, args: [], span: e.span }
      case 'tuple': return { k: 'ptuple', items: e.items.map(toPattern), span: e.span }
      case 'list': return { k: 'plist', items: e.items.map(toPattern), span: e.span }
      case 'record': return { k: 'prec', con: e.con, fields: e.fields.map((f) => ({ name: f.name, pat: toPattern(f.value), span: f.span })), span: e.span }
      case 'app': {
        const args = []
        let h = e
        while (h.k === 'app') { args.unshift(h.arg); h = h.fn }
        if (h.k === 'paren') h = h.e
        if (h.k !== 'con') bad('함수 적용')
        return { k: 'pcon', name: h.name, qual: h.qual, args: args.map(toPattern), span: e.span }
      }
      case 'infix': {
        const items = e.items.map((it) => (it.op ? it : it.neg ? it : toPattern(it)))
        // `-5` is a negative literal pattern.
        const out = []
        for (let i = 0; i < items.length; i++) {
          if (items[i].neg) {
            const lit = items[i + 1]
            if (lit?.k !== 'plit' || !['int', 'frac'].includes(lit.lit.type)) bad('음수 부호')
            out.push({ k: 'plit', lit: { ...lit.lit, negative: true }, span: span(items[i], lit) }); i++
          } else {
            if (items[i].op && !items[i].op.con) bad(`연산자 ${items[i].op.name}`)
            out.push(items[i])
          }
        }
        return out.length === 1 ? out[0] : { k: 'pinfix', items: out, span: e.span }
      }
      default: bad('이 식')
    }
  }

  // ---- Declarations -----------------------------------------------------------
  function decl() {
    const t = tok()
    if (t.kind === 'infix' || t.kind === 'infixl' || t.kind === 'infixr') {
      next()
      let prec = 9
      if (is('integer')) prec = Number(next().value)
      const ops = []
      for (;;) {
        const o = tok()
        if (o.kind === '`') { const op = operator(); ops.push({ name: op.name, span: op.span }) }
        else if (['varsym', 'consym', ':'].includes(o.kind)) { next(); ops.push({ name: o.name ?? o.text, span: span(o) }) }
        else fail('고정성 선언에는 연산자가 필요합니다.')
        if (!is(',')) break
        next()
      }
      return { k: 'fixity', assoc: t.kind === 'infixl' ? 'l' : t.kind === 'infixr' ? 'r' : 'n', prec, ops, span: { start: t.start, end: lastEnd() } }
    }
    // A signature: vars :: type
    if (t.kind === 'varid' || (t.kind === '(' && ['varsym', 'consym', ':'].includes(tokens[pos + 1]?.kind) && tokens[pos + 2]?.kind === ')')) {
      const save = saveState()
      const names = [varName()]
      while (is(',')) { next(); names.push(varName()) }
      if (is('::')) {
        next()
        const ty = qualType()
        return { k: 'sig', names, type: ty, span: span(names[0], ty) }
      }
      restoreState(save)
    }
    // A binding: parse the left side as an expression, then decide.
    const lhs = infixExpression()
    const rhs = rightHandSide('=')
    const whole = { start: lhs.span.start, end: lastEnd() }
    return bindingFrom(lhs, rhs, whole)
  }
  function bindingFrom(lhs, rhs, whole) {
    const head = (e) => { const args = []; while (e.k === 'app') { args.unshift(e.arg); e = e.fn } return { h: e, args } }
    if (lhs.k === 'var' && !lhs.qual) return { k: 'fun', name: lhs.name, nameSpan: lhs.span, pats: [], rhs, span: whole }
    if (lhs.k === 'app') {
      const { h, args } = head(lhs)
      if (h.k === 'var' && !h.qual) return { k: 'fun', name: h.name, nameSpan: h.span, pats: args.map(toPattern), rhs, span: whole }
      if (h.k === 'paren' && h.e.k === 'infix') { // (x <+> y) z = …
        const inner = h.e
        const ops = inner.items.filter((it) => it.op && !it.op.con)
        if (ops.length === 1 && inner.items.length === 3) return { k: 'fun', name: ops[0].op.name, nameSpan: ops[0].op.span, pats: [toPattern(inner.items[0]), toPattern(inner.items[2]), ...args.map(toPattern)], rhs, span: whole }
      }
    }
    if (lhs.k === 'infix') {
      const ops = lhs.items.filter((it) => it.op && !it.op.con)
      if (ops.length === 1) {
        const at = lhs.items.indexOf(ops[0])
        const side = (items) => (items.length === 1 ? items[0] : { k: 'infix', items, span: span(items[0], items[items.length - 1]) })
        return { k: 'fun', name: ops[0].op.name, nameSpan: ops[0].op.span, infix: true, pats: [toPattern(side(lhs.items.slice(0, at))), toPattern(side(lhs.items.slice(at + 1)))], rhs, span: whole }
      }
    }
    if (lhs.k === 'paren' && lhs.e.k === 'var') return { k: 'fun', name: lhs.e.name, nameSpan: lhs.e.span, pats: [], rhs, span: whole }
    return { k: 'pat', pat: toPattern(lhs), rhs, span: whole }
  }

  function constructors() {
    const cons = []
    for (;;) {
      const t = tok()
      if (t.kind === 'conid') {
        next()
        const name = { name: t.text, span: span(t) }
        if (is('{') && !tok().virtual) {
          next()
          const fields = []
          if (!is('}')) for (;;) {
            const names = [varName()]
            while (is(',')) { next(); names.push(varName()) }
            expect('::', '::')
            const ft = type()
            for (const n of names) fields.push({ name: n.name, type: ft, span: n.span })
            if (!is(',')) break
            next()
          }
          expect('}', '}')
          cons.push({ ...name, record: true, fields })
        } else {
          const fields = []
          while (typeStarts()) fields.push({ name: null, type: typeAtom() })
          if (is('consym') || (is('`') && /^[A-Z]/.test(tokens[pos + 1]?.text || ''))) { // infix constructor: A :+: B
            const op = operator()
            const right = btype()
            const left = fields.length === 1 ? fields[0].type : fields.reduce((acc, f) => ({ k: 'tapp', fn: acc, arg: f.type, span: span(acc, f.type) }), { k: 'tcon', name: t.text, span: span(t) })
            cons.push({ name: op.name, span: op.span, record: false, infix: true, fields: [{ name: null, type: left }, { name: null, type: right }] })
          } else cons.push({ ...name, record: false, fields })
        }
      } else if (t.kind === '(' && tokens[pos + 1]?.kind === 'consym') {
        const n = varName()
        const fields = []
        while (typeStarts()) fields.push({ name: null, type: typeAtom() })
        cons.push({ name: n.name, span: n.span, record: false, fields })
      } else {
        // a :+: b with a type-variable or parenthesized left operand
        const left = btype()
        if (!(is('consym') || is('`'))) fail('데이터 생성자(대문자 이름)가 필요합니다.')
        const op = operator()
        const right = btype()
        cons.push({ name: op.name, span: op.span, record: false, infix: true, fields: [{ name: null, type: left }, { name: null, type: right }] })
      }
      if (!is('|')) break
      next()
    }
    return cons
  }
  function derivingClauses() {
    const classes = []
    while (is('deriving')) {
      next()
      if (is('varid') && ['stock', 'anyclass', 'newtype'].includes(tok().text)) next()
      if (is('(')) {
        next()
        if (!is(')')) for (;;) {
          const c = tok()
          if (c.kind !== 'conid' && c.kind !== 'qconid') fail('deriving 에는 클래스 이름이 필요합니다.')
          next()
          classes.push({ name: c.name, span: span(c) })
          if (!is(',')) break
          next()
        }
        expect(')', ')')
      } else {
        const c = tok()
        if (c.kind !== 'conid' && c.kind !== 'qconid') fail('deriving 에는 클래스 이름이 필요합니다.')
        next()
        classes.push({ name: c.name, span: span(c) })
      }
    }
    return classes
  }
  function typeHead() {
    const name = tok()
    if (name.kind !== 'conid') fail('타입 이름(대문자로 시작)이 필요합니다.')
    next()
    const params = []
    while (is('varid')) { const v = next(); params.push({ name: v.text, span: span(v) }) }
    return { name: name.text, nameSpan: span(name), params }
  }
  function topDecl() {
    const t = tok()
    if (t.kind === 'data' || t.kind === 'newtype') {
      next()
      if (is('varid') && tok().text === 'family') fail('type family 는 지원하지 않습니다.')
      const save = saveState()
      try { const ctx = type(); if (is('=>')) { next(); toContext(ctx) } else restoreState(save) } catch (error) { if (!(error instanceof SourceError)) throw error; restoreState(save) }
      const head = typeHead()
      let cons = []
      if (is('=')) { next(); cons = constructors() }
      if (is(';') && tok().virtual && real().kind === 'deriving') next()
      const deriving = derivingClauses()
      if (t.kind === 'newtype' && (cons.length !== 1 || cons[0].fields.length !== 1)) fail('newtype 은 필드 하나인 생성자 하나만 가질 수 있습니다.', t)
      return { k: 'data', newtype: t.kind === 'newtype', ...head, cons, deriving, span: { start: t.start, end: lastEnd() } }
    }
    if (t.kind === 'type') {
      next()
      if (is('varid') && ['family', 'instance'].includes(tok().text)) fail(`type ${tok().text} 는 지원하지 않습니다.`)
      const head = typeHead()
      expect('=', '=')
      const body = type()
      return { k: 'type', ...head, type: body, span: { start: t.start, end: lastEnd() } }
    }
    if (t.kind === 'class') {
      next()
      const q = qualType()
      const head = q.type
      if (head.k !== 'tapp' || head.fn.k !== 'tcon' || head.arg.k !== 'tvar') fail('class 선언은 class C a where … 형태(타입 변수 하나)로 작성하세요.', t)
      let decls = []
      if (is('where')) { next(); decls = block(decl) }
      return { k: 'class', ctx: q.ctx, name: head.fn.name, nameSpan: head.fn.span, param: head.arg.name, decls, span: { start: t.start, end: lastEnd() } }
    }
    if (t.kind === 'instance') {
      next()
      const q = qualType()
      let h = q.type
      if (h.k !== 'tapp') fail('instance 선언은 instance C T where … 형태로 작성하세요.', t)
      const cls = h.fn
      if (cls.k !== 'tcon') fail('instance 의 클래스 이름이 필요합니다.', t)
      let decls = []
      if (is('where')) { next(); decls = block(decl) }
      return { k: 'instance', ctx: q.ctx, cls: cls.name, clsSpan: cls.span, head: h.arg, decls, span: { start: t.start, end: lastEnd() } }
    }
    if (t.kind === 'default') fail('default 선언은 지원하지 않습니다.')
    if (t.kind === 'foreign') fail('foreign 선언은 지원하지 않습니다.')
    if (t.kind === 'import') fail('import 는 모듈 맨 앞(다른 선언보다 먼저)에 작성하세요.')
    if (t.kind === 'module') fail('module 선언은 파일 맨 앞에 한 번만 작성하세요.')
    return decl()
  }
  function importItems() {
    expect('(', '(')
    const items = []
    while (!is(')')) {
      const t = tok()
      if (t.kind === 'varid') { next(); items.push({ name: t.text, span: span(t) }) }
      else if (t.kind === '(') { const n = varName(); items.push({ name: n.name, span: n.span }) }
      else if (t.kind === 'conid') {
        next()
        const item = { name: t.text, span: span(t), type: true, subs: [] }
        if (is('(')) {
          next()
          while (!is(')')) {
            if (is('..')) { next(); item.all = true }
            else if (is('varid') || is('conid')) item.subs.push(next().text)
            else if (is('(')) item.subs.push(varName().name)
            else fail('import 목록 항목을 해석할 수 없습니다.')
            if (is(',')) next()
          }
          next()
        }
        items.push(item)
      } else if (t.kind === 'module') { next(); const m = moduleName(); items.push({ module: m.name, span: m.span }) }
      else if (t.kind === 'type') { next(); continue }
      else fail('import/export 목록 항목을 해석할 수 없습니다.')
      if (!is(',')) break
      next()
    }
    expect(')', ')')
    return items
  }

  // ---- Module --------------------------------------------------------------
  let module = null
  if (is('module')) {
    const t = next()
    const m = moduleName()
    const exports = is('(') ? importItems() : null
    expect('where', 'where')
    module = { name: m.name, span: m.span, exports, keywordSpan: span(t) }
  }
  const imports = [], decls = []
  const body = block(() => {
    if (is('import')) {
      const t = next()
      let qualified = false
      if (isVar('qualified')) { next(); qualified = true }
      const m = moduleName()
      let alias = null, hiding = false, items = null
      if (isVar('qualified')) { next(); qualified = true }
      if (isVar('as')) { next(); alias = moduleName().name }
      if (isVar('hiding')) { next(); hiding = true }
      if (is('(')) items = importItems()
      const entry = { k: 'import', name: m.name, span: { start: t.start, end: lastEnd() }, nameSpan: m.span, qualified, alias, hiding, items }
      if (decls.length) fail('import 는 다른 선언보다 먼저 작성하세요.', t)
      imports.push(entry)
      return entry
    }
    const d = topDecl()
    decls.push(d)
    return d
  })
  void body
  if (!is('eof')) {
    const t = real()
    fail(t.kind === '}' ? '여는 { 없이 } 가 나왔습니다.' : `해석할 수 없는 구문입니다: ${describe(t)} (들여쓰기를 확인하세요)`, t)
  }
  return { source, module, imports, decls }
}
