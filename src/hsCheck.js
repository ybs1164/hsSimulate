// Haskell source code → a typed core program (the front end's middle):
//
//   1. scope: modules, imports (the standard ones from hsPrelude.js, the
//      program's own files), export lists, and GHC's ambiguity rule — a
//      top-level name that the Prelude also exports can't be used unqualified;
//   2. declarations: data/newtype (declared to the engine, typeDecls.js),
//      type synonyms, classes and instances (classDecls.js formats), fixities;
//   3. desugaring into a small core: λ, application, let (recursive), match
//      (ordered rows of patterns; a row whose guards all fail falls through),
//      literals and references — do, list comprehensions, sections, records,
//      where/guards, ranges, operators (resolved by fixity) all become these;
//   4. type inference: Hindley–Milner with type classes (the engine's
//      classEnv: instances, entailment, defaulting), binding groups by
//      dependency, signatures checked with rigid variables, the
//      monomorphism restriction, and Haskell's defaulting.
//
// The result is lowered to the app's node graphs by hsLower.js.
import { SourceError, locateSourceError } from './sourceError.js'
import { parseHaskell } from './hsParser.js'
import { PRELUDE_FIXITIES, PRELUDE_SOURCE, STANDARD_MODULES, moduleExports, MODULE_TYPES } from './hsPrelude.js'
import { builtinSchemes } from './builtinSchemes.js'
import { applySubst, freshVar, ftv, instantiate, pred, scheme, tapp, tcon, tfun, tlist, tvar, unify, constructorArity } from './typeSystem.js'
import { ContextError, entails, isClass, pickDefault, reduce, withDynamicClasses, withDynamicInstances } from './prelude.js'
import { canonicalClass, classLabel } from './classGroups.js'
import { declareTypes, derivedDefinitions, derivedInstances, DeclError } from './typeDecls.js'
import { classEnvironment, classMethodDefinitions, declareClasses } from './classDecls.js'
import { CLASS_METHODS } from './classMethods.js'

export const PRELUDE_FILE = { id: 'hs:prelude', name: 'Prelude.hs', source: PRELUDE_SOURCE }
const Int = tcon('Int'), Bool = tcon('Bool'), Char = tcon('Char'), Unit = tcon('()')
const StringT = tlist(Char)
const IO = (t) => tapp(tcon('IO'), t)
const tupleCon = (n) => `(${','.repeat(n - 1)})`
const tupleType = (ts) => ts.reduce((acc, t) => tapp(acc, t), tcon(tupleCon(ts.length)))
const fnType = (args, result) => args.reduceRight((acc, t) => tfun(t, acc), result)

// The builtin classes' Haskell method names → the engine's method keys.
const BUILTIN_METHOD_KEYS = {
  Eq: { '==': 'eq', '/=': 'neq' },
  Ord: { compare: 'compare', '<=': 'le', '<': 'lt', '>=': 'geq', '>': 'gt', max: 'max', min: 'min' },
  Show: { show: 'show' },
  Semigroup: { '<>': 'mappend' },
  Monoid: { mempty: 'mempty' },
  Functor: { fmap: 'fmap' },
  Applicative: { pure: 'pure', '<*>': 'ap' },
  Monad: { '>>=': 'bind' },
  Foldable: { foldMap: 'foldMap' },
  Traversable: { traverse: 'traverse' },
}
// Haskell's Num, spread over the engine's numeric chain (numericClasses.js):
// each method → [the engine class that keeps it, its key there].
const NUM_METHODS = { '+': ['AddSemigroup', 'plus'], '*': ['MulSemigroup', 'times'], negate: ['AddGroup', 'negate'], '-': ['AddGroup', 'minus'], fromInteger: ['Semiring', 'fromInteger'], abs: ['Ring', 'abs'], signum: ['Ring', 'signum'] }
const NUM_CLASSES = ['AddSemigroup', 'AddMonoid', 'AddCommutativeMonoid', 'AddGroup', 'AddAbelianGroup', 'MulSemigroup', 'MulMonoid', 'Semiring', 'Ring']
const IGNORED_METHODS = { Monad: ['return', '>>'], Applicative: ['*>'], Functor: ['<$'], Monoid: ['mconcat'] }
// The engine's own types that Haskell's Prelude doesn't have: a program may declare its own
// type by that name (`data Color = …`); it's kept as `Color'` inside and shown as written.
const INTERNAL_TYPES = new Set(['Color', 'Picture', 'Widget', 'Sub', 'Program', 'Sum', 'Product', 'Min', 'Max', 'First', 'Last', 'Any', 'All', 'Endo', 'State', 'StdGen', 'Handle', 'BufferMode', 'Natural'])
const renamedTypes = new Set()
const TYPE_NAMES = new Set(['Int', 'Integer', 'Word', 'Natural', 'Float', 'Double', 'Rational', 'Bool', 'Char', 'Ordering', 'IO', 'Maybe', 'Either', 'StdGen', 'Handle', 'BufferMode', 'Color', 'Picture', 'Widget', 'Sub', 'Program'])

