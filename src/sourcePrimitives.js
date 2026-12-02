// Primitives behind the Prelude and base functions that Haskell source code
// uses beyond the app's own builtins (hsPrelude.js names them): list and
// string functions, Data.Char/Maybe/Either, the Enum/Bounded/Read methods
// (dispatched on their dictionary's type), numeric extras, and IO helpers.
// Lazy wherever Haskell's are: a thunk is forced only when the result needs it.
//
// `h` is the evaluator's toolkit (see evaluator.js `sourceBuiltinsFor`).

export function sourceBuiltins(h) {
  const { force, delay, now, list, num, bool, cons, nil, just, nothing, pair, left, right, ordering, unit, fromJsString, jsString, applyValue, invoke, toClass, eqAt, cmpAt, fmapAt, fn, ioAction, fromIntegerVia, listItems, fromItems, takeList, EvalError, appendList, mapList, isData, intOf, intResult, enumValues, writtenMethod, minusAt } = h
  const fail = (message) => { throw new EvalError(message) }
  const items = (t) => listItems(t)
  const chars = (t) => jsString(t)
  const str = (s) => fromJsString(s)
  const lazyList = (gen) => gen()
  const charOf = (t) => {
    const c = force(t)
    if (typeof c !== 'string') fail(`Expected a Char, got ${String(c)}`)
    return c
  }
  const truthy = (f, x) => bool(delay(() => applyValue(f, [x])))
  const headOf = (key) => key.slice(key.indexOf('@') + 1)
  const triple = (a, b, c) => ({ kind: 'data', type: '(,,)', ctor: '(,,)', ctorIndex: 0, args: [a, b, c] })
  const big = (v) => (typeof v === 'bigint' ? v : BigInt(v))

  // ---- Enum / Bounded / Read: the dictionary names the type ---------------
  const BUILTIN_ORDER = { Bool: [false, true], Ordering: [-1, 0, 1].map((c) => ordering(c)), '()': [unit] }
  // A declared enumeration (deriving Enum/Bounded): its constructors in order.
  const ENUM_ORDER = new Proxy(BUILTIN_ORDER, { get: (o, head) => o[head] ?? enumValues(head) })
  function fromEnumAt(d, v) {
    const head = headOf(d.key)
    if (head === 'Char') return charOf(now(v)).codePointAt(0)
    if (head === 'Bool') return force(now(v)) ? 1 : 0
    if (head === 'Ordering' || head === '()' || ENUM_ORDER[head]) return force(now(v)).ctorIndex
    if (head === 'Double' || head === 'Float') return Math.trunc(num(now(v)))
    return force(now(v))
  }
  function toEnumAt(d, n) {
    const head = headOf(d.key)
    const i = Number(n)
    if (head === 'Char') { if (i < 0 || i > 0x10ffff) fail(`Prelude.chr: bad argument: ${n}`); return String.fromCodePoint(i) }
    if (ENUM_ORDER[head]) { const v = ENUM_ORDER[head][i]; if (v === undefined) fail(`Prelude.toEnum: bad argument ${n} for ${head}`); return v }
    if (head === 'Int' || head === 'Integer') return intResult(head, big(n))
    return Number(n)
  }
  const isIntegral = (head) => head === 'Int' || head === 'Integer'
  function enumFrom(d, from, step, to) { // step/to: thunks or null
    const head = headOf(d.key)
    if (head === 'Double' || head === 'Float') {
      const a = num(from)
      const s = step ? num(step) - a : 1
      const limit = to ? num(to) + s / 2 : null
      const go = (k) => { const x = a + k * s; return limit !== null && (s >= 0 ? x > limit : x < limit) ? nil : cons(now(x), delay(() => go(k + 1))) }
      return go(0)
    }
    if (isIntegral(head)) {
      const a = big(force(from))
      const s = step ? big(force(step)) - a : 1n
      const z = to ? big(force(to)) : null
      if (s === 0n && z !== null && z < a) return nil
      const go = (x) => (z !== null && (s >= 0n ? x > z : x < z) ? nil : cons(now(intResult(head, x)), delay(() => go(x + s))))
      return go(a)
    }
    const a = fromEnumAt(d, force(from))
    const s = step ? fromEnumAt(d, force(step)) - a : 1
    const max = head === 'Char' ? 0x10ffff : ENUM_ORDER[head]?.length - 1
    const z = to ? fromEnumAt(d, force(to)) : max
    const go = (x) => ((s >= 0 ? x > z : x < z) || x < 0 || x > max ? nil : cons(now(toEnumAt(d, x)), delay(() => go(x + s))))
    return go(a)
  }
  const BOUNDS = { Int: [-(2n ** 63n), 2n ** 63n - 1n], Char: ['\0', '\u{10FFFF}'], Bool: [false, true], Ordering: [ordering(-1), ordering(1)], '()': [unit, unit] }
  function bound(d, which) {
    const head = headOf(d.key)
    const order = ENUM_ORDER[head]
    const b = BOUNDS[head] ?? (order ? [order[0], order[order.length - 1]] : null)
    if (!b) fail(`${head} has no Bounded instance`)
    return head === 'Int' ? intResult('Int', b[which]) : b[which]
  }

  // Read: a small reader for the Prelude's Read instances.
  function reader(d, s, i) {
    const head = headOf(d.key)
    const ws = () => { while (/\s/.test(s[i] || '')) i++ }
    ws()
    if (isIntegral(head) || head === 'Double' || head === 'Float' || head === 'Word' || head === 'Natural') {
      const m = /^(-?\s*)(\d+(\.\d+)?([eE][+-]?\d+)?)/.exec(s.slice(i)) || (s[i] === '(' ? null : null)
      if (s[i] === '(') { const r = reader(d, s, i + 1); if (!r) return null; let j = r.i; while (/\s/.test(s[j] || '')) j++; return s[j] === ')' ? { value: r.value, i: j + 1 } : null }
      if (!m) return null
      const text = m[0].replace(/\s/g, '')
      if (isIntegral(head)) { if (/[.eE]/.test(m[2])) return null; return { value: intResult(head, BigInt(text)), i: i + m[0].length } }
      return { value: Number(text), i: i + m[0].length }
    }
    if (head === 'Bool') {
      if (s.startsWith('True', i)) return { value: true, i: i + 4 }
      if (s.startsWith('False', i)) return { value: false, i: i + 5 }
      return null
    }
    if (head === 'Char') {
      const m = /^'(\\.|[^'\\])'/u.exec(s.slice(i))
      return m ? { value: m[1].length > 1 ? { n: '\n', t: '\t', '\\': '\\', "'": "'" }[m[1][1]] ?? m[1][1] : m[1], i: i + m[0].length } : null
    }
    if (head === '()') return s.startsWith('()', i) ? { value: unit, i: i + 2 } : null
    if (head === 'List') {
      const elem = d.sub[0]
      if (elem && headOf(elem.key) === 'Char' && s[i] === '"') {
        let out = ''
        let j = i + 1
        while (j < s.length && s[j] !== '"') { if (s[j] === '\\') { j++; out += { n: '\n', t: '\t' }[s[j]] ?? s[j] } else out += s[j]; j++ }
        return s[j] === '"' ? { value: str(out), i: j + 1 } : null
      }
      if (s[i] !== '[') return null
      i++
      const vals = []
      ws()
      if (s[i] === ']') return { value: nil, i: i + 1 }
      for (;;) {
        const r = reader(elem, s, i)
        if (!r) return null
        vals.push(now(r.value))
        i = r.i
        ws()
        if (s[i] === ',') { i++; continue }
        if (s[i] === ']') return { value: fromItems(vals), i: i + 1 }
        return null
      }
    }
    if (head === '(,)') {
      if (s[i] !== '(') return null
      const a = reader(d.sub[0], s, i + 1)
      if (!a) return null
      let j = a.i
      while (/\s/.test(s[j] || '')) j++
      if (s[j] !== ',') return null
      const b = reader(d.sub[1], s, j + 1)
      if (!b) return null
      j = b.i
      while (/\s/.test(s[j] || '')) j++
      return s[j] === ')' ? { value: pair(now(a.value), now(b.value)), i: j + 1 } : null
    }
    fail(`${head}에는 Read 인스턴스가 없습니다.`)
  }
  function readWhole(d, t) {
    const s = chars(t)
    const r = reader(d, s, 0)
    if (!r || s.slice(r.i).trim()) return null
    return r.value
  }

  // ---- Integral helpers -----------------------------------------------------
  const intHead = (d) => headOf(d.key)
  const quotRemOf = (d, x, y) => {
    const head = intHead(d)
    const a = big(force(x)), b = big(force(y))
    if (b === 0n) fail('divide by zero')
    return [intResult(head, a / b), intResult(head, a % b)]
  }
  const gcdBig = (a, b) => { a = a < 0n ? -a : a; b = b < 0n ? -b : b; while (b) [a, b] = [b, a % b]; return a }

  const listOr = (t, empty) => { const l = list(t); if (l.ctorIndex === 0) fail(empty); return l }
  const B = {
    // Constructors and constants.
    trueB: [0, () => true], falseB: [0, () => false], otherwiseB: [0, () => true],
    ordLT: [0, () => ordering(-1)], ordEQ: [0, () => ordering(0)], ordGT: [0, () => ordering(1)],
    ...Object.fromEntries([3, 4, 5, 6, 7].map((n) => [`tuple${n}`, [n, (...args) => ({ kind: 'data', type: `(${','.repeat(n - 1)})`, ctor: `(${','.repeat(n - 1)})`, ctorIndex: 0, args: args.slice(0, n) })]])),
    left: [1, (x) => left(x)], right: [1, (x) => right(x)],
    // Lists.
    headL: [1, (xs) => force(listOr(xs, 'Prelude.head: empty list').args[0])],
    tailL: [1, (xs) => force(listOr(xs, 'Prelude.tail: empty list').args[1])],
    lastL: [1, (xs) => { let l = listOr(xs, 'Prelude.last: empty list'); for (;;) { const n = list(l.args[1]); if (n.ctorIndex === 0) return force(l.args[0]); l = n } }],
    initL: [1, (xs) => { listOr(xs, 'Prelude.init: empty list'); const go = (t) => { const l = list(t); const n = list(l.args[1]); return n.ctorIndex === 0 ? nil : cons(l.args[0], delay(() => go(l.args[1]))) }; return go(xs) }],
    indexL: [2, (xs, n) => {
      let k = Number(force(n))
      if (k < 0) fail('Prelude.!!: negative index')
      for (let l = list(xs); ; l = list(l.args[1])) { if (l.ctorIndex === 0) fail('Prelude.!!: index too large'); if (k-- === 0) return force(l.args[0]) }
    }],
    foldr1L: [2, (f, xs) => { const all = items(xs); if (!all.length) fail('Prelude.foldr1: empty list'); return force(all.slice(0, -1).reduceRight((acc, x) => delay(() => applyValue(f, [x, acc])), all[all.length - 1])) }],
    foldl1L: [2, (f, xs) => { const l = listOr(xs, 'Prelude.foldl1: empty list'); let acc = l.args[0]; for (let r = list(l.args[1]); r.ctorIndex === 1; r = list(r.args[1])) { const a = acc, x = r.args[0]; acc = delay(() => applyValue(f, [a, x])) } return acc }],
    foldlStrict: [3, (f, z, xs) => { let acc = force(z); for (let l = list(xs); l.ctorIndex === 1; l = list(l.args[1])) acc = force(applyValue(f, [now(acc), l.args[0]])); return acc }],
    scanlL: [3, (f, z, xs) => { const go = (acc, t) => cons(acc, delay(() => { const l = list(t); return l.ctorIndex === 0 ? nil : go(delay(() => applyValue(f, [acc, l.args[0]])), l.args[1]) })); return go(z, xs) }],
    scanl1L: [2, (f, xs) => { const l = list(xs); if (l.ctorIndex === 0) return nil; return B.scanlL[1](f, l.args[0], l.args[1]) }],
    scanrL: [3, (f, z, xs) => { const all = items(xs); let out = cons(z, now(nil)); let acc = z; for (let i = all.length - 1; i >= 0; i--) { const a = acc, x = all[i]; acc = delay(() => applyValue(f, [x, a])); out = cons(acc, now(out)) } return out }],
    scanr1L: [2, (f, xs) => { const all = items(xs); if (!all.length) return nil; let acc = all[all.length - 1]; let out = cons(acc, now(nil)); for (let i = all.length - 2; i >= 0; i--) { const a = acc, x = all[i]; acc = delay(() => applyValue(f, [x, a])); out = cons(acc, now(out)) } return out }],
    iterateL: [2, (f, x) => { const go = (v) => cons(v, delay(() => go(delay(() => applyValue(f, [v]))))); return go(x) }],
    repeatL: [1, (x) => { const cell = cons(x, null); cell.args[1] = now(cell); return cell }],
    cycleL: [1, (xs) => { listOr(xs, 'Prelude.cycle: empty list'); const go = (t) => { const l = list(t); return l.ctorIndex === 0 ? go(xs) : cons(l.args[0], delay(() => go(l.args[1]))) }; return go(xs) }],
    takeWhileL: [2, (p, xs) => { const go = (t) => { const l = list(t); return l.ctorIndex === 1 && truthy(p, l.args[0]) ? cons(l.args[0], delay(() => go(l.args[1]))) : nil }; return go(xs) }],
    dropWhileL: [2, (p, xs) => { let l = list(xs); while (l.ctorIndex === 1 && truthy(p, l.args[0])) l = list(l.args[1]); return l }],
    dropWhileEndL: [2, (p, xs) => { const all = items(xs); let n = all.length; while (n > 0 && truthy(p, all[n - 1])) n--; return fromItems(all.slice(0, n)) }],
    spanL: [2, (p, xs) => { const all = []; let l = list(xs); while (l.ctorIndex === 1 && truthy(p, l.args[0])) { all.push(l.args[0]); l = list(l.args[1]) } return pair(now(fromItems(all)), now(l)) }],
    breakL: [2, (p, xs) => { const all = []; let l = list(xs); while (l.ctorIndex === 1 && !truthy(p, l.args[0])) { all.push(l.args[0]); l = list(l.args[1]) } return pair(now(fromItems(all)), now(l)) }],
    notElemL: [2, (x, xs, [d]) => !items(xs).some((y) => eqAt(d, x, y))],
    zip3L: [3, (a, b, c) => { const go = (x, y, z) => { const p = list(x), q = list(y), r = list(z); return p.ctorIndex && q.ctorIndex && r.ctorIndex ? cons(now(triple(p.args[0], q.args[0], r.args[0])), delay(() => go(p.args[1], q.args[1], r.args[1]))) : nil }; return go(a, b, c) }],
    zipWith3L: [4, (f, a, b, c) => { const go = (x, y, z) => { const p = list(x), q = list(y), r = list(z); return p.ctorIndex && q.ctorIndex && r.ctorIndex ? cons(delay(() => applyValue(f, [p.args[0], q.args[0], r.args[0]])), delay(() => go(p.args[1], q.args[1], r.args[1]))) : nil }; return go(a, b, c) }],
    unzipL: [1, (xs) => pair(delay(() => mapList(now(fn('fst')), xs)), delay(() => mapList(now(fn('snd')), xs)))],
    unzip3L: [1, (xs) => { const part = (i) => fromItems(items(xs).map((t) => delay(() => force(force(t).args[i])))); return triple(delay(() => part(0)), delay(() => part(1)), delay(() => part(2))) }],
    andL: [1, (xs) => { for (let l = list(xs); l.ctorIndex === 1; l = list(l.args[1])) if (!bool(l.args[0])) return false; return true }],
    orL: [1, (xs) => { for (let l = list(xs); l.ctorIndex === 1; l = list(l.args[1])) if (bool(l.args[0])) return true; return false }],
    maximumL: [1, (xs, [d]) => { const all = items(xs); if (!all.length) fail('Prelude.maximum: empty list'); return force(all.reduce((m, x) => (cmpAt(d, x, m) >= 0 ? x : m))) }],
    minimumL: [1, (xs, [d]) => { const all = items(xs); if (!all.length) fail('Prelude.minimum: empty list'); return force(all.reduce((m, x) => (cmpAt(d, x, m) < 0 ? x : m))) }],
    maximumByL: [2, (c, xs) => { const all = items(xs); if (!all.length) fail('List.maximumBy: empty list'); return force(all.reduce((m, x) => (force(applyValue(c, [x, m])).ctorIndex >= 1 ? x : m))) }],
    minimumByL: [2, (c, xs) => { const all = items(xs); if (!all.length) fail('List.minimumBy: empty list'); return force(all.reduce((m, x) => (force(applyValue(c, [x, m])).ctorIndex === 0 ? x : m))) }],
    linesS: [1, (t) => { const s = chars(t); if (!s) return nil; const parts = s.split('\n'); if (s.endsWith('\n')) parts.pop(); return fromItems(parts.map((p) => now(str(p)))) }],
    wordsS: [1, (t) => fromItems(chars(t).split(/\s+/).filter(Boolean).map((p) => now(str(p))))],
    unlinesS: [1, (t) => str(items(t).map((x) => `${chars(x)}\n`).join(''))],
    unwordsS: [1, (t) => str(items(t).map(chars).join(' '))],
    sortOnL: [2, (f, xs, [d]) => { const keyed = items(xs).map((x) => [delay(() => applyValue(f, [x])), x]); return fromItems(keyed.sort((a, b) => cmpAt(d, a[0], b[0])).map((p) => p[1])) }],
    insertL: [2, (x, xs, [d]) => { const all = items(xs); const i = all.findIndex((y) => cmpAt(d, x, y) <= 0); all.splice(i < 0 ? all.length : i, 0, x); return fromItems(all) }],
    nubL: [1, (xs, [d]) => { const go = (t, seen) => { let l = list(t); while (l.ctorIndex === 1 && seen.some((s) => eqAt(d, s, l.args[0]))) l = list(l.args[1]); if (l.ctorIndex === 0) return nil; const x = l.args[0]; return cons(x, delay(() => go(l.args[1], [...seen, x]))) }; return go(xs, []) }],
    nubByL: [2, (eq, xs) => { const out = []; for (const x of items(xs)) if (!out.some((y) => bool(delay(() => applyValue(eq, [y, x]))))) out.push(x); return fromItems(out) }],
    groupL: [1, (xs, [d]) => groupWith((a, b) => eqAt(d, a, b), xs)],
    groupByL: [2, (eq, xs) => groupWith((a, b) => bool(delay(() => applyValue(eq, [a, b]))), xs)],
    partitionL: [2, (p, xs) => { const all = items(xs); return pair(now(fromItems(all.filter((x) => truthy(p, x)))), now(fromItems(all.filter((x) => !truthy(p, x))))) }],
    isPrefixOfL: [2, (a, b, [d]) => { let x = list(a), y = list(b); for (; x.ctorIndex === 1; x = list(x.args[1]), y = list(y.args[1])) { if (y.ctorIndex === 0 || !eqAt(d, x.args[0], y.args[0])) return false } return true }],
    isSuffixOfL: [2, (a, b, [d]) => { const x = items(a), y = items(b); if (x.length > y.length) return false; const off = y.length - x.length; return x.every((v, i) => eqAt(d, v, y[off + i])) }],
    isInfixOfL: [2, (a, b, [d]) => { const x = items(a), y = items(b); for (let s = 0; s + x.length <= y.length; s++) if (x.every((v, i) => eqAt(d, v, y[s + i]))) return true; return false }],
    stripPrefixL: [2, (a, b, [d]) => { let x = list(a), y = list(b); for (; x.ctorIndex === 1; x = list(x.args[1]), y = list(y.args[1])) { if (y.ctorIndex === 0 || !eqAt(d, x.args[0], y.args[0])) return nothing } return just(now(y)) }],
    intercalateL: [2, (sep, xss) => { const all = items(xss); const out = []; all.forEach((xs, i) => { if (i) out.push(...items(sep)); out.push(...items(xs)) }); return fromItems(out) }],
    intersperseL: [2, (sep, xs) => { const out = []; items(xs).forEach((x, i) => { if (i) out.push(sep); out.push(x) }); return fromItems(out) }],
    transposeL: [1, (xss) => { const rows = items(xss).map(items); const n = Math.max(0, ...rows.map((r) => r.length)); return fromItems(Array.from({ length: n }, (_, i) => now(fromItems(rows.filter((r) => i < r.length).map((r) => r[i]))))) }],
    deleteL: [2, (x, xs, [d]) => { const all = items(xs); const i = all.findIndex((y) => eqAt(d, x, y)); if (i >= 0) all.splice(i, 1); return fromItems(all) }],
    diffL: [2, (a, b, [d]) => { const all = items(a); for (const y of items(b)) { const i = all.findIndex((x) => eqAt(d, x, y)); if (i >= 0) all.splice(i, 1) } return fromItems(all) }],
    unionL: [2, (a, b, [d]) => { const all = items(a); for (const y of items(b)) if (!all.some((x) => eqAt(d, x, y))) all.push(y); return fromItems(all) }],
    intersectL: [2, (a, b, [d]) => { const ys = items(b); return fromItems(items(a).filter((x) => ys.some((y) => eqAt(d, x, y)))) }],
    elemIndexL: [2, (x, xs, [d]) => { const i = items(xs).findIndex((y) => eqAt(d, x, y)); return i < 0 ? nothing : just(now(i)) }],
    elemIndicesL: [2, (x, xs, [d]) => fromItems(items(xs).flatMap((y, i) => (eqAt(d, x, y) ? [now(i)] : [])))],
    findIndexL: [2, (p, xs) => { let i = 0; for (let l = list(xs); l.ctorIndex === 1; l = list(l.args[1]), i++) if (truthy(p, l.args[0])) return just(now(i)); return nothing }],
    findL: [2, (p, xs) => { for (let l = list(xs); l.ctorIndex === 1; l = list(l.args[1])) if (truthy(p, l.args[0])) return just(l.args[0]); return nothing }],
    genericLengthL: [1, (xs, [d]) => fromIntegerVia(d, items(xs).length)],
    tailsL: [1, (xs) => { const go = (t) => { const l = list(t); return cons(now(l), l.ctorIndex === 0 ? now(nil) : delay(() => go(l.args[1]))) }; return go(xs) }],
    initsL: [1, (xs) => { const all = items(xs); return fromItems(all.map((_, i) => now(fromItems(all.slice(0, i)))).concat([now(fromItems(all))])) }],
    subsequencesL: [1, (xs) => { const all = items(xs); return fromItems(orderSubsequences(all).map((s) => now(fromItems(s)))) }],
    permutationsL: [1, (xs) => { const all = items(xs); if (all.length > 9) fail('permutations: 원소 9개까지 지원합니다.'); const perms = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p]))); return fromItems(perms(all).map((p) => now(fromItems(p)))) }],
    unfoldrL: [2, (f, b) => { const go = (seed) => { const m = force(applyValue(f, [seed])); if (m.ctorIndex === 0) return nil; const p = force(m.args[0]); return cons(p.args[0], delay(() => go(p.args[1]))) }; return go(b) }],
    // Data.Char.
    ordC: [1, (c) => charOf(c).codePointAt(0)],
    chrC: [1, (n) => { const i = Number(force(n)); if (i < 0 || i > 0x10ffff) fail(`Prelude.chr: bad argument: ${i}`); return String.fromCodePoint(i) }],
    toUpperC: [1, (c) => charOf(c).toUpperCase().length === 1 ? charOf(c).toUpperCase() : charOf(c)],
    toLowerC: [1, (c) => charOf(c).toLowerCase().length === 1 ? charOf(c).toLowerCase() : charOf(c)],
    isDigitC: [1, (c) => /^[0-9]$/.test(charOf(c))], isAlphaC: [1, (c) => /^\p{L}$/u.test(charOf(c))], isSpaceC: [1, (c) => /^\s$/.test(charOf(c))],
    isUpperC: [1, (c) => /^\p{Lu}$/u.test(charOf(c))], isLowerC: [1, (c) => /^\p{Ll}$/u.test(charOf(c))], isAlphaNumC: [1, (c) => /^[\p{L}\p{N}]$/u.test(charOf(c))],
    isPunctuationC: [1, (c) => /^\p{P}$/u.test(charOf(c))], isHexDigitC: [1, (c) => /^[0-9a-fA-F]$/.test(charOf(c))], isOctDigitC: [1, (c) => /^[0-7]$/.test(charOf(c))],
    isAsciiC: [1, (c) => charOf(c).codePointAt(0) < 128], isControlC: [1, (c) => /^\p{Cc}$/u.test(charOf(c))], isPrintC: [1, (c) => !/^[\p{Cc}\p{Cs}\p{Cn}]$/u.test(charOf(c))],
    digitToIntC: [1, (c) => { const v = parseInt(charOf(c), 16); if (Number.isNaN(v)) fail(`Char.digitToInt: not a digit ${JSON.stringify(charOf(c))}`); return v }],
    intToDigitC: [1, (n) => { const i = Number(force(n)); if (i < 0 || i > 15) fail(`Char.intToDigit: not a digit ${i}`); return i.toString(16) }],
    // Data.Maybe, Data.Either.
    fromMaybeM: [2, (z, m) => { const v = force(m); return v.ctorIndex === 0 ? force(z) : force(v.args[0]) }],
    isJustM: [1, (m) => force(m).ctorIndex === 1], isNothingM: [1, (m) => force(m).ctorIndex === 0],
    fromJustM: [1, (m) => { const v = force(m); if (v.ctorIndex === 0) fail('Maybe.fromJust: Nothing'); return force(v.args[0]) }],
    catMaybesM: [1, (xs) => { const go = (t) => { let l = list(t); while (l.ctorIndex === 1 && force(l.args[0]).ctorIndex === 0) l = list(l.args[1]); if (l.ctorIndex === 0) return nil; const rest = l.args[1]; return cons(force(l.args[0]).args[0], delay(() => go(rest))) }; return go(xs) }],
    mapMaybeM: [2, (f, xs) => { const go = (t) => { for (let l = list(t); l.ctorIndex === 1; l = list(l.args[1])) { const m = force(applyValue(f, [l.args[0]])); if (m.ctorIndex === 1) { const rest = l.args[1]; return cons(m.args[0], delay(() => go(rest))) } } return nil }; return go(xs) }],
    maybeToListM: [1, (m) => { const v = force(m); return v.ctorIndex === 0 ? nil : cons(v.args[0], now(nil)) }],
    listToMaybeM: [1, (xs) => { const l = list(xs); return l.ctorIndex === 0 ? nothing : just(l.args[0]) }],
    eitherF: [3, (f, g, e) => { const v = force(e); return applyValue(v.ctorIndex === 0 ? f : g, [v.args[0]]) }],
    leftsE: [1, (xs) => fromItems(items(xs).map(force).filter((v) => v.ctorIndex === 0).map((v) => v.args[0]))],
    rightsE: [1, (xs) => fromItems(items(xs).map(force).filter((v) => v.ctorIndex === 1).map((v) => v.args[0]))],
    isLeftE: [1, (e) => force(e).ctorIndex === 0], isRightE: [1, (e) => force(e).ctorIndex === 1],
    fromLeftE: [2, (z, e) => { const v = force(e); return v.ctorIndex === 0 ? force(v.args[0]) : force(z) }],
    fromRightE: [2, (z, e) => { const v = force(e); return v.ctorIndex === 1 ? force(v.args[0]) : force(z) }],
    partitionEithersE: [1, (xs) => { const all = items(xs).map(force); return pair(now(fromItems(all.filter((v) => v.ctorIndex === 0).map((v) => v.args[0]))), now(fromItems(all.filter((v) => v.ctorIndex === 1).map((v) => v.args[0])))) }],
    // Functions.
    flipF: [3, (f, x, y) => applyValue(f, [y, x])],
    applyStrict: [2, (f, x) => { force(x); return applyValue(f, [x]) }],
    seqF: [2, (a, b) => { force(a); return force(b) }],
    untilF: [3, (p, f, x) => { let v = x; for (let i = 0; !truthy(p, v); i++) { if (i > 1e7) fail('until: 반복이 너무 많습니다.'); const cur = v; v = now(force(applyValue(f, [cur]))) } return force(v) }],
    errorF: [1, (msg) => fail(chars(msg))],
    undefinedF: [0, () => fail('Prelude.undefined')],
    holeF: [0, () => fail('구멍 _: 아직 채우지 않은 자리입니다 (Found hole: _)')],
    curryF: [3, (f, x, y) => applyValue(f, [now(pair(x, y))])],
    uncurryF: [2, (f, p) => { const v = force(p); return applyValue(f, [v.args[0], v.args[1]]) }],
    onF: [4, (g, f, x, y) => applyValue(g, [delay(() => applyValue(f, [x])), delay(() => applyValue(f, [y]))])],
    revApply: [2, (x, f) => applyValue(f, [x])],
    fixF: [1, (f) => { const t = delay(() => applyValue(f, [t])); return force(t) }],
    comparingO: [3, (f, x, y, [d]) => ordering(cmpAt(d, delay(() => applyValue(f, [x])), delay(() => applyValue(f, [y]))))],
    bindFlip: [2, (k, m, [d]) => invoke(d, 'bind', [m, k])],
    apLeft: [2, (a, b, [d]) => invoke(toClass(d, 'Applicative'), 'ap', [delay(() => fmapAt(d, now(fn('constFn')), a)), b])],
    liftA2: [3, (f, a, b, [d]) => invoke(toClass(d, 'Applicative'), 'ap', [delay(() => fmapAt(d, f, a)), b])],
    fmapFlip: [2, (x, f, [d]) => fmapAt(d, f, x)],
    constMapFlip: [2, (x, y, [d]) => fmapAt(d, now(fn('constFn', y)), x)],
    traceD: [2, (msg, x) => force(x)],
    // Numbers.
    // Haskell's Num abs/signum: a written instance's own, else by the number's sign.
    absN: [1, (x, [d]) => {
      const r = toClass(d, 'Ring')
      if (writtenMethod(r, 'abs')) return invoke(r, 'abs', [x])
      const v = force(x)
      if (typeof v === 'bigint') return v < 0n ? invoke(toClass(d, 'AddGroup'), 'negate', [x]) : v
      if (typeof v !== 'number') fail(`abs: ${headOf(d.key)}에는 abs가 정의되지 않았습니다.`)
      return Math.abs(v)
    }],
    signum: [1, (x, [d]) => {
      const r = toClass(d, 'Ring')
      if (writtenMethod(r, 'signum')) return invoke(r, 'signum', [x])
      const v = force(x); const s = typeof v === 'bigint' ? (v > 0n ? 1 : v < 0n ? -1 : 0) : Math.sign(v); return fromIntegerVia(d, s) }],
    quot: [2, (x, y, [d]) => quotRemOf(d, x, y)[0]],
    rem: [2, (x, y, [d]) => quotRemOf(d, x, y)[1]],
    quotRem: [2, (x, y, [d]) => { const [q, r] = quotRemOf(d, x, y); return pair(now(q), now(r)) }],
    divMod: [2, (x, y, [d]) => pair(delay(() => invoke(d, 'div', [x, y])), delay(() => invoke(d, 'mod', [x, y])))],
    power: [2, (x, n, [d, e]) => {
      let k = big(force(n))
      if (k < 0n) fail('Negative exponent')
      const times = toClass(d, 'MulSemigroup')
      let result = null, base = force(x)
      for (; k > 0n; k >>= 1n) {
        if (k & 1n) result = result === null ? base : invoke(times, 'times', [now(result), now(base)])
        if (k > 1n) base = invoke(times, 'times', [now(base), now(base)])
      }
      void e
      return result === null ? invoke(toClass(d, 'MulMonoid'), 'mulOne', []) : result
    }],
    powerFrac: [2, (x, n, [d]) => { const k = Number(force(n)); const v = num(x) ** k; return fromRationalLike(d, v) }],
    powerFloat: [2, (x, y) => num(x) ** num(y)],
    expF: [1, (x) => Math.exp(num(x))], logF: [1, (x) => Math.log(num(x))], sinF: [1, (x) => Math.sin(num(x))], cosF: [1, (x) => Math.cos(num(x))], tanF: [1, (x) => Math.tan(num(x))],
    asinF: [1, (x) => Math.asin(num(x))], acosF: [1, (x) => Math.acos(num(x))], atanF: [1, (x) => Math.atan(num(x))], sinhF: [1, (x) => Math.sinh(num(x))], coshF: [1, (x) => Math.cosh(num(x))], tanhF: [1, (x) => Math.tanh(num(x))],
    piF: [0, () => Math.PI], logBaseF: [2, (b, x) => Math.log(num(x)) / Math.log(num(b))], atan2F: [2, (y, x) => Math.atan2(num(y), num(x))],
    isNaNF: [1, (x) => Number.isNaN(num(x))], isInfiniteF: [1, (x) => !Number.isFinite(num(x)) && !Number.isNaN(num(x))],
    gcdI: [2, (x, y, [d]) => intResult(intHead(d), gcdBig(big(force(x)), big(force(y))))],
    lcmI: [2, (x, y, [d]) => { const a = big(force(x)), b = big(force(y)); if (!a || !b) return intResult(intHead(d), 0n); const l = (a * b) / gcdBig(a, b); return intResult(intHead(d), l < 0n ? -l : l) }],
    evenI: [1, (x) => big(force(x)) % 2n === 0n], oddI: [1, (x) => big(force(x)) % 2n !== 0n],
    subtractN: [2, (x, y, [d]) => minusAt(d, y, x)],
    // Enum, Bounded, Read (the dictionary names the type).
    succE: [1, (x, [d]) => { const head = headOf(d.key); if (isIntegral(head)) return intResult(head, big(force(x)) + 1n); if (head === 'Double' || head === 'Float') return num(x) + 1; return toEnumAt(d, fromEnumAt(d, force(x)) + 1) }],
    predE: [1, (x, [d]) => { const head = headOf(d.key); if (isIntegral(head)) return intResult(head, big(force(x)) - 1n); if (head === 'Double' || head === 'Float') return num(x) - 1; return toEnumAt(d, fromEnumAt(d, force(x)) - 1) }],
    toEnumE: [1, (n, [d]) => toEnumAt(d, force(n))],
    fromEnumE: [1, (x, [d]) => fromEnumAt(d, force(x))],
    minBoundE: [0, ([d]) => bound(d, 0)], maxBoundE: [0, ([d]) => bound(d, 1)],
    enumFromE: [1, (a, [d]) => enumFrom(d, a, null, null)],
    enumFromThenE: [2, (a, b, [d]) => enumFrom(d, a, b, null)],
    enumFromToE: [2, (a, z, [d]) => enumFrom(d, a, null, z)],
    enumFromThenToE: [3, (a, b, z, [d]) => enumFrom(d, a, b, z)],
    readV: [1, (s, [d]) => { const v = readWhole(d, s); if (v === null) fail('Prelude.read: no parse'); return v }],
    readMaybeV: [1, (s, [d]) => { const v = readWhole(d, s); return v === null ? nothing : just(now(v)) }],
    // IO helpers.
    hFlushIO: [1, () => ioAction('Pure', [now(unit)])],
    hSetBufferingIO: [2, () => ioAction('Pure', [now(unit)])],
    hSetEchoIO: [2, () => ioAction('Pure', [now(unit)])],
    hPutStrLnIO: [2, (_h, s) => ioAction('PutStr', [delay(() => appendList(s, now(str('\n'))))])],
    hPutStrIO: [2, (_h, s) => ioAction('PutStr', [s])],
    hGetLineIO: [1, () => ioAction('GetLine', [])],
    isEOFIO: [0, () => ioAction('Pure', [now(false)])],
    getContentsIO: [0, () => ioAction('GetLine', [])],
    stdoutH: [0, () => ({ kind: 'data', type: 'Handle', ctor: 'stdout', ctorIndex: 0, args: [] })],
    stderrH: [0, () => ({ kind: 'data', type: 'Handle', ctor: 'stderr', ctorIndex: 1, args: [] })],
    stdinH: [0, () => ({ kind: 'data', type: 'Handle', ctor: 'stdin', ctorIndex: 2, args: [] })],
    noBuffering: [0, () => ({ kind: 'data', type: 'BufferMode', ctor: 'NoBuffering', ctorIndex: 0, args: [] })],
    lineBuffering: [0, () => ({ kind: 'data', type: 'BufferMode', ctor: 'LineBuffering', ctorIndex: 1, args: [] })],
    blockBuffering: [1, (m) => ({ kind: 'data', type: 'BufferMode', ctor: 'BlockBuffering', ctorIndex: 2, args: [m] })],
    randomRIO: [1, (range, [d]) => ioAction('Effect', [now(() => {
      const p = force(range)
      const head = headOf(d.key)
      if (isIntegral(head)) {
        const lo = big(force(p.args[0])), hi = big(force(p.args[1]))
        if (hi < lo) return intResult(head, lo)
        const span = Number(hi - lo + 1n)
        return intResult(head, lo + BigInt(Math.floor(Math.random() * span)))
      }
      const lo = num(p.args[0]), hi = num(p.args[1])
      return lo + Math.random() * (hi - lo)
    })])],
  }
  function fromRationalLike(d, v) { void d; return v }
  function groupWith(same, xs) {
    const go = (t) => {
      const l = list(t)
      if (l.ctorIndex === 0) return nil
      const x = l.args[0]
      const run = [x]
      let r = list(l.args[1])
      while (r.ctorIndex === 1 && same(x, r.args[0])) { run.push(r.args[0]); r = list(r.args[1]) }
      const rest = r
      return cons(now(fromItems(run)), delay(() => go(now(rest))))
    }
    return go(xs)
  }
  function orderSubsequences(all) { // Data.List order: [], [a], [b], [a,b], [c], …
    let out = [[]]
    for (const x of all) out = out.concat(out.map((s) => [...s, x]))
    return out
  }
  void lazyList; void isData; void takeList; void intOf
  return B
}
