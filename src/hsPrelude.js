// What the Haskell names of the Prelude and the common base modules mean in
// this engine: each is a builtin (evaluator.js, its type in
// builtinSchemes.js), a constructor, or a definition written in Haskell
// below (PRELUDE_SOURCE, compiled with the program when it's used).
// Classes keep the engine's structural names (classGroups.js maps Haskell's
// Num to Ring, Integral to EuclideanRing, …); `canonicalClass` reads them.

/** Fixities of the Prelude operators (Haskell Report §4.4.2, base). */
export const PRELUDE_FIXITIES = {
  '!!': ['l', 9], '.': ['r', 9],
  '^': ['r', 8], '^^': ['r', 8], '**': ['r', 8],
  '*': ['l', 7], '/': ['l', 7], div: ['l', 7], mod: ['l', 7], rem: ['l', 7], quot: ['l', 7],
  '+': ['l', 6], '-': ['l', 6],
  ':': ['r', 5], '++': ['r', 5], '\\\\': ['n', 5],
  '==': ['n', 4], '/=': ['n', 4], '<': ['n', 4], '<=': ['n', 4], '>': ['n', 4], '>=': ['n', 4], elem: ['n', 4], notElem: ['n', 4],
  '<$>': ['l', 4], '<$': ['l', 4], '<*>': ['l', 4], '*>': ['l', 4], '<*': ['l', 4],
  '<>': ['r', 6],
  '&&': ['r', 3], '||': ['r', 2],
  '>>': ['l', 1], '>>=': ['l', 1], '=<<': ['r', 1], '&': ['l', 1],
  '$': ['r', 0], '$!': ['r', 0], seq: ['r', 0],
  on: ['l', 0],
}

