-- 숫자 맞추기 게임: 1부터 100 사이의 비밀 숫자를 맞춰 보세요.
module Main where

import System.IO (hFlush, stdout)
import System.Random (randomRIO)
import Text.Read (readMaybe)

data Hint = TooSmall | TooBig | Correct
  deriving (Show, Eq)

judge :: Int -> Int -> Hint
judge secret guess
  | guess < secret = TooSmall
  | guess > secret = TooBig
  | otherwise = Correct

message :: Hint -> String
message TooSmall = "더 큰 수입니다. ↑"
message TooBig = "더 작은 수입니다. ↓"
message Correct = "정답입니다!"

main :: IO ()
main = do
  putStrLn "=== 숫자 맞추기 게임 ==="
  putStrLn "1부터 100 사이의 숫자를 하나 골랐습니다."
  secret <- randomRIO (1, 100)
  play secret 1

play :: Int -> Int -> IO ()
play secret tries = do
  putStr ("시도 " ++ show tries ++ " > ")
  hFlush stdout
  line <- getLine
  case readMaybe line :: Maybe Int of
    Nothing -> do
      putStrLn "1부터 100 사이의 숫자를 입력하세요."
      play secret tries
    Just guess
      | guess < 1 || guess > 100 -> do
          putStrLn "범위 밖입니다 (1~100)."
          play secret tries
      | otherwise -> do
          let hint = judge secret guess
          putStrLn (message hint)
          if hint == Correct
            then putStrLn (show tries ++ "번 만에 맞췄습니다. 🎉")
            else play secret (tries + 1)
