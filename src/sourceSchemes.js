// Types of the primitives Haskell source code uses beyond the app's own
// builtins (sourcePrimitives.js; hsPrelude.js names them). Merged into
// builtinSchemes. Read, Enum, Bounded and Random are classes whose
// primitives look at the dictionary's type (they have no methods).
import { pred, scheme, tapp, tcon, tfun, tlist, ttuple, tvar } from './typeSystem.js'

const a = tvar('a'), b = tvar('b'), c = tvar('c'), d = tvar('d'), f = tvar('f'), m = tvar('m')
const Int = tcon('Int'), Bool = tcon('Bool'), Char = tcon('Char'), Ordering = tcon('Ordering'), Unit = tcon('()')
const String = tlist(Char)
const Maybe = (t) => tapp(tcon('Maybe'), t)
const Either = (x, y) => tapp(tapp(tcon('Either'), x), y)
const io = (t) => tapp(tcon('IO'), t)
const ap = (h, x) => tapp(h, x)
const t3 = (x, y, z) => tapp(tapp(tapp(tcon('(,,)'), x), y), z)
const fns = (...ts) => ts.reduceRight((acc, x) => tfun(x, acc))
const Handle = tcon('Handle'), BufferMode = tcon('BufferMode')
const listA = tlist(a)
const each = (names, sch) => Object.fromEntries(names.map((n) => [n, sch]))

