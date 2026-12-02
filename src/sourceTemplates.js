// Templates: complete Haskell programs to start from (프로젝트 › 템플릿).
// The games use the app's `Game` module — `play (program initial view
// handle step)`, gloss's play with an Elm-style widget view — and were the
// manual graph editor's example projects (src/examples/), now written as
// the Haskell they stood for.
const GAME_STEP = String.raw`step :: Double -> Model -> Model
step _ m = m`

export const SOURCE_TEMPLATES = [
  { id: 'hello', title: '인사 (IO · getLine)', source: String.raw`main :: IO ()
main = do
  putStrLn "What is your name?"
  name <- getLine
  putStrLn ("Hello, " ++ name ++ "!")
` },
  { id: 'recursion', title: '재귀와 리스트', source: String.raw`factorial :: Integer -> Integer
factorial 0 = 1
factorial n = n * factorial (n - 1)

quicksort :: Ord a => [a] -> [a]
quicksort [] = []
quicksort (p:xs) = quicksort [x | x <- xs, x < p] ++ [p] ++ quicksort [x | x <- xs, x >= p]

result :: [Integer]
result = quicksort [factorial 5, 3, 42, factorial 3, 7]
` },
  { id: 'blankGame', title: '빈 게임', source: String.raw`import Game

data Model = Model { count :: Int } deriving (Eq, Show)
data Msg = Increment deriving (Eq, Show)

initial :: Model
initial = Model 0

handle :: Msg -> Model -> Model
handle Increment m = m { count = count m + 1 }

view :: Model -> Widget Msg
view m = column [text ("Count: " ++ show (count m)), button "+1" Increment]

${GAME_STEP}

main :: IO ()
main = play (program initial view handle step)
` },
  { id: 'clickCounter', title: '클릭 카운터', source: String.raw`import Game

data Model = Model { clicks :: Int, perClick :: Int, rate :: Int, elapsed :: Int } deriving Show
data Msg = Click | Buy | BuyAuto deriving (Eq, Show)

initial :: Model
initial = Model 0 1 0 0

purchase :: Int -> (Model -> Model) -> Model -> Model
purchase cost upgrade m
  | clicks m >= cost = upgrade (m { clicks = clicks m - cost })
  | otherwise = m

handle :: Msg -> Model -> Model
handle Click m = m { clicks = clicks m + perClick m }
handle Buy m = purchase 10 (\x -> x { perClick = perClick x + 1 }) m
handle BuyAuto m = purchase 25 (\x -> x { rate = rate x + 1 }) m

-- rate clicks for each whole second of play (elapsed counts milliseconds)
step :: Double -> Model -> Model
step dt m = m { clicks = clicks m + rate m * (div t 1000 - div e 1000), elapsed = t }
  where
    e = elapsed m
    t = e + round (dt * 1000)

view :: Model -> Widget Msg
view m = column
  [ heading "Click counter"
  , text ("Clicks: " ++ show (clicks m))
  , text ("Per click: " ++ show (perClick m) ++ " · Per second: " ++ show (rate m))
  , button "Click!" Click
  , row [button "+1 per click (10)" Buy, button "+1 per second (25)" BuyAuto]
  , progress (fromIntegral (clicks m) / 25)
  ]

-- Space clicks too
keys :: String -> Maybe Msg
keys k = if k == " " then Just Click else Nothing

main :: IO ()
main = play (withSubscriptions (\_ -> onKey keys) (withStepsPerSecond 20 (program initial view handle step)))
` },
  { id: 'vending', title: '자판기 (함수와 타입)', source: String.raw`import Game

data Msg = Coin100 | Coin500 | Refund deriving (Eq, Show)

insert :: Int -> Int -> Int
insert coin total = coin + total

refund :: Int -> Int
refund _ = 0

handle :: Msg -> Int -> Int
handle Coin100 = insert 100
handle Coin500 = insert 500
handle Refund = refund

view :: Int -> Widget Msg
view total = column
  [ heading "Vending machine"
  , text ("Balance: " ++ show total ++ " won")
  , row [button "+100" Coin100, button "+500" Coin500, button "Refund" Refund]
  ]

step :: Double -> Int -> Int
step _ total = total

main :: IO ()
main = play (program 0 view handle step)
` },
  { id: 'nim', title: '님 (조건)', source: String.raw`import Game

data Model = Model { left :: Int, cpuLast :: Int } deriving Show
data Msg = Take1 | Take2 | Restart deriving (Eq, Show)

initial :: Model
initial = Model 20 0

-- only one stone left: take it
yourTake :: Int -> Model -> Int
yourTake k m = if left m == 1 then 1 else k

-- the CPU leaves a multiple of 3 whenever it can
cpuTake :: Int -> Int
cpuTake l = if r == 0 then 1 else r
  where r = mod l 3

move :: Int -> Model -> Model
move k m
  | left m == 0 = m
  | otherwise = Model (l - c) c
  where
    l = left m - yourTake k m
    c = if l == 0 then 0 else cpuTake l

status :: Model -> String
status m
  | left m == 0 && cpuLast m == 0 = "You took the last stone — you win!"
  | left m == 0 = "The CPU took the last stone — you lose."
  | cpuLast m == 0 = "Take 1 or 2. Whoever takes the last stone wins."
  | otherwise = "The CPU took " ++ show (cpuLast m) ++ ". Your move."

handle :: Msg -> Model -> Model
handle Take1 m = move 1 m
handle Take2 m = move 2 m
handle Restart _ = initial

view :: Model -> Widget Msg
view m = column
  [ heading "Nim"
  , text ("Stones left: " ++ show (left m))
  , text (concat (replicate (left m) "● "))
  , text (status m)
  , row [button "Take 1" Take1, button "Take 2" Take2, button "New game" Restart]
  ]

${GAME_STEP}

main :: IO ()
main = play (program initial view handle step)
` },
  { id: 'dice', title: '주사위 (난수 · 그림)', source: String.raw`import Game
import System.Random

data Model = Model { face :: Int, gen :: StdGen } deriving Show
data Msg = Roll deriving (Eq, Show)

initial :: Model
initial = Model 1 (mkStdGen 2026)

roll :: Model -> Model
roll m = Model n g
  where (n, g) = randomR (1, 6) (gen m)

handle :: Msg -> Model -> Model
handle Roll m = roll m

view :: Model -> Widget Msg
view m = column
  [ heading "Dice"
  , drawing 160 160 (color red (rectangleSolid 120 120) <> color white (circleSolid (fromIntegral (face m) * 8)))
  , text ("You rolled " ++ show (face m))
  , button "Roll" Roll
  ]

${GAME_STEP}

main :: IO ()
main = play (program initial view handle step)
` },
  { id: 'damage', title: '데미지 (커링과 합성)', source: String.raw`import Game

data Model = Model { sharp :: Bool, crit :: Bool, armor :: Bool, critFirst :: Bool } deriving Show
data Msg = Sharpen | Crit | Armor | Swap deriving (Eq, Show)

initial :: Model
initial = Model False False False False

-- each upgrade is a function: switched on, or the identity
weapon :: Bool -> Int -> Int
weapon b = if b then (+ 5) else id

critical :: Bool -> Int -> Int
critical b = if b then (* 2) else id

shield :: Bool -> Int -> Int
shield b = if b then subtract 3 else id

-- the hit is their composition: (* 2) . (+ 5) is not (+ 5) . (* 2)
pipeline :: Model -> Int -> Int
pipeline m = shield (armor m) . (if critFirst m then w . c else c . w)
  where
    w = weapon (sharp m)
    c = critical (crit m)

damage :: Model -> Int
damage m = pipeline m 10

label :: Bool -> String -> String
label b s = if b then s else "id"

formula :: Model -> String
formula m = label (armor m) "(-3)" ++ " . " ++ (if critFirst m then w ++ " . " ++ c else c ++ " . " ++ w) ++ " $ 10"
  where
    w = label (sharp m) "(+5)"
    c = label (crit m) "(*2)"

handle :: Msg -> Model -> Model
handle Sharpen m = m { sharp = not (sharp m) }
handle Crit m = m { crit = not (crit m) }
handle Armor m = m { armor = not (armor m) }
handle Swap m = m { critFirst = not (critFirst m) }

view :: Model -> Widget Msg
view m = column
  [ heading "Damage pipeline"
  , text (formula m)
  , text ("Damage: " ++ show (damage m))
  , drawing 260 30 (color red (rectangleSolid (fromIntegral (damage m) * 8) 20))
  , row [button "Sharpen (+5)" Sharpen, button "Critical (*2)" Crit, button "Armor (-3)" Armor, button "Swap order" Swap]
  ]

${GAME_STEP}

main :: IO ()
main = play (program initial view handle step)
` },
  { id: 'rps', title: '가위바위보 (데이터 타입)', source: String.raw`import Game
import System.Random

data Hand = Rock | Paper | Scissors deriving (Eq, Show)
data Result = Win | Lose | Draw deriving (Eq, Show)
data Model = Model { mine :: Maybe Hand, theirs :: Maybe Hand, outcome :: Maybe Result, gen :: StdGen, score :: Int } deriving Show
data Msg = Throw Hand deriving (Eq, Show)

initial :: Model
initial = Model Nothing Nothing Nothing (mkStdGen 2026) 0

beats :: Hand -> Hand -> Bool
beats Rock Scissors = True
beats Paper Rock = True
beats Scissors Paper = True
beats _ _ = False

judge :: Hand -> Hand -> Result
judge a b
  | a == b = Draw
  | beats a b = Win
  | otherwise = Lose

points :: Result -> Int
points Win = 1
points Lose = -1
points Draw = 0

toHand :: Int -> Hand
toHand 0 = Rock
toHand 1 = Paper
toHand _ = Scissors

throwHand :: Hand -> Model -> Model
throwHand h m = Model (Just h) (Just c) (Just r) g (score m + points r)
  where
    (i, g) = randomR (0, 2) (gen m)
    c = toHand i
    r = judge h c

handle :: Msg -> Model -> Model
handle (Throw h) m = throwHand h m

handText :: Maybe Hand -> String
handText = maybe "—" show

verdict :: Result -> String
verdict Win = "You win!"
verdict Lose = "You lose."
verdict Draw = "Draw."

view :: Model -> Widget Msg
view m = column
  [ heading "Rock · Paper · Scissors"
  , text ("You: " ++ handText (mine m))
  , text ("CPU: " ++ handText (theirs m))
  , text (maybe "Pick a hand." verdict (outcome m))
  , text ("Score: " ++ show (score m))
  , row [button "Rock" (Throw Rock), button "Paper" (Throw Paper), button "Scissors" (Throw Scissors)]
  ]

${GAME_STEP}

main :: IO ()
main = play (program initial view handle step)
` },
  { id: 'simon', title: '사이먼 (리스트와 재귀)', source: String.raw`import Game
import System.Random

data Pad = Red | Green | Blue | Yellow deriving (Eq, Show)
data Model = Model { pattern :: [Pad], entered :: [Pad], gen :: StdGen, best :: Int, failed :: Bool } deriving Show
data Msg = Press Pad | Start deriving (Eq, Show)

pads :: [Pad]
pads = [Red, Green, Blue, Yellow]

-- one more random pad at the end of the pattern
grow :: Model -> Model
grow m = Model (pattern m ++ [pads !! i]) [] g (max (best m) (length (pattern m))) False
  where (i, g) = randomR (0, 3) (gen m)

check :: Model -> Model
check m
  | take (length e) p /= e = m { failed = True }
  | length e == length p = grow m
  | otherwise = m
  where
    p = pattern m
    e = entered m

press :: Pad -> Model -> Model
press p m
  | failed m = m
  | otherwise = check (m { entered = entered m ++ [p] })

start :: Model -> Model
start m = grow (Model [] [] (gen m) (best m) False)

handle :: Msg -> Model -> Model
handle (Press p) m = press p m
handle Start m = start m

padColor :: Pad -> Color
padColor Red = red
padColor Green = green
padColor Blue = blue
padColor Yellow = yellow

padButton :: Pad -> Widget Msg
padButton p = withColor (padColor p) (button (show p) (Press p))

names :: [Pad] -> String
names = concatMap (\p -> show p ++ " ")

hint :: Model -> String
hint m
  | failed m = "Wrong! Best: " ++ show (best m) ++ " rounds"
  | null (entered m) = "Remember: " ++ names (pattern m)
  | otherwise = "Now repeat it: " ++ names (entered m)

view :: Model -> Widget Msg
view m = column
  [ heading "Simon"
  , text ("Round " ++ show (length (pattern m)))
  , text (hint m)
  , row (map padButton pads)
  , button "New game" Start
  ]

initial :: Model
initial = start (Model [] [] (mkStdGen 7) 0 False)

${GAME_STEP}

main :: IO ()
main = play (program initial view handle step)
` },
  { id: 'highLow', title: '하이로우 (타입 클래스)', source: String.raw`import Game
import System.Random

-- deriving gives the order (Ord: constructor order) and the names (Show)
data Rank = Two | Three | Four | Five | Six | Seven | Eight | Nine | Ten | Jack | Queen | King | Ace
  deriving (Eq, Ord, Show, Enum, Bounded)
data Model = Model { current :: Rank, gen :: StdGen, streak :: Int, best :: Int, message :: String } deriving Show
data Msg = Hi | Lo deriving (Eq, Show)

ranks :: [Rank]
ranks = [minBound .. maxBound]

guess :: Bool -> Model -> Model
guess up m = Model next g s (max (best m) s) (show (current m) ++ " → " ++ show next ++ mark)
  where
    (i, g) = randomR (0, 12) (gen m)
    next = ranks !! i
    ok = case compare next (current m) of
      LT -> not up
      EQ -> True
      GT -> up
    s = if ok then streak m + 1 else 0
    mark = if ok then "  ✓" else "  ✗"

handle :: Msg -> Model -> Model
handle Hi m = guess True m
handle Lo m = guess False m

view :: Model -> Widget Msg
view m = column
  [ heading "High · Low"
  , text ("Card: " ++ show (current m))
  , text (message m)
  , text ("Streak " ++ show (streak m) ++ "  ·  Best " ++ show (best m))
  , row [button "Higher" Hi, button "Lower" Lo]
  ]

initial :: Model
initial = Model Seven (mkStdGen 2026) 0 0 "Higher or lower?"

${GAME_STEP}

main :: IO ()
main = play (program initial view handle step)
` },
  { id: 'blackjack', title: '블랙잭 (리스트)', source: String.raw`import Game
import System.Random
import Data.List (sortBy)

-- a card is its rank: 1 = Ace … 13 = King
data Phase = Playing | Won | Lost | Push deriving (Eq, Show)
data Model = Model { deck :: [Int], player :: [Int], dealer :: [Int], gen :: StdGen, phase :: Phase, wins :: Int, losses :: Int } deriving Show
data Msg = Hit | Stand | Deal deriving (Eq, Show)

cardValue :: Int -> Int
cardValue r = min r 10

-- an Ace counts 1, or 11 when that fits
score :: [Int] -> Int
score h = if elem 1 h && s + 10 <= 21 then s + 10 else s
  where s = sum (map cardValue h)

-- an infinite list of random keys
rolls :: StdGen -> [Int]
rolls g = r : rolls g'
  where (r, g') = randomR (0, 1000000) g

-- sort the cards by random keys
shuffle :: StdGen -> [Int] -> [Int]
shuffle g xs = map snd (sortBy (\a b -> compare (fst a) (fst b)) (zip (rolls g) xs))

fullDeck :: [Int]
fullDeck = concatMap (replicate 4) [1 .. 13]

deal :: Model -> Model
deal m = Model (drop 4 d) (take 2 d) (take 2 (drop 2 d)) g' Playing (wins m) (losses m)
  where
    (seed, g') = randomR (0, 1000000000) (gen m)
    d = shuffle (mkStdGen seed) fullDeck

isPlaying :: Model -> Bool
isPlaying m = phase m == Playing

drawPlayer :: Model -> Model
drawPlayer m = m { deck = drop 1 (deck m), player = player m ++ take 1 (deck m) }

drawDealer :: Model -> Model
drawDealer m = m { deck = drop 1 (deck m), dealer = dealer m ++ take 1 (deck m) }

settle :: Phase -> Model -> Model
settle Won m = m { phase = Won, wins = wins m + 1 }
settle Lost m = m { phase = Lost, losses = losses m + 1 }
settle p m = m { phase = p }

hit :: Model -> Model
hit m
  | not (isPlaying m) = m
  | score (player next) > 21 = settle Lost next
  | otherwise = next
  where next = drawPlayer m

-- the dealer draws to 17
dealerPlay :: Model -> Model
dealerPlay m = if score (dealer m) >= 17 then m else dealerPlay (drawDealer m)

outcome :: Model -> Phase
outcome m
  | d > 21 || p > d = Won
  | p == d = Push
  | otherwise = Lost
  where
    p = score (player m)
    d = score (dealer m)

stand :: Model -> Model
stand m
  | isPlaying m = settle (outcome d) d
  | otherwise = m
  where d = dealerPlay m

nextRound :: Model -> Model
nextRound m = if isPlaying m then m else deal m

handle :: Msg -> Model -> Model
handle Hit = hit
handle Stand = stand
handle Deal = nextRound

cardName :: Int -> String
cardName r = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"] !! (r - 1)

showHand :: [Int] -> String
showHand = concatMap (\r -> cardName r ++ " ")

-- the dealer's second card stays hidden while you play
dealerLine :: Model -> String
dealerLine m
  | isPlaying m = "Dealer: " ++ showHand (take 1 (dealer m)) ++ "??"
  | otherwise = "Dealer: " ++ showHand (dealer m) ++ "(" ++ show (score (dealer m)) ++ ")"

playerLine :: Model -> String
playerLine m = "You: " ++ showHand (player m) ++ "(" ++ show (score (player m)) ++ ")"

status :: Phase -> String
status Playing = "Hit or stand?"
status Won = "You win!"
status Lost = "You lose."
status Push = "Push — a tie."

view :: Model -> Widget Msg
view m = column
  [ heading "Blackjack"
  , text (dealerLine m)
  , text (playerLine m)
  , text (status (phase m))
  , row [button "Hit" Hit, button "Stand" Stand, button "Deal" Deal]
  , text ("Wins " ++ show (wins m) ++ "  ·  Losses " ++ show (losses m))
  ]

initial :: Model
initial = deal (Model [] [] [] (mkStdGen 2026) Playing 0 0)

${GAME_STEP}

main :: IO ()
main = play (program initial view handle step)
` },
]
