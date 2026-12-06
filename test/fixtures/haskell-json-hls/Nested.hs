module Nested where

double :: Int -> Int
double n = n + n

addOne :: Int -> Int
addOne n = n + 1

result :: Int
result = addOne (double 3)
