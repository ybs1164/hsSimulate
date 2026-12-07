{-# LANGUAGE OverloadedStrings #-}

module SourceOffsets (SourceOffsets, inputOffsets, pointSpan, spanValue, spanSuffix, utf16Length) where

import Data.Aeson (Value, object, (.=))
import Data.Char (ord)
import qualified Data.IntMap.Strict as IntMap
import Data.List (foldl', scanl')
import qualified Language.Haskell.Exts as H

data SourceOffsets = SourceOffsets
  { lineColumns :: IntMap.IntMap (IntMap.IntMap Int)
  , utf16Length :: Int
  }

-- haskell-src-exts reports one-based physical line/columns with eight-column
-- tabs and one column per Unicode code point. VS Code uses UTF-16 offsets.
inputOffsets :: String -> SourceOffsets
inputOffsets source = SourceOffsets (IntMap.fromDistinctAscList (rows 1 0 source)) total
  where
    total = foldl' (\n c -> n + width c) 0 source
    rows line start input =
      let (contents, next) = break (== '\n') input
          columns = scanl' advance (1, start) contents
          row = (line, IntMap.fromDistinctAscList columns)
      in row : case next of
        [] -> []
        _ : rest -> rows (line + 1) (snd (last columns) + 1) rest
    advance (column, offset) ch =
      (column + if ch == '\t' then 8 - ((column - 1) `mod` 8) else 1, offset + width ch)

width :: Char -> Int
width ch
  | ord ch > 0xffff = 2
  | otherwise = 1

offsetAt :: SourceOffsets -> Int -> Int -> Int
offsetAt offsets line column =
  case IntMap.lookup line (lineColumns offsets) of
    Nothing -> if line < 1 then 0 else utf16Length offsets
    Just columns -> maybe 0 snd (IntMap.lookupLE (max 1 column) columns)

spanValue :: SourceOffsets -> H.SrcSpanInfo -> Value
spanValue offsets info =
  let (start, end) = spanBounds offsets info in range start (max start end)

-- The native parser uses one span for a qualified-name token. Its terminal
-- identifier or operator is the suffix of that token seen by the language server.
spanSuffix :: SourceOffsets -> H.SrcSpanInfo -> String -> Value
spanSuffix offsets info suffix =
  let (start, end) = spanBounds offsets info
      suffixWidth = foldl' (\n ch -> n + width ch) 0 suffix
  in range (max start (end - suffixWidth)) (max start end)

spanBounds :: SourceOffsets -> H.SrcSpanInfo -> (Int, Int)
spanBounds offsets info = (start, end)
  where
    loc = H.srcInfoSpan info
    start = offsetAt offsets (H.srcSpanStartLine loc) (H.srcSpanStartColumn loc)
    end = offsetAt offsets (H.srcSpanEndLine loc) (H.srcSpanEndColumn loc)

pointSpan :: SourceOffsets -> Int -> Int -> Value
pointSpan offsets line column = range start (max start end)
  where
    start = offsetAt offsets line column
    next = IntMap.lookup line (lineColumns offsets) >>= IntMap.lookupGT column
    end = maybe (min (start + 1) (utf16Length offsets)) snd next

range :: Int -> Int -> Value
range start end = object ["start" .= start, "end" .= end]