// name -> builtin id (its scheme is builtinSchemes[id]).
const PRELUDE = {
  '+': 'plus', '-': 'minus', '*': 'times', negate: 'negate', abs: 'absN', signum: 'signum', '/': 'divide',
  div: 'div', mod: 'mod', quot: 'quot', rem: 'rem', divMod: 'divMod', quotRem: 'quotRem', '^': 'power', '**': 'powerFloat', '^^': 'powerFrac',
  sqrt: 'sqrt', exp: 'expF', log: 'logF', sin: 'sinF', cos: 'cosF', tan: 'tanF', asin: 'asinF', acos: 'acosF', atan: 'atanF',
  sinh: 'sinhF', cosh: 'coshF', tanh: 'tanhF', pi: 'piF', logBase: 'logBaseF', atan2: 'atan2F',
  gcd: 'gcdI', lcm: 'lcmI', even: 'evenI', odd: 'oddI', subtract: 'subtractN',
  fromIntegral: 'fromIntegral', realToFrac: 'realToFrac', toInteger: 'toInteger', fromInteger: 'fromInteger', toRational: 'toRational', fromRational: 'fromRational',
  truncate: 'truncate', round: 'round', ceiling: 'ceiling', floor: 'floor', properFraction: 'properFraction',
  isNaN: 'isNaNF', isInfinite: 'isInfiniteF',
  '==': 'eq', '/=': 'neq', '<': 'lt', '<=': 'le', '>': 'gt', '>=': 'geq', compare: 'compare', max: 'max', min: 'min',
  '&&': 'and', '||': 'or', not: 'not', otherwise: 'otherwiseB',
  '++': 'append', head: 'headL', tail: 'tailL', last: 'lastL', init: 'initL', null: 'null', length: 'length', '!!': 'indexL',
  reverse: 'reverse', map: 'map', filter: 'filter', foldr: 'foldr', foldl: 'foldl', foldr1: 'foldr1L', foldl1: 'foldl1L',
  scanl: 'scanlL', scanl1: 'scanl1L', scanr: 'scanrL', scanr1: 'scanr1L', iterate: 'iterateL', repeat: 'repeatL', replicate: 'replicate', cycle: 'cycleL',
  take: 'take', drop: 'drop', splitAt: 'splitAt', takeWhile: 'takeWhileL', dropWhile: 'dropWhileL', span: 'spanL', break: 'breakL',
  elem: 'elem', notElem: 'notElemL', lookup: 'lookup', zip: 'zip', zip3: 'zip3L', zipWith: 'zipWith', zipWith3: 'zipWith3L', unzip: 'unzipL', unzip3: 'unzip3L',
  lines: 'linesS', words: 'wordsS', unlines: 'unlinesS', unwords: 'unwordsS',
  concat: 'concat', concatMap: 'concatMap', and: 'andL', or: 'orL', any: 'any', all: 'all', sum: 'sum', product: 'product', maximum: 'maximumL', minimum: 'minimumL',
  mapM: 'mapM', mapM_: 'mapM_', sequence: 'sequenceA', sequenceA: 'sequenceA', traverse: 'traverse', '=<<': 'bindFlip', '>>=': 'bind', '>>': 'thenM', return: 'returnM',
  fmap: 'fmap', '<$>': 'fmapOp', '<$': 'constMap', '<*>': 'ap', '*>': 'thenA', '<*': 'apLeft', pure: 'pure', '<>': 'mappend', mempty: 'mempty', mconcat: 'mconcat', foldMap: 'foldMap',
  id: 'identity', const: 'constFn', '.': 'compose', flip: 'flipF', '$': 'apply', '$!': 'applyStrict', seq: 'seqF', until: 'untilF',
  error: 'errorF', errorWithoutStackTrace: 'errorF', undefined: 'undefinedF', curry: 'curryF', uncurry: 'uncurryF', fst: 'fst', snd: 'snd', maybe: 'maybe', either: 'eitherF',
  show: 'show', print: 'print', putStr: 'putStr', putStrLn: 'putStrLn', getLine: 'getLine', read: 'readV', getContents: 'getContentsIO',
  succ: 'succE', pred: 'predE', toEnum: 'toEnumE', fromEnum: 'fromEnumE', minBound: 'minBoundE', maxBound: 'maxBoundE',
  liftA2: 'liftA2',
}
// Defined in Haskell (PRELUDE_SOURCE), by module.
const SOURCE_DEFINED = {
  Prelude: ['readLn', 'sequence_', 'interact'],
  'Control.Monad': ['unless', 'forM', 'forM_', 'replicateM_', 'foldM', 'foldM_', 'zipWithM_', 'zipWithM', 'void', 'forever', 'filterM', 'mapAndUnzipM'],
}
const MODULES = {
  'Data.List': {
    sort: 'sort', sortBy: 'sortBy', sortOn: 'sortOnL', insert: 'insertL', insertBy: 'insertBy', nub: 'nubL', nubBy: 'nubByL', group: 'groupL', groupBy: 'groupByL',
    partition: 'partitionL', isPrefixOf: 'isPrefixOfL', isSuffixOf: 'isSuffixOfL', isInfixOf: 'isInfixOfL', intercalate: 'intercalateL', intersperse: 'intersperseL',
    transpose: 'transposeL', delete: 'deleteL', '\\\\': 'diffL', union: 'unionL', intersect: 'intersectL', elemIndex: 'elemIndexL', elemIndices: 'elemIndicesL',
    findIndex: 'findIndexL', find: 'findL', "foldl'": 'foldlStrict', maximumBy: 'maximumByL', minimumBy: 'minimumByL', genericLength: 'genericLengthL',
    tails: 'tailsL', inits: 'initsL', subsequences: 'subsequencesL', permutations: 'permutationsL', zip4: null, lookup: 'lookup', uncons: 'uncons',
    splitAt: 'splitAt', replicate: 'replicate', unfoldr: 'unfoldrL', stripPrefix: 'stripPrefixL', dropWhileEnd: 'dropWhileEndL', words: 'wordsS', lines: 'linesS',
    unwords: 'unwordsS', unlines: 'unlinesS', foldl1: 'foldl1L', zipWith3: 'zipWith3L', zip3: 'zip3L', unzip3: 'unzip3L', scanl: 'scanlL', iterate: 'iterateL',
    "foldl1'": 'foldl1L', and: 'andL', or: 'orL', all: 'all', any: 'any', concat: 'concat', concatMap: 'concatMap', sum: 'sum', product: 'product', maximum: 'maximumL', minimum: 'minimumL',
    length: 'length', null: 'null', reverse: 'reverse', filter: 'filter', map: 'map', head: 'headL', last: 'lastL', tail: 'tailL', init: 'initL', elem: 'elem', notElem: 'notElemL',
    takeWhile: 'takeWhileL', dropWhile: 'dropWhileL', span: 'spanL', break: 'breakL', foldr: 'foldr', foldl: 'foldl', zip: 'zip', zipWith: 'zipWith', unzip: 'unzipL', take: 'take', drop: 'drop',
  },
  'Data.Char': {
    ord: 'ordC', chr: 'chrC', toUpper: 'toUpperC', toLower: 'toLowerC', isDigit: 'isDigitC', isAlpha: 'isAlphaC', isLetter: 'isAlphaC', isSpace: 'isSpaceC',
    isUpper: 'isUpperC', isLower: 'isLowerC', isAlphaNum: 'isAlphaNumC', isPunctuation: 'isPunctuationC', digitToInt: 'digitToIntC', intToDigit: 'intToDigitC',
    isHexDigit: 'isHexDigitC', isOctDigit: 'isOctDigitC', isAscii: 'isAsciiC', isControl: 'isControlC', isPrint: 'isPrintC', isSeparator: 'isSpaceC', isNumber: 'isDigitC',
  },
  'Data.Maybe': {
    fromMaybe: 'fromMaybeM', isJust: 'isJustM', isNothing: 'isNothingM', fromJust: 'fromJustM', catMaybes: 'catMaybesM', mapMaybe: 'mapMaybeM',
    maybeToList: 'maybeToListM', listToMaybe: 'listToMaybeM', maybe: 'maybe',
  },
  'Data.Either': { either: 'eitherF', lefts: 'leftsE', rights: 'rightsE', isLeft: 'isLeftE', isRight: 'isRightE', partitionEithers: 'partitionEithersE', fromLeft: 'fromLeftE', fromRight: 'fromRightE' },
  'Control.Monad': { when: 'when', replicateM: 'replicateM', mapM: 'mapM', mapM_: 'mapM_', join: 'joinM', '>=>': 'kleisli', liftM: 'fmap', liftM2: 'liftA2', ap: 'ap', '=<<': 'bindFlip', sequence: 'sequenceA', forM: null },
  'Data.Function': { on: 'onF', '&': 'revApply', id: 'identity', const: 'constFn', flip: 'flipF', '.': 'compose', '$': 'apply', fix: 'fixF' },
  'Data.Ord': { comparing: 'comparingO', compare: 'compare', max: 'max', min: 'min' },
  'Data.Functor': { fmap: 'fmap', '<$>': 'fmapOp', '<$': 'constMap', '<&>': 'fmapFlip', '$>': 'constMapFlip', void: null },
  'Data.Foldable': { foldMap: 'foldMap', foldr: 'foldr', foldl: 'foldl', toList: 'toList', null: 'null', length: 'length', elem: 'elem', sum: 'sum', product: 'product', for_: null, traverse_: null, forM_: null, mapM_: 'mapM_', sequence_: null, any: 'any', all: 'all', concat: 'concat', concatMap: 'concatMap', maximum: 'maximumL', minimum: 'minimumL', "foldl'": 'foldlStrict' },
  'Data.Traversable': { traverse: 'traverse', sequenceA: 'sequenceA', mapM: 'mapM', for: 'forT' },
  'System.IO': { hFlush: 'hFlushIO', stdout: 'stdoutH', stderr: 'stderrH', stdin: 'stdinH', hSetBuffering: 'hSetBufferingIO', hPutStrLn: 'hPutStrLnIO', hPutStr: 'hPutStrIO', hGetLine: 'hGetLineIO', hSetEcho: 'hSetEchoIO', putStr: 'putStr', putStrLn: 'putStrLn', getLine: 'getLine', print: 'print', isEOF: 'isEOFIO' },
  'Text.Read': { readMaybe: 'readMaybeV', read: 'readV' },
  'System.Random': { randomRIO: 'randomRIO', mkStdGen: 'mkStdGen', randomR: 'randomRInt' },
  // The app's game library (runtime.js): gloss's `play` with an Elm-style view.
  Game: {
    play: 'play', program: 'program', withStepsPerSecond: 'setStepsPerSecond', withMaxOffline: 'setMaxOffline', withSubscriptions: 'setSubscriptions',
    every: 'every', onKey: 'onKey',
    text: 'wText', button: 'wButton', column: 'wColumn', row: 'wRow', progress: 'wProgress', heading: 'wHeading', spacer: 'wSpacer', withColor: 'wColor', drawing: 'wDrawing',
    circle: 'pCircle', circleSolid: 'pCircleSolid', rectangleSolid: 'pRectangleSolid', translate: 'pTranslate', color: 'pColor',
    rgb: 'rgb', red: 'red', green: 'green', blue: 'blue', yellow: 'yellow', black: 'black', white: 'white', showCompact: 'showCompact',
  },
  'Data.IORef': {},
  'Data.Bits': {},
  'Numeric': { showFFloat: 'showFFloat' },
  'Debug.Trace': { trace: 'traceD' },
}
// Constructors available without import (and their arity).
export const PRELUDE_CONSTRUCTORS = {
  True: { type: 'Bool', builtin: 'trueB', arity: 0, value: true }, False: { type: 'Bool', builtin: 'falseB', arity: 0, value: false },
  Nothing: { type: 'Maybe', builtin: 'nothing', arity: 0 }, Just: { type: 'Maybe', builtin: 'just', arity: 1 },
  Left: { type: 'Either', builtin: 'left', arity: 1 }, Right: { type: 'Either', builtin: 'right', arity: 1 },
  LT: { type: 'Ordering', builtin: 'ordLT', arity: 0 }, EQ: { type: 'Ordering', builtin: 'ordEQ', arity: 0 }, GT: { type: 'Ordering', builtin: 'ordGT', arity: 0 },
  '()': { type: '()', builtin: 'unit', arity: 0 }, ':': { type: 'List', builtin: 'cons', arity: 2 }, '[]': { type: 'List', builtin: 'nil', arity: 0 },
  '(,)': { type: '(,)', builtin: 'pair', arity: 2 }, ...Object.fromEntries([3, 4, 5, 6, 7].map((n) => [`(${','.repeat(n - 1)})`, { type: `(${','.repeat(n - 1)})`, builtin: `tuple${n}`, arity: n }])),
}
// Constructors of other modules (System.IO's BufferMode).
export const MODULE_CONSTRUCTORS = {
  'System.IO': { NoBuffering: { type: 'BufferMode', builtin: 'noBuffering', arity: 0 }, LineBuffering: { type: 'BufferMode', builtin: 'lineBuffering', arity: 0 }, BlockBuffering: { type: 'BufferMode', builtin: 'blockBuffering', arity: 1 } },
}

