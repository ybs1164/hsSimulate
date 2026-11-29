result :: Int
result = score 3 [1,2,3,4,5,6]

score :: Int -> [Int] -> Int
score i xs = foldl add 0 (map (adjust i) (filter eligible xs))

eligible :: Int -> Bool
eligible i = mod i 2 == 0

adjust :: Int -> Int -> Int
adjust i x = if x > i then triangular x + bonus i else x * i

triangular :: Int -> Int
triangular i = if i <= 0 then 0 else i + triangular (i - 1)

bonus :: Int -> Int
bonus i = i * 2

add :: Int -> Int -> Int
add acc i = acc + i
