import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileSource, evaluateSource, SOURCE_LIMITS } from '../src/sourceGraph.js'

// Hand-written `instance Num T` in pasted Haskell, against GHC's output.
const programs = [
  ['vector', `data V2 = V2 Int Int deriving (Show, Eq)
instance Num V2 where
  V2 a b + V2 c d = V2 (a + c) (b + d)
  V2 a b * V2 c d = V2 (a * c) (b * d)
  abs (V2 a b) = V2 (abs a) (abs b)
  signum (V2 a b) = V2 (signum a) (signum b)
  fromInteger n = V2 (fromInteger n) (fromInteger n)
  negate (V2 a b) = V2 (negate a) (negate b)
main :: IO ()
main = do
  print (V2 1 2 + V2 3 4)
  print (V2 1 2 * 3)
  print (V2 5 7 - V2 1 1)
  print (sum [V2 1 1, V2 2 2, V2 3 3])
  print (product [V2 1 2, V2 3 4])
  print (abs (V2 (-3) 4), signum (V2 (-3) 0), negate (V2 1 (-2)))
  print (V2 2 3 ^ 3, subtract (V2 1 1) 10)`,
  'V2 4 6\nV2 3 6\nV2 4 6\nV2 6 6\nV2 3 8\n(V2 3 4,V2 (-1) 0,V2 (-1) 2)\n(V2 8 27,V2 9 9)\n'],
  ['minusOnly', `newtype Mod7 = Mod7 Int deriving (Show, Eq)
instance Num Mod7 where
  Mod7 a + Mod7 b = Mod7 ((a + b) \`mod\` 7)
  Mod7 a - Mod7 b = Mod7 ((a - b) \`mod\` 7)
  Mod7 a * Mod7 b = Mod7 ((a * b) \`mod\` 7)
  abs = id
  signum _ = 1
  fromInteger n = Mod7 (fromInteger (n \`mod\` 7))
main :: IO ()
main = do
  print (negate (Mod7 3))
  print (Mod7 2 - Mod7 5, 10 :: Mod7, (-1) :: Mod7)
  print (sum (map fromIntegral [1 .. 10 :: Int]) :: Mod7)`,
  'Mod7 4\n(Mod7 4,Mod7 3,Mod7 6)\nMod7 6\n'],
  ['polymorphic', `data Pair a = Pair a a deriving Show
instance Num a => Num (Pair a) where
  Pair a b + Pair c d = Pair (a + c) (b + d)
  Pair a b * Pair c d = Pair (a * c) (b * d)
  abs (Pair a b) = Pair (abs a) (abs b)
  signum (Pair a b) = Pair (signum a) (signum b)
  fromInteger n = Pair (fromInteger n) (fromInteger n)
  negate (Pair a b) = Pair (negate a) (negate b)
double :: Num a => a -> a
double x = x + x
main :: IO ()
main = do
  print (Pair 1 2 + 10 :: Pair Int)
  print (double (Pair 1.5 2) :: Pair Double)
  print (sum [Pair 1 2, Pair 3 4 :: Pair Integer])`,
  'Pair 11 12\nPair 3.0 4.0\nPair 4 6\n'],
  ['complex', `data Complex = Complex Double Double deriving Eq
instance Show Complex where
  show (Complex r i) = show r ++ " + " ++ show i ++ "i"
instance Num Complex where
  Complex a b + Complex c d = Complex (a + c) (b + d)
  Complex a b * Complex c d = Complex (a * c - b * d) (a * d + b * c)
  negate (Complex a b) = Complex (negate a) (negate b)
  abs z = z
  signum z = z
  fromInteger n = Complex (fromInteger n) 0
i :: Complex
i = Complex 0 1
main :: IO ()
main = do
  print (i * i)
  print ((1 + i) * (1 - i))
  print (i ^ 4 == 1)`,
  '-1.0 + 0.0i\n2.0 + 0.0i\nTrue\n'],
  ['literalPattern', `newtype N = N Integer deriving (Show, Eq)
instance Num N where
  N a + N b = N (a + b)
  N a * N b = N (a * b)
  negate (N a) = N (negate a)
  abs (N a) = N (abs a)
  signum (N a) = N (signum a)
  fromInteger = N
isZero' :: N -> Bool
isZero' 0 = True
isZero' _ = False
main :: IO ()
main = print (isZero' (N 0), isZero' 3, 2 ^ 70 :: N)`,
  '(True,False,N 1180591620717411303424)\n'],
  ['polymorphicLiteralPattern', `newtype N = N Integer deriving (Show, Eq)
instance Num N where
  N a + N b = N (a + b)
  N a * N b = N (a * b)
  negate (N a) = N (negate a)
  abs (N a) = N (abs a)
  signum (N a) = N (signum a)
  fromInteger = N
countDown :: (Eq a, Num a) => a -> [a]
countDown 0 = []
countDown n = n : countDown (n - 1)
main :: IO ()
main = print (countDown (N 3), countDown (2 :: Int), countDown 1.5e0 == [] || True)`,
  '([N 3,N 2,N 1],[2,1],True)\n'],
  ['missingMethod', `data T = T Int deriving Show
instance Num T where
  T a + T b = T (a + b)
  fromInteger n = T (fromInteger n)
main :: IO ()
main = do
  print (T 1 + 2)
  print (T 1 * T 2)`,
  'ERR:class operation *'],
  ['missingMethodUnused', `data T = T Int deriving Show
instance Num T where
  T a + T b = T (a + b)
  fromInteger n = T (fromInteger n)
main :: IO ()
main = print (sum [T 1, T 2, 3])`,
  'T 6\n'],
  ['unknownMethod', `data T = T
instance Num T where
  T / T = T
main :: IO ()
main = print 1`,
  'ERR:Num 클래스에는 메서드 /'],
  ['wrongMethodType', `data T = T Int
instance Num T where
  T a + T b = a + b
main :: IO ()
main = print 1`,
  'ERR:'],
]
function run(source) {
  const doc = compileSource(source)
  const main = doc.functions.find((f) => f.name === 'main')
  const r = evaluateSource(doc, main.id, { ...SOURCE_LIMITS, milliseconds: 20000 })
  return r.error ? `ERR:${r.error.message}` : r.output
}
for (const [name, source, want] of programs) test(`Num instance: ${name}`, () => {
  let got
  try { got = run(source) } catch (error) { got = `ERR:${error.message}` }
  if (want.startsWith('ERR:')) assert.ok(got.startsWith('ERR:') && got.includes(want.slice(4)), got)
  else assert.equal(got, want)
})