// ---- Pretty types (Haskell syntax, Haskell class names) ----------------------
export function namer() {
  const names = new Map()
  return (id) => {
    if (!names.has(id)) {
      const n = names.size
      names.set(id, n < 26 ? String.fromCharCode(97 + n) : `t${n}`)
    }
    return names.get(id)
  }
}
export function showHsType(t, name = namer()) {
  const go = (t, prec) => {
    if (t.kind === 'var') return name(t.id)
    if (t.kind === 'con') return t.name.startsWith('!') ? t.name.slice(1).replace(/#\d+$/, '') : t.name === 'List' ? '[]' : renamedTypes.has(t.name) ? t.name.slice(0, -1) : t.name
    if (t.kind === 'fun') { const s = `${go(t.from, 1)} -> ${go(t.to, 0)}`; return prec > 0 ? `(${s})` : s }
    const args = []
    let h = t
    while (h.kind === 'app') { args.unshift(h.arg); h = h.fn }
    if (h.kind === 'con' && h.name === 'List' && args.length === 1) return args[0].kind === 'con' && args[0].name === 'Char' ? 'String' : `[${go(args[0], 0)}]`
    if (h.kind === 'con' && /^\(,+\)$/.test(h.name) && args.length === h.name.length - 1) return `(${args.map((a) => go(a, 0)).join(', ')})`
    const s = [go(h, 2), ...args.map((a) => go(a, 2))].join(' ')
    return prec > 1 ? `(${s})` : s
  }
  return go(t, 0)
}
export function showHsScheme(preds, t, name = namer()) {
  const body = showHsType(t, name)
  if (!preds.length) return body
  const parts = preds.map((p) => `${classLabel(p.cls)} ${showHsType(p.type, name)}`)
  return `${parts.length > 1 ? `(${parts.join(', ')})` : parts[0]} => ${body}`
}
/** A type as declaration text for the engine's parsers (typeDecls.parseSignature): engine class names. */
function typeText(t) {
  const go = (t, prec) => {
    if (t.kind === 'var') return t.id
    if (t.kind === 'con') return t.name === 'List' ? '[]' : t.name
    if (t.kind === 'fun') { const s = `${go(t.from, 1)} -> ${go(t.to, 0)}`; return prec > 0 ? `(${s})` : s }
    const args = []
    let h = t
    while (h.kind === 'app') { args.unshift(h.arg); h = h.fn }
    if (h.kind === 'con' && h.name === 'List' && args.length === 1) return `[${go(args[0], 0)}]`
    if (h.kind === 'con' && h.name === '(,)' && args.length === 2) return `(${go(args[0], 0)}, ${go(args[1], 0)})`
    const s = [go(h, 2), ...args.map((a) => go(a, 2))].join(' ')
    return prec > 1 ? `(${s})` : s
  }
  return go(t, 0)
}

/** Haskell's Integral has Enum as a superclass (the engine's EuclideanRing doesn't): a signature's Integral a brings Enum a. */
function withEnum(preds) {
  const out = [...preds]
  for (const p of preds) if (p.cls === 'EuclideanRing' && !out.some((q) => q.cls === 'Enum' && JSON.stringify(q.type) === JSON.stringify(p.type))) out.push(pred('Enum', p.type))
  return out
}

// ---- Fixity resolution (Haskell Report §10.6) -------------------------------
function resolveInfix(items, fixityOf, fail) {
  let i = 0
  const opInfo = (op) => fixityOf(op.name) || ['l', 9]
  function parseNeg(prec1, fix1) {
    const t = items[i]
    if (t.neg) {
      if (prec1 >= 6) fail('음수 부호(-)를 이 연산자 바로 뒤에 쓸 수 없습니다. 괄호로 감싸세요.', t.span)
      i++
      const r = parseNeg(6, 'l')
      return parse1(prec1, fix1, { k: 'neg', e: r, span: { start: t.span.start, end: r.span.end } })
    }
    i++
    return parse1(prec1, fix1, t)
  }
  function parse1(prec1, fix1, e1) {
    for (;;) {
      const t = items[i]
      if (!t) return e1
      const [fix2, prec2] = opInfo(t.op)
      if (prec1 === prec2 && (fix1 !== fix2 || fix1 === 'n')) fail(`연산자 ${t.op.name}의 결합 방향을 정할 수 없습니다 (우선순위가 같은 비결합 연산자). 괄호를 쓰세요.`, t.op.span)
      if (prec1 > prec2 || (prec1 === prec2 && fix1 === 'l')) return e1
      i++
      const r = parseNeg(prec2, fix2)
      e1 = { k: 'binop', op: t.op, left: e1, right: r, span: { start: e1.span.start, end: r.span.end } }
    }
  }
  return parseNeg(-1, 'n')
}

// ---- Core --------------------------------------------------------------------
let localSerial = 0
const newLocal = (name, span, sourceKind) => ({ id: `v${++localSerial}`, name, span, sourceKind })
const C = {
  lit: (lit, span) => ({ c: 'lit', lit, span }),
  local: (v, span, nameSpan) => ({ c: 'local', v, span, nameSpan }),
  ref: (ref, span, nameSpan) => ({ c: 'ref', ref, span, nameSpan }),
  app: (fn, arg, span) => ({ c: 'app', fn, arg, span: span || { start: fn.span.start, end: arg.span.end } }),
  lam: (params, body, span) => ({ c: 'lam', params, body, span }),
  let: (binds, body, span) => ({ c: 'let', binds, body, span }),
  match: (scruts, rows, label, span, transparent = false) => ({ c: 'match', scruts, rows, label, span, transparent }),
  fall: (span) => ({ c: 'fall', span }),
  if: (cond, then, els, span) => ({ c: 'if', cond, then, else: els, span }),
  list: (items, span) => ({ c: 'list', items, span }),
  ann: (e, sig, span) => ({ c: 'ann', e, sig, span }),
  rsection: (op, arg, span) => ({ c: 'rsection', op, arg, span }),
}
const builtinRef = (id) => ({ kind: 'builtin', id, name: id })
const apps = (fn, args, span) => args.reduce((acc, a) => C.app(acc, a, span), fn)
const errorCall = (message, span) => C.app(C.ref(builtinRef('errorF'), span), C.lit({ type: 'string', value: message }, span), span)

// ---- The program ---------------------------------------------------------------
export function checkProgram(inputFiles, sourceAsts = null) {
  localSerial = 0
  const files = inputFiles.map((f) => ({ ...f }))
  const parsed = new Map()
  const failIn = (file, stage, message, span) => { throw locateSourceError(new SourceError(stage, message, file.source, span || { start: 0, end: 0 }), file.id === PRELUDE_FILE.id ? null : file) }
  for (const file of files) {
    try {
      const ast = sourceAsts ? sourceAsts.get(file.id) : parseHaskell(file.source)
      if (!ast) failIn(file, 'syntax', '이 파일의 구문 분석 결과가 없습니다.')
      parsed.set(file.id, ast)
    } catch (error) { throw locateSourceError(error, file) }
  }
  const prelude = parseHaskell(PRELUDE_SOURCE)
  const modules = new Map()
  for (const file of files) {
    const ast = parsed.get(file.id)
    const name = ast.module?.name || 'Main'
    if (STANDARD_MODULES.has(name)) failIn(file, 'support', `${name}은(는) 표준 모듈 이름입니다. 다른 모듈 이름을 쓰세요.`, ast.module.span)
    if (modules.has(name)) failIn(file, 'names', `모듈 ${name}이 중복됩니다. ${modules.get(name).file.name}과 모듈 이름을 구분하세요.`, ast.module?.span)
    modules.set(name, { name, file, ast })
  }
  const preludeModule = { name: 'Prelude', file: PRELUDE_FILE, ast: prelude, library: true }

  // Module dependency order (cycles rejected).
  const order = []
  const visiting = []
  const done = new Set()
  function visit(m) {
    if (done.has(m.name)) return
    visiting.push(m.name)
    for (const imp of m.ast.imports) {
      if (STANDARD_MODULES.has(imp.name)) continue
      const dep = modules.get(imp.name)
      if (!dep) failIn(m.file, 'dependency', `import ${imp.name}: 지원하는 표준 모듈이나 선택한 .hs 파일에 없는 모듈입니다.`, imp.nameSpan)
      if (visiting.includes(imp.name)) failIn(m.file, 'dependency', `순환 import는 지원하지 않습니다. ${[...visiting, imp.name].join(' → ')}`, imp.nameSpan)
      visit(dep)
    }
    visiting.pop()
    done.add(m.name)
    order.push(m)
  }
  for (const m of modules.values()) visit(m)

  // ---- Type declarations (all modules share one namespace) ---------------------
  const synonyms = new Map()
  const dataDecls = []
  const classDecls = []
  const instanceDecls = []
  for (const m of [preludeModule, ...order]) {
    for (const d of m.ast.decls) {
      const where = (msg, span) => failIn(m.file, 'names', msg, span || d.nameSpan || d.span)
      if (d.k === 'type' || d.k === 'data' || d.k === 'class') {
        if (synonyms.has(d.name) || dataDecls.some((x) => x.d.name === d.name) || classDecls.some((x) => x.d.name === d.name)) where(`${d.name}이(가) 중복 선언되었습니다.`)
        if (d.k !== 'class' && !INTERNAL_TYPES.has(d.name) && (TYPE_NAMES.has(d.name) || constructorArity[d.name] !== undefined)) where(`${d.name}은(는) Prelude 타입 이름입니다. 다른 이름을 쓰세요.`)
      }
      if (d.k === 'type') synonyms.set(d.name, { params: d.params.map((p) => p.name), type: d.type, module: m })
      if (d.k === 'data') dataDecls.push({ d, module: m })
      if (d.k === 'class') classDecls.push({ d, module: m })
      if (d.k === 'instance') instanceDecls.push({ d, module: m })
    }
  }
  renamedTypes.clear()
  for (const { d } of dataDecls) {
    d.internal = INTERNAL_TYPES.has(d.name) ? `${d.name}'` : d.name
    if (d.internal !== d.name) renamedTypes.add(d.internal)
  }
  const internalOf = new Map(dataDecls.map(({ d }) => [d.name, d.internal]))
  const userTypeArity = new Map(dataDecls.map(({ d }) => [d.internal, d.params.length]))
  const classNames = new Set(classDecls.map(({ d }) => d.name))

  /** A syntax type → Type. `vars`: type-variable handling: 'free' (any lowercase is a variable). */
  function toType(t, file, opts = {}) {
    const bad = (msg) => failIn(file, 'types', msg, t.span)
    const args = []
    let h = t
    while (h.k === 'tapp') { args.unshift(h.arg); h = h.fn }
    if (h.k === 'tfun' && args.length) bad('함수 타입에는 타입 인자를 적용할 수 없습니다.')
    if (h.k === 'tfun') return tfun(toType(h.from, file, opts), toType(h.to, file, opts))
    if (h.k === 'tlist') return applyArgs(tlist(toType(h.elem, file, opts)))
    if (h.k === 'ttuple') { if (h.items.length > 7) bad('튜플은 원소 7개까지 지원합니다.'); return applyArgs(tupleType(h.items.map((x) => toType(x, file, opts)))) }
    if (h.k === 'tvar') { if (opts.vars) opts.vars.add(h.name); return applyArgs(tvar(h.name)) }
    const name = h.name
    if (synonyms.has(name)) {
      const syn = synonyms.get(name)
      if (args.length < syn.params.length) bad(`타입 동의어 ${name}에는 인자 ${syn.params.length}개가 필요합니다.`)
      const body = toType(syn.type, syn.module.file, {})
      const s = new Map(syn.params.map((p, i) => [p, toType(args[i], file, opts)]))
      const subst = (u) => (u.kind === 'var' ? s.get(u.id) ?? u : u.kind === 'fun' ? tfun(subst(u.from), subst(u.to)) : u.kind === 'app' ? tapp(subst(u.fn), subst(u.arg)) : u)
      return args.slice(syn.params.length).reduce((acc, a) => tapp(acc, toType(a, file, opts)), subst(body))
    }
    let con
    if (name === 'String') { if (args.length) bad('String에는 타입 인자를 줄 수 없습니다.'); return StringT }
    if (name === '[]') con = tcon('List')
    else if (name === '()' || /^\(,+\)$/.test(name) || name === '->') con = tcon(name === '->' ? '->' : name)
    else if (internalOf.has(name)) con = tcon(internalOf.get(name))
    else if (TYPE_NAMES.has(name) || constructorArity[name] !== undefined) con = tcon(name)
    else bad(`알 수 없는 타입 ${name}입니다.`)
    const arity = name === '[]' ? 1 : /^\(,+\)$/.test(name) ? name.length - 1 : userTypeArity.get(internalOf.get(name)) ?? constructorArity[name] ?? 0
    if (args.length > arity) bad(`${name}에 타입 인자가 너무 많습니다 (${arity}개를 받습니다).`)
    function applyArgs(base) { return args.reduce((acc, a) => tapp(acc, toType(a, file, opts)), base) }
    return applyArgs(con)
  }
  function toContext(ctx, file) {
    return ctx.map((c) => {
      const cls = canonicalClass(c.cls)
      if (!isClass(cls) && !classNames.has(cls)) failIn(file, 'types', `알 수 없는 클래스 ${c.cls}입니다.`, c.span)
      return pred(cls, toType(c.type, file))
    })
  }
  function sigScheme(qt, file) {
    const vars = new Set()
    const type = toType(qt.type, file, { vars })
    const preds = withEnum(toContext(qt.ctx, file))
    for (const p of preds) ftv(p.type).forEach((v) => vars.add(v))
    return scheme([...vars], preds, type)
  }

  // Data types → the engine's declarations.
  let types = {}
  const conInfo = new Map() // constructor name -> info
  const enumTypes = new Set()
  {
    const texts = []
    for (const { d, module } of dataDecls) {
      const fieldText = (f) => typeText(toType(f.type, module.file))
      const ctorText = (c) => {
        if (c.record) return `${c.name} { ${c.fields.map((f) => `${f.name} :: ${fieldText(f)}`).join(', ')} }`
        return [c.infix ? `(${c.name})` : c.name, ...c.fields.map((f) => `(${fieldText(f)})`)].join(' ')
      }
      const stock = []
      for (const cl of d.deriving) {
        const cls = cl.name
        if (['Eq', 'Ord', 'Show'].includes(cls)) stock.push(cls)
        else if (cls === 'Enum' || cls === 'Bounded') {
          if (!d.cons.length || d.cons.some((c) => c.fields.length)) failIn(module.file, 'support', `deriving ${cls}는 인자 없는 생성자만 있는 타입에서만 지원합니다.`, cl.span)
          enumTypes.add(d.internal)
        } else failIn(module.file, 'support', `deriving ${cls}는 지원하지 않습니다 (Eq, Ord, Show, Enum, Bounded 지원).`, cl.span)
      }
      for (const c of d.cons) if (conInfo.has(c.name) || ['Just', 'Nothing', 'Left', 'Right', 'True', 'False', 'LT', 'EQ', 'GT'].includes(c.name)) failIn(module.file, 'names', `생성자 ${c.name}이(가) 중복됩니다.`, c.span)
      const head = [d.internal, ...d.params.map((p) => p.name)].join(' ')
      const body = d.cons.length ? ` = ${d.cons.map(ctorText).join(' | ')}` : ''
      texts.push({ text: `${d.newtype ? 'newtype' : 'data'} ${head}${body}${stock.length ? ` deriving (${stock.join(', ')})` : ''}`, d, module })
      d.cons.forEach((c) => conInfo.set(c.name, { name: c.name }))
    }
    for (const { text, d, module } of texts) {
      try { types = declareTypes(types, text, { assumed: () => [] }) } catch (error) {
        if (error instanceof DeclError) failIn(module.file, 'types', `${d.name}: ${error.message}`, d.nameSpan)
        throw error
      }
    }
  }
  const derivedDefs = derivedDefinitions(types)
  const derivedById = new Map(derivedDefs.map((def) => [def.id, def]))
  for (const d of Object.values(types)) {
    d.constructors.forEach((c, ctorIndex) => {
      const def = derivedById.get(`type:${d.name}:${c.name}`)
      conInfo.set(c.name, { name: c.name, type: d.name, ctorIndex, arity: c.fields.length, fields: c.fields.map((f) => f.name), defId: def.id, scheme: def.scheme, record: !!c.record, siblings: d.constructors.map((x) => x.name) })
    })
  }
  const enumInstances = [...enumTypes].flatMap((name) => ['Enum', 'Bounded'].map((cls) => ({ cls, head: tcon(name), context: [], key: `${cls}@${name}`, how: 'prim' })))

  // ---- Globals ---------------------------------------------------------------------
  const globals = new Map() // key -> global
  const scopes = new Map() // module name -> Map(name -> [ref])
  const fixities = new Map() // module name -> Map(op -> [assoc, prec])
  const exportsOf = new Map() // module name -> Map(name -> ref)
  const addGlobal = (g) => { globals.set(g.key, g); return g }

  // Class declarations: methods, defaults.
  const engineClasses = {}
  const engineInstances = {}
  const classInfo = new Map()
  for (const { d, module } of classDecls) {
    const file = module.file
    const supers = toContext(d.ctx, file).map((p) => {
      if (p.type.kind !== 'var' || p.type.id !== d.param) failIn(file, 'types', '상위 클래스 제약은 클래스 변수에만 걸 수 있습니다.', d.span)
      return p.cls
    })
    const methods = []
    for (const sd of d.decls.filter((x) => x.k === 'sig')) {
      for (const n of sd.names) {
        const vars = new Set([d.param])
        const type = toType(sd.type.type, file, { vars })
        const extras = toContext(sd.type.ctx, file)
        methods.push({ name: n.name, type, extras, span: n.span, sigText: `${extras.length ? `${extras.length > 1 ? `(${extras.map((p) => `${p.cls} ${typeText(p.type)}`).join(', ')})` : `${extras[0].cls} ${typeText(extras[0].type)}`} => ` : ''}${typeText(type)}` })
      }
    }
    const info = { name: d.name, param: d.param, supers, methods, module, span: d.span }
    classInfo.set(d.name, info)
    for (const m of methods) {
      m.scheme = scheme([...new Set([d.param, ...ftv(m.type)])], [pred(d.name, tvar(d.param)), ...m.extras], m.type)
      m.id = `class:${d.name}:${m.name}`
    }
    engineClasses[d.name] = { name: d.name, param: d.param, supers, methods: methods.map((m) => ({ name: m.name, sig: m.sigText, default: null })), instances: [] }
  }

  // ---- Scopes ------------------------------------------------------------------------
  const preludeScope = new Map()
  const standardExports = (name) => {
    const out = new Map()
    for (const [n, e] of moduleExports(name)) {
      if (e.con) out.set(n, { kind: 'con', con: { name: e.con, builtin: e.builtin, arity: e.arity, type: e.type, scheme: builtinSchemes[e.builtin] }, name: n })
      else if (e.source) out.set(n, { kind: 'global', key: `Prelude.${e.source}`, name: n })
      else if (e.builtin) out.set(n, { kind: 'builtin', id: e.builtin, name: n })
    }
    return out
  }
  exportsOf.set('Prelude', standardExports('Prelude'))
  void preludeScope

  function declaredNames(m) {
    const values = new Map() // name -> ref
    const add = (name, ref, span) => {
      if (values.has(name) && !(values.get(name).kind === 'global' && ref.kind === 'global' && values.get(name).key === ref.key)) failIn(m.file, 'names', `${name}이(가) 중복 정의되었습니다.`, span)
      values.set(name, ref)
    }
    for (const d of m.ast.decls) {
      if (d.k === 'fun') add(d.name, { kind: 'global', key: `${m.name}.${d.name}`, name: d.name }, d.nameSpan)
      if (d.k === 'pat') for (const v of patternVars(d.pat)) add(v.name, { kind: 'global', key: `${m.name}.${v.name}`, name: v.name }, v.span)
      if (d.k === 'data') for (const c of d.cons) {
        add(c.name, { kind: 'con', con: conInfo.get(c.name), name: c.name }, c.span)
        for (const f of c.fields) if (f.name && !values.has(f.name)) add(f.name, { kind: 'global', key: `${m.name}.${f.name}`, name: f.name, selector: { type: d.internal, field: f.name } }, f.span)
      }
      if (d.k === 'class') for (const mt of classInfo.get(d.name).methods) add(mt.name, { kind: 'method', cls: d.name, method: mt, name: mt.name }, mt.span)
    }
    return values
  }
  function buildScope(m) {
    const own = declaredNames(m)
    const scope = new Map() // name -> Set(ref) (unqualified and qualified keys)
    const put = (key, ref) => { if (!scope.has(key)) scope.set(key, []); const list = scope.get(key); if (!list.some((r) => sameRef(r, ref))) list.push(ref) }
    const imports = [...m.ast.imports]
    if (!imports.some((i) => i.name === 'Prelude')) imports.unshift({ name: 'Prelude', implicit: true, items: null, hiding: false, qualified: false })
    for (const imp of imports) {
      const exp = STANDARD_MODULES.has(imp.name) ? (exportsOf.get(imp.name) || standardExportsCached(imp.name)) : exportsOf.get(imp.name)
      let names = [...exp.keys()]
      if (imp.items) {
        const listed = new Set()
        for (const it of imp.items) {
          if (it.module) continue
          if (it.type) {
            const subs = it.all ? [...exp.keys()].filter((n) => exp.get(n).kind === 'con' && (exp.get(n).con.type === (internalOf.get(it.name) || it.name))) : it.subs
            subs.forEach((s) => listed.add(s))
            for (const n of [...exp.keys()]) if (exp.get(n).selector?.type === (internalOf.get(it.name) || it.name) && it.all) listed.add(n)
            if (classInfo.has(it.name) && it.all) classInfo.get(it.name).methods.forEach((mt) => listed.add(mt.name))
            continue
          }
          if (!exp.has(it.name) && !imp.hiding) failIn(m.file, 'names', `${imp.name} 모듈이 ${it.name}을(를) 공개하지 않습니다.`, it.span)
          listed.add(it.name)
        }
        names = imp.hiding ? names.filter((n) => !listed.has(n)) : names.filter((n) => listed.has(n))
      }
      for (const n of names) {
        const ref = exp.get(n)
        if (!imp.qualified) put(n, ref)
        put(`${imp.alias || imp.name}.${n}`, ref)
      }
    }
    for (const [n, ref] of own) {
      put(n, ref)
      put(`${m.name}.${n}`, ref)
    }
    // Instances' and classes' types are global, but instance-only names aren't values.
    return { scope, own }
  }
  const stdCache = new Map()
  function standardExportsCached(name) {
    if (!stdCache.has(name)) stdCache.set(name, standardExports(name))
    return stdCache.get(name)
  }
  const sameRef = (a, b) => a.kind === b.kind && (a.kind === 'global' ? a.key === b.key : a.kind === 'builtin' ? a.id === b.id : a.kind === 'con' ? a.con.name === b.con.name : a.kind === 'method' ? a.method.id === b.method.id : false)

  function fixityTable(m) {
    const table = new Map(Object.entries(PRELUDE_FIXITIES))
    const own = (decls) => { for (const d of decls) if (d.k === 'fixity') for (const op of d.ops) table.set(op.name, [d.assoc, d.prec]) }
    for (const imp of m.ast.imports) if (fixities.has(imp.name)) for (const [k, v] of fixities.get(imp.name)) table.set(k, v)
    own(m.ast.decls)
    for (const d of m.ast.decls) if (d.k === 'class') own(d.decls)
    return table
  }

  // ---- Desugaring -----------------------------------------------------------------------
  function desugarModule(m) {
    const { scope, own } = buildScope(m)
    const fix = fixityTable(m)
    fixities.set(m.name, fix)
    const file = m.file
    const fail = (message, span, stage = 'syntax') => failIn(file, stage, message, span)
    const fixityOf = (name) => fix.get(name)

    function lookupName(name, qual, span, locals) {
      if (!qual && locals.has(name)) return { local: locals.get(name) }
      const key = qual ? `${qual}.${name}` : name
      const refs = scope.get(key)
      if (!refs?.length) fail(`정의되지 않은 이름 ${key}입니다.`, span, 'names')
      if (refs.length > 1) {
        const ownRef = own.get(name)
        const names = refs.map((r) => (r.kind === 'global' ? r.key : r.kind === 'builtin' || r.kind === 'con' ? `Prelude.${name}` : `${r.cls}.${name}`))
        fail(`모호한 이름 ${key}입니다 (Ambiguous occurrence): ${[...new Set(names)].join(', ')}.${ownRef ? ` ${m.name}.${name}처럼 한정하거나 import Prelude hiding (${name})을 쓰세요.` : ''}`, span, 'names')
      }
      return { ref: refs[0] }
    }
    const refExpr = (r, span, nameSpan) => (r.local ? C.local(r.local, span, nameSpan) : C.ref(r.ref, span, nameSpan))
    const varRef = (name, span) => C.ref(lookupName(name, null, span, new Map()).ref, span)

    // Patterns → core patterns, binding locals.
    function pattern(p, locals, bound) {
      const bind = (name, span) => {
        if (bound.some((v) => v.name === name)) fail(`패턴 변수 ${name}이(가) 중복됩니다.`, span, 'names')
        const v = newLocal(name, span, 'parameter')
        bound.push(v)
        locals.set(name, v)
        return v
      }
      switch (p.k) {
        case 'pvar': return { p: 'var', v: bind(p.name, p.span), span: p.span }
        case 'pwild': return { p: 'wild', span: p.span }
        case 'pas': { const v = bind(p.name, { start: p.span.start, end: p.span.start + p.name.length }); return { p: 'as', v, pat: pattern(p.pat, locals, bound), span: p.span } }
        case 'plazy': { const before = bound.length; const inner = pattern(p.pat, locals, bound); return { p: 'lazy', pat: inner, vars: bound.slice(before), span: p.span } }
        case 'pbang': return { p: 'bang', pat: pattern(p.pat, locals, bound), span: p.span }
        case 'plit': {
          const lit = p.lit
          if (lit.type === 'string') return [...lit.value].reduceRight((tail, ch) => ({ p: 'con', con: consInfo(), args: [{ p: 'lit', lit: { type: 'char', value: ch }, span: p.span }, tail], span: p.span }), { p: 'con', con: nilInfo(), args: [], span: p.span })
          const value = lit.type === 'int' ? (lit.negative ? -lit.value : lit.value) : lit.type === 'frac' ? (lit.negative ? `-${lit.value}` : lit.value) : lit.value
          return { p: 'lit', lit: { ...lit, value, text: lit.negative ? `-${lit.text}` : lit.text }, span: p.span }
        }
        case 'ptuple': {
          if (p.items.length > 7) fail('튜플은 원소 7개까지 지원합니다.', p.span, 'support')
          return { p: 'con', con: preludeCon(tupleCon(p.items.length)), args: p.items.map((q) => pattern(q, locals, bound)), span: p.span }
        }
        case 'plist': return p.items.reduceRight((tail, q) => ({ p: 'con', con: consInfo(), args: [pattern(q, locals, bound), tail], span: p.span }), { p: 'con', con: nilInfo(), args: [], span: p.span })
        case 'pcon': {
          const con = constructorRef(p.name, p.qual, p.span)
          if (p.args.length !== con.arity) fail(`생성자 ${p.name}에는 인자 ${con.arity}개가 필요합니다 (패턴에 ${p.args.length}개).`, p.span, 'types')
          return { p: 'con', con, args: p.args.map((q) => pattern(q, locals, bound)), span: p.span }
        }
        case 'prec': {
          const con = constructorRef(p.con.name, p.con.qual, p.con.span)
          const args = Array.from({ length: con.arity }, () => ({ p: 'wild', span: p.span }))
          for (const f of p.fields) {
            const i = (con.fields || []).indexOf(f.name)
            if (i < 0) fail(`생성자 ${con.name}에는 필드 ${f.name}이(가) 없습니다.`, f.span, 'names')
            args[i] = pattern(f.pat, locals, bound)
          }
          return { p: 'con', con, args, span: p.span }
        }
        case 'pinfix': {
          const tree = resolveInfix(p.items, fixityOf, fail)
          const conv = (t) => {
            if (t.k !== 'binop') return pattern(t, locals, bound)
            const con = t.op.name === ':' ? consInfo() : constructorRef(t.op.name, t.op.qual, t.op.span)
            return { p: 'con', con, args: [conv(t.left), conv(t.right)], span: t.span }
          }
          return conv(tree)
        }
      }
      fail('해석할 수 없는 패턴입니다.', p.span)
    }
    function constructorRef(name, qual, span) {
      const key = qual ? `${qual}.${name}` : name
      const refs = (scope.get(key) || []).filter((r) => r.kind === 'con')
      if (!refs.length) fail(`알 수 없는 생성자 ${key}입니다.`, span, 'names')
      return refs[0].con
    }
    const preludeCon = (name) => standardExportsCached('Prelude').get(name).con
    const consInfo = () => preludeCon(':')
    const nilInfo = () => preludeCon('[]')

    // Expressions.
    function expr(e, locals) {
      switch (e.k) {
        case 'var': {
          const r = lookupName(e.name, e.qual, e.span, locals)
          return refExpr(r, e.span, e.nameSpan)
        }
        case 'con': {
          if (e.name === '()' || /^\(,+\)$/.test(e.name) || e.name === '[]' || e.name === ':') return C.ref({ kind: 'con', con: preludeCon(e.name), name: e.name }, e.span, e.nameSpan)
          return C.ref({ kind: 'con', con: constructorRef(e.name, e.qual, e.span), name: e.name }, e.span, e.nameSpan)
        }
        case 'lit': return literal(e.lit, e.span)
        case 'paren': return expr(e.e, locals)
        case 'app': return C.app(expr(e.fn, locals), expr(e.arg, locals), e.span)
        case 'infix': return infixTree(resolveInfix(e.items, fixityOf, fail), locals)
        case 'lam': {
          const inner = new Map(locals)
          if (e.pats.every((p) => p.k === 'pvar')) {
            const bound = []
            const params = e.pats.map((p) => pattern(p, inner, bound).v)
            return C.lam(params, expr(e.body, inner), e.span)
          }
          const params = e.pats.map((p, i) => newLocal(`x${i + 1}`, p.span))
          const bound = []
          const pats = e.pats.map((p) => pattern(p, inner, bound))
          const body = expr(e.body, inner)
          return C.lam(params, C.match(params.map((v) => C.local(v, v.span)), [{ pats, binders: bound, body }], 'λ', e.span), e.span)
        }
        case 'let': {
          const inner = new Map(locals)
          const binds = localBindings(e.decls, inner)
          return C.let(binds, expr(e.body, inner), e.span)
        }
        case 'if': return C.if(expr(e.c, locals), expr(e.t, locals), expr(e.e, locals), e.span)
        case 'case': {
          const rows = e.alts.map((alt) => {
            const inner = new Map(locals)
            const bound = []
            const pats = [pattern(alt.pat, inner, bound)]
            return { pats, binders: bound, body: rhs(alt.rhs, inner, C.fall(alt.span), alt.span) }
          })
          return C.match([expr(e.scrut, locals)], rows, 'case', e.span)
        }
        case 'do': return doBlock(e.stmts, locals, e.span)
        case 'tuple': {
          if (e.items.length > 7) fail('튜플은 원소 7개까지 지원합니다.', e.span, 'support')
          return apps(C.ref({ kind: 'con', con: preludeCon(tupleCon(e.items.length)), name: tupleCon(e.items.length) }, e.span), e.items.map((x) => expr(x, locals)), e.span)
        }
        case 'list': return C.list(e.items.map((x) => expr(x, locals)), e.span)
        case 'range': {
          const id = e.then ? (e.to ? 'enumFromThenToE' : 'enumFromThenE') : e.to ? 'enumFromToE' : 'enumFromE'
          return apps(C.ref(builtinRef(id), e.span), [e.from, e.then, e.to].filter(Boolean).map((x) => expr(x, locals)), e.span)
        }
        case 'comp': return comprehension(e.e, e.quals, locals, e.span)
        case 'lsection': return C.app(opRef(e.op, locals), expr(e.e, locals), e.span)
        case 'rsection': {
          const op = opRef(e.op, locals)
          return C.rsection(op, expr(e.e, locals), e.span)
        }
        case 'sig': return C.ann(expr(e.e, locals), sigScheme(e.type, file), e.span)
        case 'record': {
          const con = constructorRef(e.con.name, e.con.qual, e.con.span)
          if (!con.fields?.some(Boolean) && e.fields.length) fail(`${con.name}은(는) 레코드 생성자가 아닙니다.`, e.span, 'types')
          const args = Array.from({ length: con.arity }, (_, i) => errorCall(`Missing field in record construction ${con.fields?.[i] || ''}`, e.span))
          for (const f of e.fields) {
            const i = con.fields.indexOf(f.name)
            if (i < 0) fail(`${con.name}에는 필드 ${f.name}이(가) 없습니다.`, f.span, 'names')
            args[i] = expr(f.value, locals)
          }
          return apps(C.ref({ kind: 'con', con, name: con.name }, e.span), args, e.span)
        }
        case 'update': {
          const target = expr(e.e, locals)
          const fieldNames = e.fields.map((f) => f.name)
          const candidates = [...conInfo.values()].filter((c) => c.fields && fieldNames.every((n) => c.fields.includes(n)))
          if (!candidates.length) fail(`필드 ${fieldNames.join(', ')}을(를) 모두 가진 생성자가 없습니다.`, e.span, 'names')
          const values = e.fields.map((f) => expr(f.value, locals))
          const typeName = candidates[0].type
          const rows = candidates.filter((c) => c.type === typeName).map((c) => {
            const vars = c.fields.map((n, i) => newLocal(n || `f${i}`, e.span))
            const args = vars.map((v, i) => { const k = fieldNames.indexOf(c.fields[i]); return k >= 0 ? values[k] : C.local(v, e.span) })
            return { pats: [{ p: 'con', con: c, args: vars.map((v) => ({ p: 'var', v, span: e.span })), span: e.span }], binders: vars, body: apps(C.ref({ kind: 'con', con: c, name: c.name }, e.span), args, e.span) }
          })
          return C.match([target], rows, 'record update', e.span)
        }
        // A hole: the graph's empty slot. It has any type and is an error if evaluated.
        case 'wild': return C.ref({ kind: 'builtin', id: 'holeF', name: '_', hole: true }, e.span)
        case 'as': case 'lazy': case 'bang': fail('@, ~, ! 는 패턴에서만 쓸 수 있습니다.', e.span); break
      }
      fail('해석할 수 없는 식입니다.', e.span)
    }
    function literal(lit, span) {
      if (lit.type === 'string') return C.lit({ type: 'string', value: lit.value }, span)
      if (lit.type === 'char') return C.lit({ type: 'char', value: lit.value }, span)
      if (lit.type === 'int') return C.lit({ type: 'int', value: lit.value, text: String(lit.value) }, span)
      return C.lit({ type: 'frac', value: lit.value, text: lit.value }, span)
    }
    function opRef(op, locals) {
      if (op.con) {
        if (op.name === ':') return C.ref({ kind: 'con', con: consInfo(), name: ':' }, op.span, op.nameSpan)
        return C.ref({ kind: 'con', con: constructorRef(op.name, op.qual, op.span), name: op.name }, op.span, op.nameSpan)
      }
      return refExpr(lookupName(op.name, op.qual, op.span, locals), op.span, op.nameSpan)
    }
    function infixTree(t, locals) {
      if (t.k === 'binop') return apps(opRef(t.op, locals), [infixTree(t.left, locals), infixTree(t.right, locals)], t.span)
      if (t.k === 'neg') {
        const inner = t.e
        // -e is negate e (Haskell Report §3.4), a literal's too.
        return C.app(C.ref(builtinRef('negate'), t.span), infixTree(inner, locals), t.span)
      }
      return expr(t, locals)
    }
    function doBlock(stmts, locals, span) {
      const last = stmts[stmts.length - 1]
      if (last.k !== 'expr') fail('do 블록의 마지막 문장은 식이어야 합니다.', last.span)
      const go = (i, scope) => {
        const s = stmts[i]
        if (i === stmts.length - 1) return expr(s.e, scope)
        if (s.k === 'expr') return apps(C.ref(builtinRef('thenM'), s.span), [expr(s.e, scope), go(i + 1, scope)], s.span)
        if (s.k === 'let') {
          const inner = new Map(scope)
          const binds = localBindings(s.decls, inner)
          return C.let(binds, go(i + 1, inner), s.span)
        }
        // p <- e
        const rhsExpr = expr(s.e, scope)
        const inner = new Map(scope)
        if (s.pat.k === 'pvar') {
          const v = newLocal(s.pat.name, s.pat.span, 'parameter')
          inner.set(v.name, v)
          return apps(C.ref(builtinRef('bind'), s.span), [rhsExpr, C.lam([v], go(i + 1, inner), s.span)], s.span)
        }
        const x = newLocal('x', s.span)
        const bound = []
        const pat = pattern(s.pat, inner, bound)
        const body = go(i + 1, inner)
        const rows = [{ pats: [pat], binders: bound, body }, { pats: [{ p: 'wild', span: s.span }], binders: [], body: errorCall('Pattern match failure in do expression', s.span) }]
        return apps(C.ref(builtinRef('bind'), s.span), [rhsExpr, C.lam([x], C.match([C.local(x, s.span)], rows, 'do', s.span), s.span)], s.span)
      }
      return { ...go(0, locals), span }
    }
    function comprehension(head, quals, locals, span) {
      const go = (i, scope) => {
        if (i === quals.length) return C.list([expr(head, scope)], span)
        const q = quals[i]
        if (q.k === 'guard') return C.if(expr(q.e, scope), go(i + 1, scope), C.ref(builtinRef('nil'), span), span)
        if (q.k === 'let') {
          const inner = new Map(scope)
          return C.let(localBindings(q.decls, inner), go(i + 1, inner), span)
        }
        const source = expr(q.e, scope)
        const inner = new Map(scope)
        const bound = []
        const pat = pattern(q.pat, inner, bound)
        const x = newLocal('x', q.span)
        const body = go(i + 1, inner)
        const fn = pat.p === 'var'
          ? C.lam([pat.v], body, span)
          : C.lam([x], C.match([C.local(x, span)], [{ pats: [pat], binders: bound, body }, { pats: [{ p: 'wild', span }], binders: [], body: C.ref(builtinRef('nil'), span) }], 'list comprehension', span), span)
        return apps(C.ref(builtinRef('concatMap'), span), [fn, source], span)
      }
      return go(0, locals)
    }
    /** A right-hand side: where-bindings around guards (failing to `fallback`) or a body. */
    function rhs(r, locals, fallback, span) {
      const inner = new Map(locals)
      const binds = r.wheres.length ? localBindings(r.wheres, inner) : []
      let body
      if (r.body) body = expr(r.body, inner)
      else {
        body = fallback
        for (let gi = r.guards.length - 1; gi >= 0; gi--) {
          const g = r.guards[gi]
          const scope = new Map(inner)
          body = guardChain(g.conds, 0, scope, () => expr(g.body, scope), body, g.span)
        }
      }
      return binds.length ? C.let(binds, body, span) : body
    }
    function guardChain(conds, i, scope, bodyFn, fallback, span) {
      if (i === conds.length) return bodyFn()
      const q = conds[i]
      if (q.k === 'guard') return C.if(expr(q.e, scope), guardChain(conds, i + 1, scope, bodyFn, fallback, span), fallback, span)
      if (q.k === 'let') return C.let(localBindings(q.decls, scope), guardChain(conds, i + 1, scope, bodyFn, fallback, span), span)
      const source = expr(q.e, scope)
      const bound = []
      const pat = pattern(q.pat, scope, bound)
      const rows = [{ pats: [pat], binders: bound, body: guardChain(conds, i + 1, scope, bodyFn, fallback, span) }, { pats: [{ p: 'wild', span }], binders: [], body: fallback }]
      return C.match([source], rows, 'pattern guard', span, true)
    }

    /** Function clauses or a pattern binding → { name, expr, sig?, span } bindings. */
    function bindingsOf(decls, locals, makeKey) {
      const sigs = new Map()
      for (const d of decls) if (d.k === 'sig') for (const n of d.names) {
        if (sigs.has(n.name)) fail(`${n.name}의 타입 시그니처가 중복됩니다.`, n.span, 'names')
        sigs.set(n.name, { scheme: sigScheme(d.type, file), span: d.span, text: file.source.slice(d.type.span.start, d.type.span.end) })
      }
      const groups = []
      let last = null
      for (const d of decls) {
        if (d.k === 'fun') {
          if (last && last.name === d.name && last.kind === 'fun') { last.clauses.push(d); continue }
          if (groups.some((g) => g.name === d.name)) fail(`${d.name}의 방정식은 서로 붙여서 작성하세요 (중간에 다른 정의가 있습니다).`, d.nameSpan, 'names')
          last = { kind: 'fun', name: d.name, clauses: [d] }
          groups.push(last)
        } else if (d.k === 'pat') { last = { kind: 'pat', decl: d }; groups.push(last) } else last = null
      }
      const out = []
      for (const g of groups) {
        if (g.kind === 'fun') {
          const arity = g.clauses[0].pats.length
          for (const c of g.clauses) if (c.pats.length !== arity) fail(`${g.name}의 방정식마다 인자 개수가 다릅니다.`, c.nameSpan, 'types')
          if (!arity && g.clauses.length > 1) fail(`${g.name}이(가) 중복 정의되었습니다.`, g.clauses[1].nameSpan, 'names')
          const first = g.clauses[0], lastC = g.clauses[g.clauses.length - 1]
          const span = { start: first.span.start, end: lastC.span.end }
          const sig = sigs.get(g.name)
          sigs.delete(g.name)
          out.push({ name: g.name, key: makeKey(g.name), nameSpan: first.nameSpan, span, sig, clauses: g.clauses, build: (scopeFor) => functionBody(g.name, g.clauses, scopeFor) })
        } else {
          const d = g.decl
          const vars = patternVars(d.pat)
          const tmpName = `$pat${d.span.start}`
          const tmpKey = makeKey(tmpName)
          out.push({ name: tmpName, key: tmpKey, hidden: true, nameSpan: d.pat.span, span: d.span, build: (scopeFor) => rhs(d.rhs, scopeFor(), errorCall('Non-exhaustive guards in pattern binding', d.span), d.span) })
          for (const v of vars) {
            const sig = sigs.get(v.name)
            sigs.delete(v.name)
            out.push({ name: v.name, key: makeKey(v.name), nameSpan: v.span, span: d.span, sig, patternOf: tmpKey, build: (scopeFor, refOf) => {
              const inner = new Map(scopeFor())
              const bound = []
              const pat = pattern(d.pat, inner, bound)
              const target = bound.find((b) => b.name === v.name)
              return C.match([refOf(tmpKey, tmpName, d.span)], [{ pats: [pat], binders: bound, body: C.local(target, v.span) }], `pattern binding ${v.name}`, d.span)
            } })
          }
        }
      }
      for (const [name, s] of sigs) fail(`${name}의 타입 시그니처에 해당하는 정의가 없습니다.`, s.span, 'names')
      void locals
      return out
    }
    function functionBody(name, clauses, scopeFor) {
      const arity = clauses[0].pats.length
      const span = { start: clauses[0].span.start, end: clauses[clauses.length - 1].span.end }
      if (!arity) return rhs(clauses[0].rhs, scopeFor(), errorCall(`Non-exhaustive guards in ${name}`, span), clauses[0].span)
      if (clauses.length === 1 && clauses[0].pats.every((p) => p.k === 'pvar')) {
        const inner = new Map(scopeFor())
        const bound = []
        const params = clauses[0].pats.map((p) => pattern(p, inner, bound).v)
        return C.lam(params, rhs(clauses[0].rhs, inner, errorCall(`Non-exhaustive guards in function ${name}`, span), clauses[0].span), span)
      }
      const params = clauses[0].pats.map((p, i) => newLocal(p.k === 'pvar' && clauses.length === 1 ? p.name : `arg${i + 1}`, p.span))
      const rows = clauses.map((c, i) => {
        const inner = new Map(scopeFor())
        const bound = []
        const pats = c.pats.map((p) => pattern(p, inner, bound))
        return { pats, binders: bound, body: rhs(c.rhs, inner, C.fall(c.span), c.span), clause: i, span: c.span, patSpans: c.pats.map((p) => p.span) }
      })
      return C.lam(params, C.match(params.map((v) => C.local(v, v.span)), rows, name, span), span)
    }
    function localBindings(decls, scope) {
      for (const d of decls) if (!['sig', 'fun', 'pat', 'fixity'].includes(d.k)) fail('let/where 안에는 함수·값 정의와 시그니처만 쓸 수 있습니다.', d.span)
      const vars = new Map()
      const entries = bindingsOf(decls, scope, (name) => name)
      for (const b of entries) {
        const v = newLocal(b.name, b.nameSpan, b.hidden ? undefined : 'local')
        vars.set(b.name, v)
        if (!b.hidden) scope.set(b.name, v)
      }
      return entries.map((b) => ({
        v: vars.get(b.name), sig: b.sig, span: b.span,
        expr: b.build(() => scope, (key, name, span) => C.local(vars.get(name), span)),
      }))
    }

    // Top-level bindings.
    const decls = m.ast.decls.filter((d) => ['sig', 'fun', 'pat'].includes(d.k))
    const entries = bindingsOf(decls, new Map(), (name) => `${m.name}.${name}`)
    for (const b of entries) {
      const g = addGlobal({ key: b.key, name: b.name, moduleName: m.name, file, span: b.span, nameSpan: b.nameSpan, sig: b.sig, hidden: !!b.hidden || !!m.library, library: !!m.library, clauses: b.clauses })
      g.build = () => b.build(() => new Map(), (key, name, span) => C.ref({ kind: 'global', key, name }, span))
    }
    // Record field selectors.
    for (const d of m.ast.decls.filter((x) => x.k === 'data')) {
      const fields = new Map()
      for (const c of d.cons) for (const f of c.fields) if (f.name) { if (!fields.has(f.name)) fields.set(f.name, f) }
      for (const [field, f] of fields) {
        const key = `${m.name}.${field}`
        if (globals.has(key)) failIn(file, 'names', `${field}이(가) 중복 정의되었습니다.`, f.span)
        const g = addGlobal({ key, name: field, moduleName: m.name, file, span: f.span, nameSpan: f.span, hidden: false, selector: true })
        g.build = () => {
          const x = newLocal('r', f.span)
          const rows = d.cons.filter((c) => c.fields.some((cf) => cf.name === field)).map((c) => {
            const info = conInfo.get(c.name)
            const vars = info.fields.map((n, i) => newLocal(n || `f${i}`, f.span))
            const i = info.fields.indexOf(field)
            return { pats: [{ p: 'con', con: info, args: vars.map((v) => ({ p: 'var', v, span: f.span })), span: f.span }], binders: vars, body: C.local(vars[i], f.span) }
          })
          return C.lam([x], C.match([C.local(x, f.span)], rows, `record selector ${field}`, f.span), f.span)
        }
      }
    }
    // Class defaults and instances.
    for (const d of m.ast.decls.filter((x) => x.k === 'class')) {
      const info = classInfo.get(d.name)
      for (const b of bindingsOf(d.decls.filter((x) => x.k === 'fun' || x.k === 'pat'), new Map(), (name) => `${m.name}.$dm${d.name}.${name}`)) {
        const method = info.methods.find((mt) => mt.name === b.name)
        if (!method) failIn(file, 'names', `${d.name} 클래스에는 메서드 ${b.name}이(가) 없습니다.`, b.nameSpan)
        const g = addGlobal({ key: b.key, name: `${b.name} (기본 구현)`, moduleName: m.name, file, span: b.span, nameSpan: b.nameSpan, sig: { scheme: method.scheme, span: b.span }, hidden: true, clauses: b.clauses })
        g.build = () => b.build(() => new Map(), (key, name, span) => C.ref({ kind: 'global', key, name }, span))
        engineClasses[d.name].methods.find((x) => x.name === b.name).default = g.key
      }
    }
    for (const d of m.ast.decls.filter((x) => x.k === 'instance')) instanceDeclaration(d)
    function instanceDeclaration(d) {
      const cls = canonicalClass(d.cls)
      const user = classInfo.get(cls)
      if (!user && !BUILTIN_METHOD_KEYS[cls] && cls !== 'Ring') fail(`instance ${d.cls}는 지원하지 않습니다 (Eq, Ord, Show, Num, Semigroup, Monoid, Functor, Applicative, Monad, Foldable, Traversable과 직접 선언한 클래스 지원).`, d.clsSpan, 'support')
      // The head: T a b … with distinct variables, [a], (a, b), ().
      const args = []
      let h = d.head
      while (h.k === 'tapp') { args.unshift(h.arg); h = h.fn }
      let headName
      if (h.k === 'tlist') { headName = 'List'; args.unshift(h.elem) } else if (h.k === 'ttuple') { headName = tupleCon(h.items.length); args.unshift(...h.items) } else if (h.k === 'tcon') headName = h.name === '[]' ? 'List' : internalOf.get(h.name) || h.name
      else fail('instance 머리는 타입 생성자여야 합니다 (instance C (T a) where …).', d.head.span, 'types')
      if (headName === 'String') fail('instance … String 은 지원하지 않습니다 (FlexibleInstances).', d.head.span, 'support')
      const vars = args.map((a) => { if (a.k !== 'tvar') fail('instance 머리의 인자는 서로 다른 타입 변수여야 합니다.', a.span, 'types'); return a.name })
      if (new Set(vars).size !== vars.length) fail('instance 머리의 타입 변수가 중복됩니다.', d.head.span, 'types')
      const HEAD_VARS = ['a', 'b', 'c', 'd']
      const rename = new Map(vars.map((v, i) => [v, HEAD_VARS[i]]))
      const context = toContext(d.ctx, file).map((p) => {
        if (p.type.kind !== 'var' || !rename.has(p.type.id)) fail('instance 문맥에는 머리의 타입 변수에 대한 제약만 쓸 수 있습니다.', d.span, 'types')
        return { cls: p.cls, var: rename.get(p.type.id) }
      })
      const headType = vars.reduce((acc, v) => tapp(acc, tvar(rename.get(v))), tcon(headName))
      if (cls === 'Ring' && !user) return numInstance(d, headName, headType, vars.length, context)
      const methods = {}
      const methodType = (name, span) => {
        if (user) {
          const mt = user.methods.find((x) => x.name === name)
          if (!mt) fail(`${cls} 클래스에는 메서드 ${name}이(가) 없습니다.`, span, 'names')
          return { key: name, scheme: mt.scheme, classVar: user.param }
        }
        const key = BUILTIN_METHOD_KEYS[cls][name]
        if (!key) {
          if (IGNORED_METHODS[cls]?.includes(name)) return null
          if (cls === 'Show' && name === 'showsPrec') fail('showsPrec 대신 show를 정의하세요.', span, 'support')
          fail(`instance ${d.cls}: 메서드 ${name}은(는) 지원하지 않습니다 (${Object.keys(BUILTIN_METHOD_KEYS[cls]).join(', ')}).`, span, 'support')
        }
        return { key, scheme: builtinSchemes[key], classVar: builtinSchemes[key].preds[0].type.id }
      }
      const bindings = bindingsOf(d.decls.filter((x) => x.k === 'fun' || x.k === 'pat'), new Map(), (name) => `${m.name}.$inst${cls}${headName}.${name}`)
      for (const b of bindings) {
        const mt = methodType(b.name, b.nameSpan)
        if (!mt) continue
        // The method's type at this head, its variables rigid where the head's are.
        const extra = new Map([[mt.classVar, headType]])
        const sub = (t) => (t.kind === 'var' ? extra.get(t.id) ?? t : t.kind === 'fun' ? tfun(sub(t.from), sub(t.to)) : t.kind === 'app' ? tapp(sub(t.fn), sub(t.arg)) : t)
        const otherVars = mt.scheme.vars.filter((v) => v !== mt.classVar)
        const rest = mt.scheme.preds.slice(1).map((p) => pred(p.cls, sub(p.type)))
        const instScheme = scheme([...HEAD_VARS.slice(0, vars.length), ...otherVars], [...context.map((q) => pred(q.cls, tvar(q.var))), ...rest], sub(mt.scheme.type))
        const g = addGlobal({ key: b.key, name: `${b.name} (instance ${d.cls} ${headName === 'List' ? '[]' : headName})`, moduleName: m.name, file, span: b.span, nameSpan: b.nameSpan, sig: { scheme: instScheme, span: b.span, self: pred(cls, headType) }, hidden: true, clauses: b.clauses, instanceMethod: true })
        g.build = () => b.build(() => new Map(), (key, name, span) => C.ref({ kind: 'global', key, name }, span))
        methods[mt.key] = g.key
      }
      const entry = { head: headName, context, methods }
      if (user) engineClasses[cls].instances.push(entry)
      else (engineInstances[cls] ||= []).push(entry)
      if (!user) for (const k of Object.keys(methods)) if (!CLASS_METHODS[cls].includes(k)) fail(`${cls}에는 메서드 ${k}이(가) 없습니다.`, d.span, 'names')
    }

    /**
     * `instance Num T`: its methods go to the engine classes that keep them
     * (NUM_METHODS), one written instance per class of the chain up to Ring.
     * What it leaves out is GHC's default — negate x = 0 - x (when (-) is
     * given; x - y = x + negate y is the evaluator's), and 0 and 1 are
     * fromInteger's — or, as GHC does for a missing method without one, an
     * error when (and if) it runs.
     */
    function numInstance(d, headName, headType, arity, context) {
      const shownHead = headName === 'List' ? '[]' : showHsType(tcon(headName))
      const label = (name) => `${name} (instance Num ${shownHead})`
      const instScheme = (type) => scheme(['a', 'b', 'c', 'd'].slice(0, arity), context.map((q) => pred(q.cls, tvar(q.var))), type)
      const typeOf = (key) => (key === 'fromInteger' ? tfun(tcon('Integer'), headType) : key === 'addZero' || key === 'mulOne' ? headType : ['plus', 'times', 'minus'].includes(key) ? tfun(headType, tfun(headType, headType)) : tfun(headType, headType))
      const self = pred('Ring', headType)
      const methods = Object.fromEntries(NUM_CLASSES.map((c) => [c, {}]))
      const given = new Set()
      const keyOf = (name) => `${m.name}.$instNum${headName}.${name}`
      for (const b of bindingsOf(d.decls.filter((x) => x.k === 'fun' || x.k === 'pat'), new Map(), keyOf)) {
        const at = NUM_METHODS[b.name]
        if (!at) fail(`Num 클래스에는 메서드 ${b.name}이(가) 없습니다 (+, -, *, negate, abs, signum, fromInteger).`, b.nameSpan, 'names')
        const g = addGlobal({ key: b.key, name: label(b.name), moduleName: m.name, file, span: b.span, nameSpan: b.nameSpan, sig: { scheme: instScheme(typeOf(at[1])), span: b.span, self }, hidden: true, clauses: b.clauses, instanceMethod: true })
        g.build = () => b.build(() => new Map(), (key, name, span) => C.ref({ kind: 'global', key, name }, span))
        methods[at[0]][at[1]] = g.key
        given.add(b.name)
      }
      // The rest, written for it (at the instance declaration).
      const span = d.span
      const synth = (cls, key, name, build) => {
        const g = addGlobal({ key: keyOf(`$${key}`), name: label(name), moduleName: m.name, file, span, nameSpan: d.clsSpan, sig: { scheme: instScheme(typeOf(key)), span, self }, hidden: true, instanceMethod: true })
        g.build = build
        methods[cls][key] = g.key
      }
      const lit = (n) => C.lit({ type: 'int', value: n, text: String(n) }, span)
      const missing = (name, params) => () => {
        const xs = Array.from({ length: params }, (_, i) => newLocal(`x${i}`, span))
        const body = errorCall(`instance Num ${shownHead}: 메서드 ${name}이(가) 정의되지 않았습니다 (No instance nor default method for class operation ${name})`, span)
        return xs.length ? C.lam(xs, body, span) : body
      }
      if (!given.has('+')) synth('AddSemigroup', 'plus', '+', missing('+', 2))
      if (!given.has('*')) synth('MulSemigroup', 'times', '*', missing('*', 2))
      if (!given.has('fromInteger')) synth('Semiring', 'fromInteger', 'fromInteger', missing('fromInteger', 1))
      if (!given.has('abs')) synth('Ring', 'abs', 'abs', missing('abs', 1))
      if (!given.has('signum')) synth('Ring', 'signum', 'signum', missing('signum', 1))
      if (!given.has('negate')) {
        synth('AddGroup', 'negate', 'negate', given.has('-')
          ? () => { const x = newLocal('x', span); return C.lam([x], apps(C.ref(builtinRef('minus'), span), [lit(0), C.local(x, span)], span), span) }
          : missing('negate', 1))
      }
      synth('AddMonoid', 'addZero', '0', () => lit(0))
      synth('MulMonoid', 'mulOne', '1', () => lit(1))
      for (const c of NUM_CLASSES) (engineInstances[c] ||= []).push({ head: headName, context, methods: methods[c] })
    }

    // Exports.
    const exp = new Map()
    const exportList = m.ast.module?.exports
    if (!exportList) for (const [n, ref] of own) exp.set(n, ref)
    else for (const it of exportList) {
      if (it.module) {
        if (it.module === m.name) { for (const [n, ref] of own) exp.set(n, ref) } else for (const [n, refs] of scope) if (!n.includes('.') && refs.length === 1 && scope.has(`${it.module}.${n}`)) exp.set(n, refs[0])
        continue
      }
      if (it.type) {
        const subs = it.all ? [...own.keys()].filter((n) => { const r = own.get(n); return (r.kind === 'con' && r.con.type === (internalOf.get(it.name) || it.name)) || r.selector?.type === (internalOf.get(it.name) || it.name) || (r.kind === 'method' && r.cls === it.name) }) : it.subs
        for (const s of subs) if (own.has(s)) exp.set(s, own.get(s))
        continue
      }
      const refs = scope.get(it.name)
      if (!refs?.length) failIn(file, 'names', `export 목록의 ${it.name}은(는) 정의되지 않았습니다.`, it.span)
      exp.set(it.name, refs[0])
    }
    if (!m.library) exportsOf.set(m.name, exp)
  }

  desugarModule(preludeModule)
  for (const m of order) desugarModule(m)

  // The engine's view of the declarations: classes (with defaults and
  // instances), the hand-written builtin-class instances.
  let resolved
  try {
    resolved = declareClasses(engineClasses, types, [], engineInstances)
  } catch (error) {
    if (error instanceof DeclError) {
      const where = instanceDecls[0] || classDecls[0]
      failIn(where?.module.file || order[0].file, 'types', error.message, where?.d.span)
    }
    throw error
  }
  const env = classEnvironment(resolved)
  const dynamicInstances = [...derivedInstances(types), ...env.instances, ...enumInstances]
  const methodDefs = classMethodDefinitions(resolved)

  // Build the core of every global reachable from the program's own definitions.
  const reachable = new Set()
  const pending = [...globals.values()].filter((g) => !g.library || g.instanceMethod).map((g) => g.key)
  for (const g of globals.values()) if (g.key.includes('.$inst') || g.key.includes('.$dm')) pending.push(g.key)
  while (pending.length) {
    const key = pending.pop()
    if (reachable.has(key)) continue
    const g = globals.get(key)
    if (!g) continue
    reachable.add(key)
    g.core = g.build()
    for (const k of globalRefs(g.core)) if (!reachable.has(k)) pending.push(k)
  }
  for (const key of [...globals.keys()]) if (!reachable.has(key)) globals.delete(key)

  const program = { files, types, enumTypes: [...enumTypes], engineClasses, engineInstances, resolved, methodDefs, derivedDefs, globals, conInfo, modules: order, dynamicInstances, classEnv: env }
  withDynamicClasses(env.classes, () => withDynamicInstances(dynamicInstances, () => inferProgram(program, failIn)))
  return program
}

/** The variables a syntax pattern binds, in order. */
function patternVars(p) {
  const out = []
  const walk = (q) => {
    if (!q) return
    if (q.k === 'pvar') out.push({ name: q.name, span: q.span })
    else if (q.k === 'pas') { out.push({ name: q.name, span: q.span }); walk(q.pat) } else if (q.k === 'plazy' || q.k === 'pbang') walk(q.pat)
    else if (q.k === 'pcon') q.args.forEach(walk)
    else if (q.k === 'ptuple' || q.k === 'plist') q.items.forEach(walk)
    else if (q.k === 'prec') q.fields.forEach((f) => walk(f.pat))
    else if (q.k === 'pinfix') q.items.forEach((it) => { if (!it.op) walk(it) })
  }
  walk(p)
  return out
}

/** Keys of the globals a core expression refers to. */
export function globalRefs(e, out = new Set()) {
  const walk = (x) => {
    if (!x) return
    switch (x.c) {
      case 'ref': if (x.ref.kind === 'global') out.add(x.ref.key); break
      case 'app': walk(x.fn); walk(x.arg); break
      case 'lam': walk(x.body); break
      case 'let': x.binds.forEach((b) => walk(b.expr)); walk(x.body); break
      case 'match': x.scruts.forEach(walk); x.rows.forEach((r) => walk(r.body)); break
      case 'if': walk(x.cond); walk(x.then); walk(x.else); break
      case 'list': x.items.forEach(walk); break
      case 'ann': walk(x.e); break
      case 'rsection': walk(x.op); walk(x.arg); break
    }
  }
  walk(e)
  return out
}

// ---- Type inference ------------------------------------------------------------------
function inferProgram(program, failIn) {
  let subst = new Map()
  let skolemSerial = 0
  const holeTypes = [] // the types of `_` holes: their ambiguous variables may default to ()
  const apply = (t) => applySubst(subst, t)
  let file = null
  const fail = (message, span, stage = 'types') => failIn(file, stage, message, span)
  const show = (t, n) => showHsType(apply(t), n)

  function unifyAt(a, b, span, message) {
    try { subst = unify(a, b, subst) } catch {
      const n = namer()
      const ta = show(a, n), tb = show(b, n)
      fail(message ? message(ta, tb) : `타입이 맞지 않습니다: ${ta} 가 필요한데 ${tb} 입니다.`, span)
    }
  }
  const instantiateAt = (sch, wanted, span) => {
    const inst = instantiate(sch)
    for (const p of inst.preds) wanted.push({ p, span })
    return inst.type
  }
  function refScheme(ref) {
    if (ref.kind === 'builtin') {
      const s = builtinSchemes[ref.id]
      if (!s) throw new Error(`no scheme for builtin ${ref.id}`)
      return s
    }
    if (ref.kind === 'con') return ref.con.scheme || builtinSchemes[ref.con.builtin]
    if (ref.kind === 'method') return ref.method.scheme
    const g = program.globals.get(ref.key)
    if (!g) throw new Error(`unknown global ${ref.key}`)
    if (g.scheme) return g.scheme
    if (g.sig) return g.sig.scheme
    if (g.mono) return scheme([], [], g.mono)
    // Referenced before its group: infer it now (a dependency of the current one).
    inferGlobalGroup([g])
    return g.scheme
  }

  // Free type variables of the environment (locals in scope).
  const envStack = []
  const envVars = () => {
    const vars = new Set()
    for (const v of envStack) {
      if (v.scheme) { const q = new Set(v.scheme.vars); ftv(apply(v.scheme.type)).forEach((x) => { if (!q.has(x)) vars.add(x) }) } else if (v.type) ftv(apply(v.type)).forEach((x) => vars.add(x))
    }
    for (const g of program.globals.values()) if (g.mono && !g.scheme) ftv(apply(g.mono)).forEach((x) => vars.add(x))
    return vars
  }

  function infer(e, wanted) {
    const t = inferRaw(e, wanted)
    e.type = t
    return t
  }
  function inferRaw(e, wanted) {
    switch (e.c) {
      case 'lit': {
        if (e.lit.type === 'string') return StringT
        if (e.lit.type === 'char') return Char
        const t = freshVar()
        const negative = e.lit.type === 'int' ? e.lit.value < 0n : String(e.lit.value).startsWith('-')
        wanted.push({ p: pred(e.lit.type === 'frac' ? 'Field' : negative ? 'Ring' : 'Semiring', t), span: e.span })
        return t
      }
      case 'local': {
        const v = e.v
        if (v.scheme) return instantiateAt(v.scheme, wanted, e.span)
        if (!v.type) v.type = freshVar()
        return v.type
      }
      case 'ref': {
        const t = instantiateAt(refScheme(e.ref), wanted, e.span)
        if (e.ref.hole) holeTypes.push(t)
        return t
      }
      case 'app': {
        const tf = infer(e.fn, wanted)
        const ta = infer(e.arg, wanted)
        const r = freshVar()
        const fnT = apply(tf)
        if (fnT.kind !== 'fun' && fnT.kind !== 'var') {
          const n = namer()
          fail(`${showHsType(fnT, n)} 값은 함수가 아니라서 인자에 적용할 수 없습니다.`, e.fn.span)
        }
        unifyAt(tfun(ta, r), tf, e.arg.span, (have, want) => {
          const f = apply(tf)
          const n = namer()
          return f.kind === 'fun' ? `인자 타입이 맞지 않습니다: ${showHsType(f.from, n)} 가 필요한데 ${showHsType(apply(ta), n)} 입니다.` : `타입이 맞지 않습니다: ${want} 에 ${have} 를 적용할 수 없습니다.`
        })
        return r
      }
      case 'lam': {
        for (const p of e.params) { p.type = freshVar(); envStack.push(p) }
        const body = infer(e.body, wanted)
        envStack.length -= e.params.length
        return fnType(e.params.map((p) => p.type), body)
      }
      case 'let': {
        inferBindings(e.binds, wanted)
        for (const b of e.binds) envStack.push(b.v)
        const t = infer(e.body, wanted)
        envStack.length -= e.binds.length
        return t
      }
      case 'if': {
        unifyAt(Bool, infer(e.cond, wanted), e.cond.span, (_, have) => `if 조건은 Bool이어야 하는데 ${have} 입니다.`)
        const t = infer(e.then, wanted)
        unifyAt(t, infer(e.else, wanted), e.else.span, (a, b) => `if의 두 분기 타입이 같아야 합니다: then은 ${a}, else는 ${b} 입니다.`)
        return t
      }
      case 'fall': return freshVar()
      case 'list': {
        const t = freshVar()
        for (const item of e.items) unifyAt(t, infer(item, wanted), item.span, (a, b) => `리스트 원소 타입이 같아야 합니다: ${a} 와 ${b}.`)
        return tlist(t)
      }
      case 'match': {
        const scrutTypes = e.scruts.map((s) => infer(s, wanted))
        const result = freshVar()
        for (const row of e.rows) {
          row.pats.forEach((p, i) => inferPattern(p, scrutTypes[i], wanted))
          for (const v of row.binders) envStack.push(v)
          unifyAt(result, infer(row.body, wanted), row.body.span, (a, b) => `${e.label === 'case' ? 'case 분기' : '방정식'}의 결과 타입이 서로 다릅니다: ${a} 와 ${b}.`)
          envStack.length -= row.binders.length
        }
        e.scrutTypes = scrutTypes
        return result
      }
      case 'ann': {
        const sch = e.sig
        if (!sch.vars.length) {
          unifyAt(sch.type, infer(e.e, wanted), e.span, (want, have) => `타입 주석 ${want} 와 식의 타입 ${have} 가 맞지 않습니다.`)
          for (const p of sch.preds) wanted.push({ p, span: e.span })
          return sch.type
        }
        checkAgainst(e.e, sch, wanted, e.span, null)
        return instantiateAt(sch, wanted, e.span)
      }
      case 'rsection': {
        const op = infer(e.op, wanted)
        const arg = infer(e.arg, wanted)
        const a = freshVar(), r = freshVar()
        unifyAt(tfun(a, tfun(arg, r)), op, e.span, (want, have) => `오른쪽 섹션의 연산자 타입이 맞지 않습니다: ${have}`)
        return tfun(a, r)
      }
    }
    throw new Error(`unknown core ${e.c}`)
  }
  function inferPattern(p, t, wanted) {
    p.type = t
    switch (p.p) {
      case 'var': p.v.type = t; return
      case 'wild': return
      case 'as': p.v.type = t; inferPattern(p.pat, t, wanted); return
      case 'lazy': case 'bang': inferPattern(p.pat, t, wanted); return
      case 'lit': {
        if (p.lit.type === 'char') { unifyAt(Char, t, p.span, (_, have) => `문자 패턴은 Char 인데 값은 ${have} 입니다.`); return }
        const negative = p.lit.type === 'int' ? p.lit.value < 0n : String(p.lit.value).startsWith('-')
        wanted.push({ p: pred(p.lit.type === 'frac' ? 'Field' : negative ? 'Ring' : 'Semiring', t), span: p.span })
        wanted.push({ p: pred('Eq', t), span: p.span })
        return
      }
      case 'con': {
        const sch = p.con.scheme || builtinSchemes[p.con.builtin]
        let ct = instantiate(sch).type
        const argTypes = []
        for (let i = 0; i < p.args.length; i++) {
          if (ct.kind !== 'fun') fail(`생성자 ${p.con.name}의 인자가 너무 많습니다.`, p.span)
          argTypes.push(ct.from)
          ct = ct.to
        }
        unifyAt(ct, t, p.span, (want, have) => `패턴 ${p.con.name}의 타입 ${want} 와 값의 타입 ${have} 가 맞지 않습니다.`)
        p.args.forEach((q, i) => inferPattern(q, argTypes[i], wanted))
      }
    }
  }

  // ---- Binding groups ----
  const isLambda = (e) => e.c === 'lam'
  function sccs(items, depsOf) {
    let index = 0
    const stack = [], out = []
    const meta = new Map()
    const strong = (v) => {
      meta.set(v, { index, low: index, on: true }); index++
      stack.push(v)
      for (const w of depsOf(v)) {
        if (!meta.has(w)) { strong(w); meta.get(v).low = Math.min(meta.get(v).low, meta.get(w).low) } else if (meta.get(w).on) meta.get(v).low = Math.min(meta.get(v).low, meta.get(w).index)
      }
      if (meta.get(v).low === meta.get(v).index) {
        const comp = []
        let w
        do { w = stack.pop(); meta.get(w).on = false; comp.push(w) } while (w !== v)
        out.push(comp)
      }
    }
    for (const v of items) if (!meta.has(v)) strong(v)
    return out
  }
  const localRefs = (e, out = new Set()) => {
    const walk = (x) => {
      if (!x) return
      switch (x.c) {
        case 'local': out.add(x.v); break
        case 'app': walk(x.fn); walk(x.arg); break
        case 'lam': walk(x.body); break
        case 'let': x.binds.forEach((b) => walk(b.expr)); walk(x.body); break
        case 'match': x.scruts.forEach(walk); x.rows.forEach((r) => walk(r.body)); break
        case 'if': walk(x.cond); walk(x.then); walk(x.else); break
        case 'list': x.items.forEach(walk); break
        case 'ann': walk(x.e); break
        case 'rsection': walk(x.op); walk(x.arg); break
      }
    }
    walk(e)
    return out
  }

  /** Generalize a group's types: returns { schemes, deferred } and reports ambiguity. */
  function generalize(types, wanted, restricted, span) {
    const env = envVars()
    let preds = wanted.map((w) => ({ p: pred(w.p.cls, apply(w.p.type)), span: w.span }))
    preds = reduceAt(preds)
    const typeVars = new Set(types.flatMap((t) => [...ftv(apply(t))]))
    let quantify = [...typeVars].filter((v) => !env.has(v))
    const deferred = [], retained = []
    if (restricted) {
      const constrained = new Set(preds.flatMap((w) => [...ftv(w.p.type)]))
      quantify = quantify.filter((v) => !constrained.has(v))
    }
    const q = new Set(quantify)
    for (const w of preds) {
      const vs = [...ftv(w.p.type)]
      if (vs.every((v) => env.has(v) || (restricted && typeVars.has(v) && !q.has(v)))) deferred.push(w)
      else if (vs.some((v) => !typeVars.has(v) && !env.has(v))) deferred.push(w) // ambiguous: defaulted by the caller
      else retained.push(w)
    }
    void span
    return { quantify, retained: retained.map((w) => w.p), deferred }
  }
  function reduceAt(preds) {
    const out = []
    for (const w of preds) {
      try { for (const p of reduce([w.p])) out.push({ p, span: w.span }) } catch (error) {
        if (!(error instanceof ContextError)) throw error
        const n = namer()
        const bad = error.pred
        fail(`${classLabel(bad.cls)} ${showHsType(bad.type, n)} 인스턴스가 없습니다 (No instance for ${classLabel(bad.cls)} ${showHsType(bad.type, n)}).${bad.cls === 'Show' && apply(bad.type).kind === 'fun' ? ' 함수는 보여 줄 수 없습니다.' : ''}`, w.span)
      }
    }
    // Drop duplicates (same class and type).
    const seen = new Set()
    return out.filter((w) => { const k = `${w.p.cls}:${JSON.stringify(w.p.type)}`; if (seen.has(k)) return false; seen.add(k); return true })
  }
  function holeDefault(preds, id) {
    if (!holeTypes.some((h) => ftv(apply(h)).has(id))) return null
    const on = preds.filter((x) => x.p.type.kind === 'var' && x.p.type.id === id)
    // () for a value's class (Show, Eq…), [] for a container's (Foldable…), IO for a monad's.
    return ['()', 'List', 'IO'].find((name) => on.every((x) => entails([], pred(x.p.cls, tcon(name))))) || null
  }
  /** Default the ambiguous variables of `preds` (Haskell Report §4.3.4), or report them. */
  function defaultAmbiguous(preds, keep = new Set()) {
    let changed = true
    while (changed) {
      changed = false
      const resolved = reduceAt(preds.map((w) => ({ p: pred(w.p.cls, apply(w.p.type)), span: w.span })))
      for (const w of resolved) {
        const t = w.p.type
        if (t.kind !== 'var' || keep.has(t.id)) continue
        // A variable only a hole decides defaults to () (as GHCi's extended rules) when it can.
        const choice = pickDefault(resolved.map((x) => x.p), t.id) || holeDefault(resolved, t.id)
        if (!choice) {
          const n = namer()
          const on = resolved.filter((x) => x.p.type.kind === 'var' && x.p.type.id === t.id).map((x) => `${classLabel(x.p.cls)} ${showHsType(x.p.type, n)}`)
          fail(`타입이 모호합니다 (Ambiguous type variable): ${on.join(', ')}. 타입 주석(예: :: Int)으로 타입을 정하세요.`, w.span)
        }
        subst = unify(t, tcon(choice), subst)
        changed = true
        break
      }
      preds = resolved
    }
    return preds
  }

  /** Infer a group of local bindings ({ v, expr, sig }). Their deferred constraints join `outer`. */
  function inferBindings(binds, outer) {
    for (const b of binds) if (b.sig) b.v.scheme = b.sig.scheme
    const unsigned = binds.filter((b) => !b.sig)
    const set = new Set(unsigned.map((b) => b.v))
    const byVar = new Map(unsigned.map((b) => [b.v, b]))
    const groups = sccs(unsigned.map((b) => b.v), (v) => [...localRefs(byVar.get(v).expr)].filter((w) => set.has(w)))
    for (const comp of groups) {
      const members = comp.map((v) => byVar.get(v))
      for (const b of members) { b.v.type = freshVar(); b.v.scheme = null; envStack.push(b.v) }
      const wanted = []
      for (const b of members) unifyAt(b.v.type, infer(b.expr, wanted), b.expr.span)
      envStack.length -= members.length
      const restricted = members.some((b) => !isLambda(b.expr))
      const { quantify, retained, deferred } = generalize(members.map((b) => b.v.type), wanted, restricted)
      outer.push(...deferred)
      for (const b of members) {
        const t = apply(b.v.type)
        const mine = retained.filter((p) => [...ftv(p.type)].some((x) => ftv(t).has(x) || quantify.includes(x)))
        b.v.scheme = quantify.length ? scheme(quantify.filter((x) => ftv(t).has(x) || mine.some((p) => ftv(p.type).has(x))), mine, t) : null
        if (!b.v.scheme) b.v.type = t
        // A local value used at one type keeps its monotype (it's shared, not re-evaluated).
        b.generalized = !!b.v.scheme && b.v.scheme.vars.length > 0
      }
    }
    for (const b of binds) if (b.sig) checkAgainst(b.expr, b.sig.scheme, outer, b.span, b.v)
  }

  /** Check `e` against a signature scheme: rigid variables, its constraints given. */
  function checkAgainst(e, sch, outer, span, self) {
    const skolems = new Map(sch.vars.map((v) => [v, tcon(`!${v}#${++skolemSerial}`)]))
    const rigid = (t) => (t.kind === 'var' ? skolems.get(t.id) ?? t : t.kind === 'fun' ? tfun(rigid(t.from), rigid(t.to)) : t.kind === 'app' ? tapp(rigid(t.fn), rigid(t.arg)) : t)
    const type = rigid(sch.type)
    const given = sch.preds.map((p) => pred(p.cls, rigid(p.type)))
    if (self?.instanceSelf) given.push(self.instanceSelf)
    const wanted = []
    const t = infer(e, wanted)
    unifyAt(type, t, e.span, (want, have) => `시그니처 ${showHsScheme(sch.preds, sch.type)} 와 본문의 타입이 맞지 않습니다: ${want} 가 필요한데 ${have} 입니다.${/!/.test(JSON.stringify(apply(t))) ? '' : ''}`)
    const env = envVars()
    const isSkolem = (x) => x.kind === 'con' && x.name.startsWith('!')
    const hasSkolem = (x) => (x.kind === 'con' ? isSkolem(x) : x.kind === 'fun' ? hasSkolem(x.from) || hasSkolem(x.to) : x.kind === 'app' ? hasSkolem(x.fn) || hasSkolem(x.arg) : false)
    let rest = []
    for (const w of reduceAtLenient(wanted)) {
      const p = pred(w.p.cls, apply(w.p.type))
      const vs = [...ftv(p.type)]
      if (vs.length && vs.every((v) => env.has(v))) { outer.push(w); continue }
      if (entails(given, p)) continue
      if (vs.length && !hasSkolem(p.type)) { rest.push(w); continue }
      const n = namer()
      fail(`시그니처의 문맥으로 ${classLabel(p.cls)} ${showHsType(p.type, n)} 를 보장할 수 없습니다 (Could not deduce). 시그니처에 ${classLabel(p.cls)} 제약을 추가하세요.`, w.span)
    }
    rest = defaultAmbiguous(rest)
    for (const w of rest) {
      const p = pred(w.p.cls, apply(w.p.type))
      if (!entails(given, p) && ![...ftv(p.type)].every((v) => env.has(v))) {
        try { if (reduce([p]).length) throw new ContextError(p) } catch {
          const n = namer()
          fail(`${classLabel(p.cls)} ${showHsType(p.type, n)} 인스턴스가 없습니다.`, w.span)
        }
      }
    }
    // A rigid variable must not have been fixed to a concrete type.
    void span
  }
  function reduceAtLenient(wanted) {
    const out = []
    for (const w of wanted) {
      const p = pred(w.p.cls, apply(w.p.type))
      try { for (const q of reduce([p])) out.push({ p: q, span: w.span }) } catch (error) {
        if (!(error instanceof ContextError)) throw error
        const n = namer()
        const bad = error.pred
        if (/!/.test(JSON.stringify(bad.type))) { out.push({ p: bad, span: w.span }); continue }
        fail(`${classLabel(bad.cls)} ${showHsType(bad.type, n)} 인스턴스가 없습니다 (No instance for ${classLabel(bad.cls)} ${showHsType(bad.type, n)}).${bad.cls === 'Show' && bad.type.kind === 'fun' ? ' 함수는 보여 줄 수 없습니다.' : ''}`, w.span)
      }
    }
    return out
  }

  // Globals: signatures first, then the unsigned ones by dependency.
  const topDeferred = []
  function inferGlobalGroup(members) {
    for (const g of members) { g.mono = freshVar(); g.inferring = true }
    const wanted = []
    for (const g of members) {
      file = g.file
      unifyAt(g.mono, infer(g.core, wanted), g.core.span)
    }
    const restricted = members.some((g) => !isLambda(g.core))
    const { quantify, retained, deferred } = generalize(members.map((g) => g.mono), wanted, restricted)
    // Ambiguous constraints (on variables the type doesn't mention) default now.
    const typeVars = new Set(members.flatMap((g) => [...ftv(apply(g.mono))]))
    const ambiguous = deferred.filter((w) => [...ftv(apply(w.p.type))].some((v) => !typeVars.has(v)))
    file = members[0].file
    defaultAmbiguous(ambiguous)
    topDeferred.push(...deferred.filter((w) => !ambiguous.includes(w)).map((w) => ({ ...w, file: members[0].file })))
    for (const g of members) {
      const t = apply(g.mono)
      const mine = retained.filter((p) => [...ftv(p.type)].some((x) => ftv(t).has(x)))
      g.scheme = scheme(quantify.filter((x) => ftv(t).has(x)), mine, t)
      g.inferring = false
      g.mono = null
    }
  }
  const all = [...program.globals.values()]
  const unsigned = all.filter((g) => !g.sig)
  const unsignedSet = new Set(unsigned.map((g) => g.key))
  const byKey = new Map(all.map((g) => [g.key, g]))
  for (const comp of sccs(unsigned.map((g) => g.key), (k) => [...globalRefs(byKey.get(k).core)].filter((x) => unsignedSet.has(x)))) {
    const members = comp.map((k) => byKey.get(k)).filter((g) => !g.scheme)
    if (members.length) inferGlobalGroup(members)
  }
  for (const g of all.filter((x) => x.sig)) {
    file = g.file
    const outer = []
    checkAgainst(g.core, g.sig.scheme, outer, g.span, g.sig.self ? { instanceSelf: g.sig.self } : null)
    g.scheme = g.sig.scheme
    topDeferred.push(...outer.map((w) => ({ ...w, file: g.file })))
  }
  // The monomorphism restriction's leftovers: what the rest of the module didn't fix defaults now.
  if (topDeferred.length) {
    file = topDeferred[0].file
    defaultAmbiguous(topDeferred)
    for (const g of all) if (g.scheme && !g.sig) g.scheme = scheme(g.scheme.vars.filter((v) => ftv(apply(g.scheme.type)).has(v)), g.scheme.preds.map((p) => pred(p.cls, apply(p.type))).filter((p) => ftv(p.type).size), apply(g.scheme.type))
  }
  // main must be an IO action.
  for (const g of all) if (g.name === 'main' && g.moduleName === 'Main') {
    file = g.file
    unifyAt(IO(freshVar()), instantiate(g.scheme).type, g.nameSpan, (_, have) => `main 은 IO 동작이어야 합니다 (main :: IO ()). 지금 타입: ${have}`)
  }
  // Everything's type, resolved.
  const resolveAll = (e) => {
    if (!e || typeof e !== 'object') return
    if (e.type) e.type = apply(e.type)
    if (e.scrutTypes) e.scrutTypes = e.scrutTypes.map(apply)
    if (e.c === 'lam') e.params.forEach((p) => { if (p.type) p.type = apply(p.type) })
    if (e.c === 'let') e.binds.forEach((b) => { if (b.v.type) b.v.type = apply(b.v.type); if (b.v.scheme) b.v.scheme = { ...b.v.scheme, type: apply(b.v.scheme.type), preds: b.v.scheme.preds.map((p) => pred(p.cls, apply(p.type))) }; resolveAll(b.expr) })
    if (e.c === 'match') e.rows.forEach((r) => { r.binders.forEach((v) => { if (v.type) v.type = apply(v.type) }); r.pats.forEach(resolvePattern); resolveAll(r.body) })
    for (const k of ['fn', 'arg', 'body', 'cond', 'then', 'else', 'e', 'op']) if (e[k] && e.c) resolveAll(e[k])
    if (e.c === 'match') e.scruts.forEach(resolveAll)
    if (e.c === 'list') e.items.forEach(resolveAll)
  }
  const resolvePattern = (p) => { if (p.type) p.type = apply(p.type); (p.args || []).forEach(resolvePattern); if (p.pat) resolvePattern(p.pat) }
  for (const g of all) resolveAll(g.core)
  program.subst = subst
}