export const SOURCE_SCHEMES = {
  fallthrough: scheme(['a'], [], a),
  trueB: scheme([], [], Bool), falseB: scheme([], [], Bool), otherwiseB: scheme([], [], Bool),
  ordLT: scheme([], [], Ordering), ordEQ: scheme([], [], Ordering), ordGT: scheme([], [], Ordering),
  tuple3: scheme(['a', 'b', 'c'], [], fns(a, b, c, t3(a, b, c))),
  ...Object.fromEntries([4, 5, 6, 7].map((n) => {
    const vs = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].slice(0, n)
    const ts = vs.map((v) => tvar(v))
    return [`tuple${n}`, scheme(vs, [], fns(...ts, ts.reduce((acc, t) => tapp(acc, t), tcon(`(${','.repeat(n - 1)})`))))]
  })),
  left: scheme(['a', 'b'], [], tfun(a, Either(a, b))), right: scheme(['a', 'b'], [], tfun(b, Either(a, b))),
  headL: scheme(['a'], [], tfun(listA, a)), lastL: scheme(['a'], [], tfun(listA, a)),
  tailL: scheme(['a'], [], tfun(listA, listA)), initL: scheme(['a'], [], tfun(listA, listA)),
  indexL: scheme(['a'], [], fns(listA, Int, a)),
  foldr1L: scheme(['a'], [], fns(fns(a, a, a), listA, a)), foldl1L: scheme(['a'], [], fns(fns(a, a, a), listA, a)),
  foldlStrict: scheme(['a', 'b'], [], fns(fns(b, a, b), b, listA, b)),
  scanlL: scheme(['a', 'b'], [], fns(fns(b, a, b), b, listA, tlist(b))), scanl1L: scheme(['a'], [], fns(fns(a, a, a), listA, listA)),
  scanrL: scheme(['a', 'b'], [], fns(fns(a, b, b), b, listA, tlist(b))), scanr1L: scheme(['a'], [], fns(fns(a, a, a), listA, listA)),
  iterateL: scheme(['a'], [], fns(tfun(a, a), a, listA)), repeatL: scheme(['a'], [], tfun(a, listA)), cycleL: scheme(['a'], [], tfun(listA, listA)),
  ...each(['takeWhileL', 'dropWhileL', 'dropWhileEndL'], scheme(['a'], [], fns(tfun(a, Bool), listA, listA))),
  ...each(['spanL', 'breakL', 'partitionL'], scheme(['a'], [], fns(tfun(a, Bool), listA, ttuple(listA, listA)))),
  notElemL: scheme(['a'], [pred('Eq', a)], fns(a, listA, Bool)),
  zip3L: scheme(['a', 'b', 'c'], [], fns(listA, tlist(b), tlist(c), tlist(t3(a, b, c)))),
  zipWith3L: scheme(['a', 'b', 'c', 'd'], [], fns(fns(a, b, c, d), listA, tlist(b), tlist(c), tlist(d))),
  unzipL: scheme(['a', 'b'], [], tfun(tlist(ttuple(a, b)), ttuple(listA, tlist(b)))),
  unzip3L: scheme(['a', 'b', 'c'], [], tfun(tlist(t3(a, b, c)), t3(listA, tlist(b), tlist(c)))),
  andL: scheme([], [], tfun(tlist(Bool), Bool)), orL: scheme([], [], tfun(tlist(Bool), Bool)),
  maximumL: scheme(['a'], [pred('Ord', a)], tfun(listA, a)), minimumL: scheme(['a'], [pred('Ord', a)], tfun(listA, a)),
  maximumByL: scheme(['a'], [], fns(fns(a, a, Ordering), listA, a)), minimumByL: scheme(['a'], [], fns(fns(a, a, Ordering), listA, a)),
  linesS: scheme([], [], tfun(String, tlist(String))), wordsS: scheme([], [], tfun(String, tlist(String))),
  unlinesS: scheme([], [], tfun(tlist(String), String)), unwordsS: scheme([], [], tfun(tlist(String), String)),
  sortOnL: scheme(['a', 'b'], [pred('Ord', b)], fns(tfun(a, b), listA, listA)), insertL: scheme(['a'], [pred('Ord', a)], fns(a, listA, listA)),
  nubL: scheme(['a'], [pred('Eq', a)], tfun(listA, listA)), nubByL: scheme(['a'], [], fns(fns(a, a, Bool), listA, listA)),
  groupL: scheme(['a'], [pred('Eq', a)], tfun(listA, tlist(listA))), groupByL: scheme(['a'], [], fns(fns(a, a, Bool), listA, tlist(listA))),
  ...each(['isPrefixOfL', 'isSuffixOfL', 'isInfixOfL'], scheme(['a'], [pred('Eq', a)], fns(listA, listA, Bool))),
  stripPrefixL: scheme(['a'], [pred('Eq', a)], fns(listA, listA, Maybe(listA))),
  intercalateL: scheme(['a'], [], fns(listA, tlist(listA), listA)), intersperseL: scheme(['a'], [], fns(a, listA, listA)), transposeL: scheme(['a'], [], tfun(tlist(listA), tlist(listA))),
  deleteL: scheme(['a'], [pred('Eq', a)], fns(a, listA, listA)),
  ...each(['diffL', 'unionL', 'intersectL'], scheme(['a'], [pred('Eq', a)], fns(listA, listA, listA))),
  elemIndexL: scheme(['a'], [pred('Eq', a)], fns(a, listA, Maybe(Int))), elemIndicesL: scheme(['a'], [pred('Eq', a)], fns(a, listA, tlist(Int))),
  findIndexL: scheme(['a'], [], fns(tfun(a, Bool), listA, Maybe(Int))), findL: scheme(['a'], [], fns(tfun(a, Bool), listA, Maybe(a))),
  genericLengthL: scheme(['a', 'b'], [pred('Ring', b)], tfun(listA, b)),
  ...each(['tailsL', 'initsL', 'subsequencesL', 'permutationsL'], scheme(['a'], [], tfun(listA, tlist(listA)))),
  unfoldrL: scheme(['a', 'b'], [], fns(tfun(b, Maybe(ttuple(a, b))), b, listA)),
  ordC: scheme([], [], tfun(Char, Int)), chrC: scheme([], [], tfun(Int, Char)), digitToIntC: scheme([], [], tfun(Char, Int)), intToDigitC: scheme([], [], tfun(Int, Char)),
  ...each(['toUpperC', 'toLowerC'], scheme([], [], tfun(Char, Char))),
  ...each(['isDigitC', 'isAlphaC', 'isSpaceC', 'isUpperC', 'isLowerC', 'isAlphaNumC', 'isPunctuationC', 'isHexDigitC', 'isOctDigitC', 'isAsciiC', 'isControlC', 'isPrintC'], scheme([], [], tfun(Char, Bool))),
  fromMaybeM: scheme(['a'], [], fns(a, Maybe(a), a)), isJustM: scheme(['a'], [], tfun(Maybe(a), Bool)), isNothingM: scheme(['a'], [], tfun(Maybe(a), Bool)),
  fromJustM: scheme(['a'], [], tfun(Maybe(a), a)), catMaybesM: scheme(['a'], [], tfun(tlist(Maybe(a)), listA)), mapMaybeM: scheme(['a', 'b'], [], fns(tfun(a, Maybe(b)), listA, tlist(b))),
  maybeToListM: scheme(['a'], [], tfun(Maybe(a), listA)), listToMaybeM: scheme(['a'], [], tfun(listA, Maybe(a))),
  eitherF: scheme(['a', 'b', 'c'], [], fns(tfun(a, c), tfun(b, c), Either(a, b), c)),
  leftsE: scheme(['a', 'b'], [], tfun(tlist(Either(a, b)), listA)), rightsE: scheme(['a', 'b'], [], tfun(tlist(Either(a, b)), tlist(b))),
  isLeftE: scheme(['a', 'b'], [], tfun(Either(a, b), Bool)), isRightE: scheme(['a', 'b'], [], tfun(Either(a, b), Bool)),
  fromLeftE: scheme(['a', 'b'], [], fns(a, Either(a, b), a)), fromRightE: scheme(['a', 'b'], [], fns(b, Either(a, b), b)),
  partitionEithersE: scheme(['a', 'b'], [], tfun(tlist(Either(a, b)), ttuple(listA, tlist(b)))),
  flipF: scheme(['a', 'b', 'c'], [], fns(fns(a, b, c), b, a, c)), applyStrict: scheme(['a', 'b'], [], fns(tfun(a, b), a, b)),
  seqF: scheme(['a', 'b'], [], fns(a, b, b)), untilF: scheme(['a'], [], fns(tfun(a, Bool), tfun(a, a), a, a)),
  errorF: scheme(['a'], [], tfun(String, a)), undefinedF: scheme(['a'], [], a), holeF: scheme(['a'], [], a),
  curryF: scheme(['a', 'b', 'c'], [], fns(tfun(ttuple(a, b), c), a, b, c)), uncurryF: scheme(['a', 'b', 'c'], [], fns(fns(a, b, c), ttuple(a, b), c)),
  onF: scheme(['a', 'b', 'c'], [], fns(fns(b, b, c), tfun(a, b), a, a, c)), revApply: scheme(['a', 'b'], [], fns(a, tfun(a, b), b)), fixF: scheme(['a'], [], tfun(tfun(a, a), a)),
  comparingO: scheme(['a', 'b'], [pred('Ord', b)], fns(tfun(a, b), a, a, Ordering)),
  bindFlip: scheme(['m', 'a', 'b'], [pred('Monad', m)], fns(tfun(a, ap(m, b)), ap(m, a), ap(m, b))),
  apLeft: scheme(['f', 'a', 'b'], [pred('Applicative', f)], fns(ap(f, a), ap(f, b), ap(f, a))),
  liftA2: scheme(['f', 'a', 'b', 'c'], [pred('Applicative', f)], fns(fns(a, b, c), ap(f, a), ap(f, b), ap(f, c))),
  fmapFlip: scheme(['f', 'a', 'b'], [pred('Functor', f)], fns(ap(f, a), tfun(a, b), ap(f, b))),
  constMapFlip: scheme(['f', 'a', 'b'], [pred('Functor', f)], fns(ap(f, a), b, ap(f, b))),
  traceD: scheme(['a'], [], fns(String, a, a)),
  signum: scheme(['a'], [pred('Ring', a)], tfun(a, a)),
  absN: scheme(['a'], [pred('Ring', a)], tfun(a, a)),
  ...each(['quot', 'rem', 'gcdI', 'lcmI'], scheme(['a'], [pred('EuclideanRing', a)], fns(a, a, a))),
  ...each(['quotRem', 'divMod'], scheme(['a'], [pred('EuclideanRing', a)], fns(a, a, ttuple(a, a)))),
  power: scheme(['a', 'b'], [pred('Ring', a), pred('EuclideanRing', b)], fns(a, b, a)),
  powerFrac: scheme(['a', 'b'], [pred('Field', a), pred('EuclideanRing', b)], fns(a, b, a)),
  powerFloat: scheme(['a'], [pred('Transcendental', a)], fns(a, a, a)),
  ...each(['expF', 'logF', 'sinF', 'cosF', 'tanF', 'asinF', 'acosF', 'atanF', 'sinhF', 'coshF', 'tanhF'], scheme(['a'], [pred('Transcendental', a)], tfun(a, a))),
  piF: scheme(['a'], [pred('Transcendental', a)], a), logBaseF: scheme(['a'], [pred('Transcendental', a)], fns(a, a, a)), atan2F: scheme(['a'], [pred('IEEEFloat', a)], fns(a, a, a)),
  ...each(['isNaNF', 'isInfiniteF'], scheme(['a'], [pred('IEEEFloat', a)], tfun(a, Bool))),
  ...each(['evenI', 'oddI'], scheme(['a'], [pred('EuclideanRing', a)], tfun(a, Bool))),
  subtractN: scheme(['a'], [pred('AddGroup', a)], fns(a, a, a)),
  ...each(['succE', 'predE'], scheme(['a'], [pred('Enum', a)], tfun(a, a))),
  toEnumE: scheme(['a'], [pred('Enum', a)], tfun(Int, a)), fromEnumE: scheme(['a'], [pred('Enum', a)], tfun(a, Int)),
  minBoundE: scheme(['a'], [pred('Bounded', a)], a), maxBoundE: scheme(['a'], [pred('Bounded', a)], a),
  enumFromE: scheme(['a'], [pred('Enum', a)], tfun(a, listA)), enumFromThenE: scheme(['a'], [pred('Enum', a)], fns(a, a, listA)),
  enumFromToE: scheme(['a'], [pred('Enum', a)], fns(a, a, listA)), enumFromThenToE: scheme(['a'], [pred('Enum', a)], fns(a, a, a, listA)),
  readV: scheme(['a'], [pred('Read', a)], tfun(String, a)), readMaybeV: scheme(['a'], [pred('Read', a)], tfun(String, Maybe(a))),
  hFlushIO: scheme([], [], tfun(Handle, io(Unit))), hSetBufferingIO: scheme([], [], fns(Handle, BufferMode, io(Unit))), hSetEchoIO: scheme([], [], fns(Handle, Bool, io(Unit))),
  hPutStrLnIO: scheme([], [], fns(Handle, String, io(Unit))), hPutStrIO: scheme([], [], fns(Handle, String, io(Unit))), hGetLineIO: scheme([], [], tfun(Handle, io(String))),
  isEOFIO: scheme([], [], io(Bool)), getContentsIO: scheme([], [], io(String)),
  stdoutH: scheme([], [], Handle), stderrH: scheme([], [], Handle), stdinH: scheme([], [], Handle),
  noBuffering: scheme([], [], BufferMode), lineBuffering: scheme([], [], BufferMode), blockBuffering: scheme([], [], tfun(Maybe(Int), BufferMode)),
  randomRIO: scheme(['a'], [pred('Random', a)], tfun(ttuple(a, a), io(a))),
}
