import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileSource, evaluateSource, SOURCE_LIMITS } from '../src/sourceGraph.js'

// Whole Haskell programs, as GHC runs them: [name, source, expected standard
// output (or 'ERR:' and a part of the diagnostic), input lines].
const basics = [
  ['litPattern', `fact :: Integer -> Integer\nfact 0 = 1\nfact n = n * fact (n - 1)\nmain :: IO ()\nmain = print (fact 25)`, '15511210043330985984000000\n'],
  ['guards', `classify :: Int -> String\nclassify n\n  | n < 0 = "neg"\n  | n == 0 = "zero"\n  | otherwise = "pos"\nmain :: IO ()\nmain = mapM_ (putStrLn . classify) [-1, 0, 5]`, 'neg\nzero\npos\n'],
  ['where', `area :: Double -> Double\narea r = pi' * r * r\n  where pi' = 3.0\nmain :: IO ()\nmain = print (area 2)`, '12.0\n'],
  ['letIn', `main :: IO ()\nmain = let x = 3\n           y = 4\n       in print (x * y)`, '12\n'],
  ['case', `describe :: Maybe Int -> String\ndescribe m = case m of\n  Nothing -> "none"\n  Just n | n > 10 -> "big"\n         | otherwise -> "small " ++ show n\nmain :: IO ()\nmain = do\n  putStrLn (describe Nothing)\n  putStrLn (describe (Just 3))\n  putStrLn (describe (Just 30))`, 'none\nsmall 3\nbig\n'],
  ['lambda', `main :: IO ()\nmain = print (map (\\x -> x * x) [1, 2, 3])`, '[1,4,9]\n'],
  ['compose', `inc :: Int -> Int\ninc x = x + 1\nmain :: IO ()\nmain = print ((inc . inc . (*2)) 5)`, '12\n'],
  ['noSig', `inc x = x + 1\nmain = print (inc 41)`, '42\n'],
  ['poly', `myId :: a -> a\nmyId x = x\npairUp :: a -> b -> (a, b)\npairUp a b = (a, b)\nmain :: IO ()\nmain = print (myId 'c', pairUp True "s")`, '(\'c\',(True,"s"))\n'],
  ['eqPoly', `main :: IO ()\nmain = do\n  print ('a' == 'b')\n  print (True == True)\n  print ("ab" == "ab")\n  print ([1,2] < [1,3])`, 'False\nTrue\nTrue\nTrue\n'],
  ['negAfterOp', `f :: Int -> Bool\nf x = x == -1\nmain :: IO ()\nmain = print (f (-1)) >> (print $ negate 5)`, 'True\n-5\n'],
  ['pointFree', `g :: Int -> Int\ng = abs\nsumAll :: [Int] -> Int\nsumAll = foldr (+) 0\nmain :: IO ()\nmain = print (g (-3), sumAll [1..10])`, '(3,55)\n'],
  ['sections', `main :: IO ()\nmain = print (map (10 -) [1,2], map (\`div\` 2) [7, 9], map (2^) [1..5])`, '([9,8],[3,4],[2,4,8,16,32])\n'],
  ['multiline', `main :: IO ()\nmain = putStrLn "a"\n  >> putStrLn "b"`, 'a\nb\n'],
  ['doBlock', `main :: IO ()\nmain = do\n  let xs = [1..5]\n  print (sum xs)\n  mapM_ print (take 2 xs)`, '15\n1\n2\n'],
  ['overflow', `main :: IO ()\nmain = do\n  print (9223372036854775807 + 1 :: Int)\n  print (2 ^ 64 :: Integer)\n  print (product [1..20] :: Int)`, '-9223372036854775808\n18446744073709551616\n2432902008176640000\n'],
  ['tuples', `swap :: (a, b) -> (b, a)\nswap (x, y) = (y, x)\nmain :: IO ()\nmain = print (swap (1, "x"), (1, 2, 3), fst (1, 2))`, '(("x",1),(1,2,3),1)\n'],
  ['data', `data Shape = Circle Double | Rect Double Double deriving (Show, Eq)\narea :: Shape -> Double\narea (Circle r) = 3 * r * r\narea (Rect w h) = w * h\nmain :: IO ()\nmain = do\n  print (map area [Circle 1, Rect 2 3])\n  print (Circle 2)\n  print (Rect 1 2 == Rect 1 2)`, '[3.0,6.0]\nCircle 2.0\nTrue\n'],
  ['records', `data P = P { name :: String, age :: Int } deriving Show\nmain :: IO ()\nmain = do\n  let p = P { name = "kim", age = 3 }\n  print p\n  print (age p)\n  print (p { age = 4 })`, 'P {name = "kim", age = 3}\n3\nP {name = "kim", age = 4}\n'],
  ['class', `class Describe a where\n  describe :: a -> String\n  describe _ = "thing"\ndata Dog = Dog\ninstance Describe Dog where\n  describe Dog = "woof"\ninstance Describe Bool\nmain :: IO ()\nmain = putStrLn (describe Dog) >> putStrLn (describe True)`, 'woof\nthing\n'],
  ['showInstance', `data Color = Red | Green\ninstance Show Color where\n  show Red = "R"\n  show Green = "G"\nmain :: IO ()\nmain = print [Red, Green]`, '[R,G]\n'],
  ['recursiveData', `data Tree a = Leaf | Node (Tree a) a (Tree a)\ninsert :: Ord a => a -> Tree a -> Tree a\ninsert x Leaf = Node Leaf x Leaf\ninsert x t@(Node l v r)\n  | x < v = Node (insert x l) v r\n  | x > v = Node l v (insert x r)\n  | otherwise = t\ntoList :: Tree a -> [a]\ntoList Leaf = []\ntoList (Node l v r) = toList l ++ [v] ++ toList r\nmain :: IO ()\nmain = print (toList (foldr insert Leaf [5, 3, 8, 1, 4, 3]))`, '[1,3,4,5,8]\n'],
  ['comprehension', `main :: IO ()\nmain = print [(x, y) | x <- [1..3], y <- "ab", odd x]`, '[(1,\'a\'),(1,\'b\'),(3,\'a\'),(3,\'b\')]\n'],
  ['strings', `import Data.Char (toUpper)\nmain :: IO ()\nmain = do\n  putStrLn (map toUpper "hello")\n  print (words "a b  c", unwords ["x", "y"], lines "1\\n2")\n  putStrLn "say \\"hi\\""`, 'HELLO\n(["a","b","c"],"x y",["1","2"])\nsay "hi"\n'],
  ['blockComment', `{- a\n  {- nested -} -}\n{-# LANGUAGE ScopedTypeVariables #-}\nmain :: IO ()\nmain = print 1 -- trailing`, '1\n'],
  ['shadowMap', `map :: Int -> Int\nmap x = x\nmain :: IO ()\nmain = print (map 1)`, 'ERR:모호'],
  ['shadowHiding', `import Prelude hiding (map)\nmap :: Int -> Int\nmap x = x\nmain :: IO ()\nmain = print (map 1)`, '1\n'],
  ['deepRec', `len :: [a] -> Int\nlen [] = 0\nlen (_:xs) = 1 + len xs\nmain :: IO ()\nmain = print (len [1..3000])`, '3000\n'],
  ['maybeMonad', `safeDiv :: Int -> Int -> Maybe Int\nsafeDiv _ 0 = Nothing\nsafeDiv a b = Just (a \`div\` b)\ncalc :: Maybe Int\ncalc = do\n  a <- safeDiv 10 2\n  b <- safeDiv a 0\n  return (a + b)\nmain :: IO ()\nmain = print (calc, safeDiv 9 3 >>= safeDiv 100)`, '(Nothing,Just 33)\n'],
  ['read', `main :: IO ()\nmain = do\n  let n = read "42" :: Int\n  print (n + 1)\n  print (read "[1,2,3]" :: [Int])`, '43\n[1,2,3]\n'],
  ['enum', `data Day = Mon | Tue | Wed deriving (Show, Eq, Ord, Enum, Bounded)\nmain :: IO ()\nmain = do\n  print [minBound .. maxBound :: Day]\n  print (succ Mon, fromEnum Wed, ['a'..'e'])`, '[Mon,Tue,Wed]\n(Tue,2,"abcde")\n'],
  ['fixity', `infixl 6 |+|\n(|+|) :: Int -> Int -> Int\na |+| b = a * 10 + b\nmain :: IO ()\nmain = print (1 |+| 2 |+| 3)`, '123\n'],
  ['localFns', `collatz :: Int -> Int\ncollatz n = go n 0\n  where\n    go 1 acc = acc\n    go m acc\n      | even m = go (m \`div\` 2) (acc + 1)\n      | otherwise = go (3 * m + 1) (acc + 1)\nmain :: IO ()\nmain = print (collatz 27)`, '111\n'],
  ['getLine', `main :: IO ()\nmain = do\n  putStrLn "name?"\n  n <- getLine\n  putStrLn ("hi " ++ n)`, 'name?\nkim\nhi kim\n', ['kim']],
  ['mutual', `isEven' :: Int -> Bool\nisEven' 0 = True\nisEven' n = isOdd' (n - 1)\nisOdd' :: Int -> Bool\nisOdd' 0 = False\nisOdd' n = isEven' (n - 1)\nmain :: IO ()\nmain = print (isEven' 10, isOdd' 7)`, '(True,True)\n'],
  ['fibs', `fibs :: [Integer]\nfibs = 0 : 1 : zipWith (+) fibs (tail fibs)\nmain :: IO ()\nmain = print (take 10 fibs)`, '[0,1,1,2,3,5,8,13,21,34]\n'],
  ['doubles', `main :: IO ()\nmain = do\n  print (1 / 4)\n  print (sqrt 2 :: Double)\n  print (fromIntegral (3 :: Int) / 2 :: Double)\n  print (truncate (3.7 :: Double) :: Int)`, '0.25\n1.4142135623730951\n1.5\n3\n'],
  ['typeError', `main :: IO ()\nmain = print (1 + True)`, 'ERR:'],
  ['sigMismatch', `f :: a -> a\nf x = x + 1\nmain = print (f 1)`, 'ERR:'],
  ['functorClass', `data Box a = Box a deriving Show\ninstance Functor Box where\n  fmap f (Box x) = Box (f x)\nmain :: IO ()\nmain = print (fmap (+1) (Box 41))`, 'Box 42\n'],
  ['typeSyn', `type Name = String\ngreet :: Name -> String\ngreet n = "hi " ++ n\nmain :: IO ()\nmain = putStrLn (greet "x")`, 'hi x\n'],
  ['ifInDo', `main :: IO ()\nmain = do\n  let x = 5\n  if x > 3\n    then putStrLn "big"\n    else putStrLn "small"`, 'big\n'],
  ['whenUnless', `import Control.Monad\nmain :: IO ()\nmain = do\n  when True (putStrLn "a")\n  unless True (putStrLn "b")\n  forM_ [1,2] print`, 'a\n1\n2\n'],
  ['showNeg', `main :: IO ()\nmain = print (Just (-3), [Left 1, Right 'x'])`, '(Just (-3),[Left 1,Right \'x\'])\n'],
]
const programs = [
  ['integralRange', `sumTo :: Integral a => a -> a\nsumTo n = sum [1..n]\nmain :: IO ()\nmain = print (sumTo (100 :: Int))`, '5050\n'],
  ['superclass', `class Shape a where\n  area :: a -> Double\n  name :: a -> String\ndata Sq = Sq Double\ninstance Shape Sq where\n  area (Sq s) = s * s\n  name _ = "square"\ndescribe :: Shape a => a -> String\ndescribe x = name x ++ " " ++ show (area x)\nmain :: IO ()\nmain = putStrLn (describe (Sq 3))`, 'square 9.0\n'],
  ['eitherMonad', `parse :: String -> Either String Int\nparse s = if all (\`elem\` "0123456789") s && not (null s) then Right (read s) else Left ("bad: " ++ s)\nmain :: IO ()\nmain = do\n  print (mapM parse ["1", "22"])\n  print (mapM parse ["1", "x"])\n  print (fmap (+1) (parse "41"))`, 'Right [1,22]\nLeft "bad: x"\nRight 42\n'],
  ['nestedPatterns', `f :: [(Int, Maybe Char)] -> String\nf [] = ""\nf ((_, Just c) : rest) = c : f rest\nf ((n, Nothing) : rest) = show n ++ f rest\nmain :: IO ()\nmain = putStrLn (f [(1, Just 'a'), (2, Nothing), (3, Just 'z')])`, 'a2z\n'],
  ['letPoly', `main :: IO ()\nmain = do\n  let pair x = (x, x)\n  print (pair 'a', pair True)`, '((\'a\',\'a\'),(True,True))\n'],
  ['closures', `adder :: Int -> (Int -> Int)\nadder n = \\x -> x + n\nmain :: IO ()\nmain = print (map (adder 10) [1, 2], (adder 1 . adder 2) 0)`, '([11,12],3)\n'],
  ['dataList', `import Data.List (sort, nub, group, sortBy, intercalate, isPrefixOf, partition)\nimport Data.Ord (comparing)\nmain :: IO ()\nmain = do\n  print (sort [3,1,2], nub [1,1,2,3,3])\n  print (map length (group "aabccc"))\n  print (sortBy (comparing snd) [(1,'c'),(2,'a')])\n  putStrLn (intercalate ", " ["a","b","c"])\n  print ("ab" \`isPrefixOf\` "abc", partition even [1..6])`, '([1,2,3],[1,2,3])\n[2,1,3]\n[(2,\'a\'),(1,\'c\')]\na, b, c\n(True,([2,4,6],[1,3,5]))\n'],
  ['showDouble', `main :: IO ()\nmain = mapM_ print [0.1, 1.0, 1.0e-2, 1.5e7, 123.456, fromIntegral (7 :: Int) / 2]`, '0.1\n1.0\n1.0e-2\n1.5e7\n123.456\n3.5\n'],
  ['showString', `main :: IO ()\nmain = print ["a\\"b", "tab\\t", "\\955"]`, '["a\\"b","tab\\t","\\955"]\n'],
  ['iterate', `main :: IO ()\nmain = print (takeWhile (< 100) (iterate (* 2) 1), take 3 (repeat 'x'), take 5 (cycle [1,2]))`, '([1,2,4,8,16,32,64],"xxx",[1,2,1,2,1])\n'],
  ['newtype', `newtype Wrapper = Wrapper { unwrap :: Int } deriving (Show, Eq)\nmain :: IO ()\nmain = print (Wrapper 3, unwrap (Wrapper 4))`, '(Wrapper {unwrap = 3},4)\n'],
  ['multiRecord', `data Shape = Circle { radius :: Double } | Rect { w :: Double, h :: Double } deriving Show\nmain :: IO ()\nmain = do\n  print (radius (Circle 2))\n  print [Circle 1, Rect 2 3]`, '2.0\n[Circle {radius = 1.0},Rect {w = 2.0, h = 3.0}]\n'],
  ['whereGuardsShared', `bmi :: Double -> Double -> String\nbmi weight height\n  | v <= 18.5 = "under"\n  | v <= 25.0 = "normal"\n  | otherwise = "over"\n  where v = weight / height ^ 2\nmain :: IO ()\nmain = mapM_ (putStrLn . uncurry bmi) [(50, 1.8), (70, 1.75), (100, 1.7)]`, 'under\nnormal\nover\n'],
  ['caseOf', `main :: IO ()\nmain = do\n  let xs = [1, 2, 3] :: [Int]\n  case xs of\n    (a:b:_) -> print (a + b)\n    _ -> putStrLn "short"`, '3\n'],
  ['zipUnzip', `main :: IO ()\nmain = print (zip [1,2,3] "ab", unzip [(1,'a'),(2,'b')], zip3 [1,2] "xy" [True,False])`, '([(1,\'a\'),(2,\'b\')],([1,2],"ab"),[(1,\'x\',True),(2,\'y\',False)])\n'],
  ['maybeFns', `import Data.Maybe\nmain :: IO ()\nmain = print (fromMaybe 0 Nothing, catMaybes [Just 1, Nothing, Just 3], mapMaybe (\\x -> if x > 1 then Just (x * 2) else Nothing) [1,2,3], lookup 2 [(1,"a"),(2,"b")])`, '(0,[1,3],[4,6],Just "b")\n'],
  ['foldsAndScan', `main :: IO ()\nmain = print (foldr (\\x acc -> x : take 2 acc) [] [1..10], scanl (+) 0 [1,2,3], foldl1 max [3,7,2])`, '([1,2,3],[0,1,3,6],7)\n'],
  ['charFns', `import Data.Char\nmain :: IO ()\nmain = print (ord 'a', chr 98, isDigit '7', digitToInt 'f', map toLower "ABC")`, '(97,\'b\',True,15,"abc")\n'],
  ['wordsCount', `countWords :: String -> Int\ncountWords = length . words\nmain :: IO ()\nmain = print (countWords "the quick  brown fox")`, '4\n'],
  ['quicksort', `qsort :: Ord a => [a] -> [a]\nqsort [] = []\nqsort (p:xs) = qsort [x | x <- xs, x < p] ++ [p] ++ qsort [x | x <- xs, x >= p]\nmain :: IO ()\nmain = print (qsort [3,1,4,1,5,9,2,6])`, '[1,1,2,3,4,5,6,9]\n'],
  ['primes', `primes :: [Int]\nprimes = sieve [2..]\n  where sieve (p:xs) = p : sieve [x | x <- xs, x \`mod\` p /= 0]\nmain :: IO ()\nmain = print (take 10 primes)`, '[2,3,5,7,11,13,17,19,23,29]\n'],
  ['typeclassDefault', `class Container f where\n  empty :: f a\n  insert :: a -> f a -> f a\n  toL :: f a -> [a]\nnewtype Box a = Box [a]\ninstance Container Box where\n  empty = Box []\n  insert x (Box xs) = Box (x : xs)\n  toL (Box xs) = xs\nmain :: IO ()\nmain = print (toL (insert 1 (insert 2 (empty :: Box Int))))`, '[1,2]\n'],
  ['ordInstance', `data P = P Int Int deriving (Eq, Show)\ninstance Ord P where\n  compare (P a b) (P c d) = compare (a + b) (c + d)\nmain :: IO ()\nmain = print (maximum [P 1 5, P 3 1, P 2 2], P 1 1 < P 0 3)`, '(P 1 5,True)\n'],
  ['semigroupInstance', `newtype MaxI = MaxI Int deriving Show\ninstance Semigroup MaxI where\n  MaxI a <> MaxI b = MaxI (max a b)\ninstance Monoid MaxI where\n  mempty = MaxI minBound\nmain :: IO ()\nmain = print (mconcat [MaxI 3, MaxI 9, MaxI 2])`, 'MaxI 9\n'],
  ['readLoop', `loop :: Int -> IO ()\nloop total = do\n  line <- getLine\n  if line == "done"\n    then putStrLn ("total " ++ show total)\n    else loop (total + read line)\nmain :: IO ()\nmain = loop 0`, '3\n4\ndone\ntotal 7\n', ['3', '4', 'done']],
  ['readMaybe', `import Text.Read (readMaybe)\nmain :: IO ()\nmain = print (readMaybe "12" :: Maybe Int, readMaybe "x1" :: Maybe Int, readMaybe "2.5" :: Maybe Double)`, '(Just 12,Nothing,Just 2.5)\n'],
  ['operatorSection', `main :: IO ()\nmain = print (filter (\`elem\` [2,4]) [1..5], (subtract 3) 10, (\`div\` 3) 10, (3 \`div\`) 10)`, '([2,4],7,3,0)\n'],
  ['infiniteZip', `main :: IO ()\nmain = print (zip [0..] "abc")`, '[(0,\'a\'),(1,\'b\'),(2,\'c\')]\n'],
  ['negativeNumbers', `main :: IO ()\nmain = print (abs (-5), negate 3, -2 + 1, (-7) \`mod\` 3, (-7) \`rem\` 3, (-7) \`quot\` 2)`, '(5,-3,-1,2,-1,-3)\n'],
  ['localOperator', `main :: IO ()\nmain = print (3 |> (+1))\n  where x |> f = f x`, '4\n'],
  ['showsComplex', `data T = T Int (Maybe [Int]) deriving Show\nmain :: IO ()\nmain = print (T (-1) (Just [1,2]))`, 'T (-1) (Just [1,2])\n'],
  ['mutualLocal', `f :: Int -> Bool\nf n = ev n\n  where\n    ev 0 = True\n    ev k = od (k - 1)\n    od 0 = False\n    od k = ev (k - 1)\nmain :: IO ()\nmain = print (f 10, f 7)`, '(True,False)\n'],
  ['applicative', `main :: IO ()\nmain = print ((+) <$> Just 3 <*> Just 4, pure 5 :: [Int], (,) <$> [1,2] <*> "ab")`, '(Just 7,[5],[(1,\'a\'),(1,\'b\'),(2,\'a\'),(2,\'b\')])\n'],
  ['enumDouble', `main :: IO ()\nmain = print ([1.0, 1.5 .. 3.0] :: [Double], [10, 8 .. 1] :: [Int])`, '([1.0,1.5,2.0,2.5,3.0],[10,8,6,4,2])\n'],
  ['errorCall', `safeHead :: [a] -> a\nsafeHead [] = error "empty!"\nsafeHead (x:_) = x\nmain :: IO ()\nmain = print (safeHead ([] :: [Int]))`, 'ERR:empty!'],
  ['missingInstance', `data X = X\nmain :: IO ()\nmain = print X`, 'ERR:Show X'],
  ['ambiguousRead', `main :: IO ()\nmain = print (read "1")`, 'ERR:모호'],
]
function run(source, input) {
  const doc = compileSource(source)
  const main = doc.functions.find((f) => f.name === 'main')
  const r = evaluateSource(doc, main.id, { ...SOURCE_LIMITS, milliseconds: 20000 }, { input })
  return r.waiting ? `WAITING ${r.output}` : r.error ? `ERR:${r.error.message}` : r.output
}
for (const [name, source, want, input] of [...basics, ...programs]) test(`haskell program: ${name}`, () => {
  let got
  try { got = run(source, input) } catch (error) { got = `ERR:${error.message}` }
  if (want.startsWith('ERR:')) assert.ok(got.startsWith('ERR:') && got.includes(want.slice(4)), got)
  else assert.equal(got, want)
})

test('the guess-number example plays to the end with scripted guesses', () => {
  const source = readFileSync(new URL('../examples/GuessNumber.hs', import.meta.url), 'utf8')
  const doc = compileSource(source)
  let r = evaluateSource(doc, doc.functions.find((f) => f.name === 'main').id)
  for (const line of ['abc', '500']) r = r.resume(line)
  let lo = 1, hi = 100
  while (r.waiting) {
    const guess = Math.floor((lo + hi) / 2), before = r.output.length
    r = r.resume(String(guess))
    const said = r.output.slice(before)
    if (said.includes('더 큰')) lo = guess + 1
    else if (said.includes('더 작은')) hi = guess - 1
  }
  assert.equal(r.error, undefined)
  assert.match(r.output, /숫자를 입력하세요[\s\S]*범위 밖입니다[\s\S]*번 만에 맞췄습니다/)
})
