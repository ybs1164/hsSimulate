# hs simulate

Visual analysis and debugging for Haskell: paste or open Haskell 2010 code and see it as a lazy-evaluation graph — its structure, how functions call each other, each step of the computation, and where errors come from.

## Use

- **Command palette → `hs simulate: Open hs simulate`** opens the app beside your editor.
- In a `.hs` file, click the graph icon in the editor title bar (or right-click a `.hs` file in the Explorer, or run **`hs simulate: Show Haskell File as Graph`**). The file's text is loaded into the code panel and converted to a graph.
- `main :: IO ()` runs through the IO runtime; `getLine` asks for input in the code panel.

## What is supported

Most of Haskell 2010: layout, guards, `where`/`let`/`case`/`do`, lambdas, sections, list comprehensions and ranges, tuples, `data`/`newtype`/records/`type`/`class`/`instance` and `deriving`, operator definitions and fixity, type inference with type classes and defaulting, `Int`/`Integer`/`Double`, and parts of the Prelude, `Data.List`, `Data.Char`, `Data.Maybe`, `Control.Monad`, `System.IO`, `Text.Read` and `System.Random`.

External packages, GHC extensions (type families, GADTs, …) and multi-parameter classes are not supported. Programs run in a JavaScript graph evaluator, not GHC.

## Notes

- **Show Haskell File as Graph** sends a single file. For programs split into several local modules, use **.hs 파일 열기** inside the panel and pick all the module files.
- Projects are kept in the panel's own storage, separate from your workspace. Use the project menu's export to save one as a file.