/** The modules a program may import from the standard library. */
export const STANDARD_MODULES = new Set(['Prelude', ...Object.keys(MODULES), 'Control.Monad', 'Data.List', 'Data.Char', 'Data.Maybe'])

/** The names module `name` exports: name -> { builtin } | { source } | { con }. */
export function moduleExports(name) {
  const out = new Map()
  if (name === 'Prelude') {
    for (const [n, id] of Object.entries(PRELUDE)) out.set(n, { builtin: id })
    for (const n of SOURCE_DEFINED.Prelude) out.set(n, { source: n })
    for (const [n, c] of Object.entries(PRELUDE_CONSTRUCTORS)) out.set(n, { con: n, ...c })
    return out
  }
  for (const [n, id] of Object.entries(MODULES[name] || {})) if (id) out.set(n, { builtin: id })
  for (const n of SOURCE_DEFINED[name] || []) out.set(n, { source: n })
  if (name === 'Data.Foldable') for (const n of ['for_', 'traverse_', 'forM_', 'sequence_']) out.set(n, { source: n === 'for_' ? 'forM_' : n === 'traverse_' ? 'mapM_S' : n })
  if (name === 'Data.Functor') out.set('void', { source: 'void' })
  for (const [n, c] of Object.entries(MODULE_CONSTRUCTORS[name] || {})) out.set(n, { con: n, ...c })
  return out
}

