{-# LANGUAGE OverloadedStrings #-}

module Main (main) where

import Data.Aeson (FromJSON (parseJSON), Value, eitherDecode, encode, object, withObject, (.:), (.=))
import Data.Aeson.Types (Pair)
import qualified Data.ByteString.Lazy.Char8 as Bytes
import qualified Language.Haskell.Exts as H
import System.IO (hSetBinaryMode, stdin, stdout)

import GraphAst (moduleAst)
import SourceOffsets (SourceOffsets, inputOffsets, pointSpan, utf16Length)

data Request = Request String String

instance FromJSON Request where
  parseJSON = withObject "parser request" $ \input -> Request <$> input .: "uri" <*> input .: "source"

main :: IO ()
main = do
  hSetBinaryMode stdin True
  hSetBinaryMode stdout True
  input <- Bytes.getContents
  let response = case eitherDecode input of
        Left message -> failure "" "protocol" message (pointSpan (inputOffsets "") 1 1)
        Right (Request uri source) -> parseSource uri source
  Bytes.putStrLn (encode response)

parseSource :: String -> String -> Value
parseSource uri source
  | utf16Length offsets > 200000 =
      failure uri "support" "Source exceeds 200,000 UTF-16 code units." (pointSpan offsets 1 1)
  | otherwise =
      case H.parseModuleWithMode mode input of
        H.ParseFailed loc message ->
          failure uri "syntax" message (atLocation offsets loc)
        H.ParseOk parsed ->
          case moduleAst offsets parsed of
            Left diagnostic -> envelope uri ["error" .= diagnostic]
            Right ast -> envelope uri ["ast" .= ast]
  where
    offsets = inputOffsets source
    -- A UTF-8 BOM is not source syntax; its UTF-16 position still counts.
    input = case source of
      '\xfeff' : remaining -> ' ' : remaining
      _ -> source
    mode = H.defaultParseMode
      { H.parseFilename = uri
      , H.baseLanguage = H.Haskell2010
      , H.extensions = map H.EnableExtension
          [H.BangPatterns, H.NamedFieldPuns, H.EmptyDataDecls, H.BinaryLiterals]
      -- Preserve physical editor positions even in a source file with a LINE pragma.
      , H.ignoreLinePragmas = True
      -- hsCheck resolves flat expressions and patterns with the module's fixities.
      , H.fixities = Nothing
      }

atLocation :: SourceOffsets -> H.SrcLoc -> Value
atLocation offsets loc = pointSpan offsets (H.srcLine loc) (H.srcColumn loc)

failure :: String -> String -> String -> Value -> Value
failure uri stage message location =
  envelope uri ["error" .= object ["stage" .= stage, "message" .= message, "span" .= location]]

envelope :: String -> [Pair] -> Value
envelope uri fields = object (["version" .= (1 :: Int), "uri" .= uri] ++ fields)
