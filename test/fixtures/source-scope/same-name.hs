f :: Int -> Int
f i = g i + i

g :: Int -> Int
g i = i * 2

result :: Int
result = f 3