/** Type names each module brings into scope (beyond the Prelude's). */
export const MODULE_TYPES = { 'System.IO': ['Handle', 'BufferMode'], 'System.Random': ['StdGen'], Game: ['Program', 'Widget', 'Sub', 'Picture', 'Color'] }

// Prelude functions written in Haskell: compiled with the program, but only
// those it uses (and what they use). Their names are the export names above.
export const PRELUDE_SOURCE = `readLn :: Read a => IO a
readLn = fmap read getLine
sequence_ :: Monad m => [m a] -> m ()
sequence_ ms = foldr (>>) (return ()) ms
interact :: (String -> String) -> IO ()
interact f = getContents >>= \\s -> putStr (f s)
unless :: Applicative f => Bool -> f () -> f ()
unless b a = if b then pure () else a
forM :: (Traversable t, Monad m) => t a -> (a -> m b) -> m (t b)
forM xs f = mapM f xs
forM_ :: (Foldable t, Monad m) => t a -> (a -> m b) -> m ()
forM_ xs f = mapM_ f xs
mapM_S :: (Foldable t, Monad m) => (a -> m b) -> t a -> m ()
mapM_S f xs = mapM_ f xs
replicateM_ :: Applicative f => Int -> f a -> f ()
replicateM_ n a = if n <= 0 then pure () else a *> replicateM_ (n - 1) a
foldM :: Monad m => (b -> a -> m b) -> b -> [a] -> m b
foldM f z [] = return z
foldM f z (x:xs) = f z x >>= \\z' -> foldM f z' xs
foldM_ :: Monad m => (b -> a -> m b) -> b -> [a] -> m ()
foldM_ f z xs = foldM f z xs >> return ()
zipWithM_ :: Monad m => (a -> b -> m c) -> [a] -> [b] -> m ()
zipWithM_ f xs ys = sequence_ (zipWith f xs ys)
zipWithM :: Monad m => (a -> b -> m c) -> [a] -> [b] -> m [c]
zipWithM f xs ys = sequence (zipWith f xs ys)
void :: Functor f => f a -> f ()
void x = fmap (const ()) x
forever :: Monad m => m a -> m b
forever a = a >> forever a
filterM :: Monad m => (a -> m Bool) -> [a] -> m [a]
filterM p [] = return []
filterM p (x:xs) = p x >>= \\keep -> filterM p xs >>= \\rest -> return (if keep then x : rest else rest)
mapAndUnzipM :: Monad m => (a -> m (b, c)) -> [a] -> m ([b], [c])
mapAndUnzipM f xs = mapM f xs >>= \\ps -> return (unzip ps)
`
