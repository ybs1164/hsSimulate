# hs simulate

Visual analysis and debugging for Haskell: paste or open Haskell 2010 code and see it as a lazy-evaluation graph — its structure, how functions call each other, each step of the computation, and where errors come from.

## Build on Windows

Install Node.js, GHC and Cabal. For type lookup and definition navigation, install the [VS Code Haskell extension](https://marketplace.visualstudio.com/items?itemName=haskell.haskell) and make a [matching HLS build](https://haskell-language-server.readthedocs.io/en/latest/installation.html) available to it.

Run these PowerShell commands from the repository root.

```powershell
npm ci
Push-Location .\haskell-parser
cabal update
cabal build
$parser = (cabal list-bin exe:hs-simulate-parser).Trim()
Pop-Location
$parser -replace '\\', '/'
npm run build:vscode
$extension = (Resolve-Path .\vscode-extension).Path
$examples = (Resolve-Path .\test\fixtures\haskell-json-hls).Path
code --new-window "--extensionDevelopmentPath=$extension" $examples
```

In the Extension Development Host, open **Preferences: Open User Settings (JSON)**. Set `hsSimulate.parserPath` to the absolute parser path printed above, for example `"C:/.../hs-simulate-parser.exe"`. The extension can also find a parser executable on its PATH. To include a built Windows parser in a VSIX, place it at `vscode-extension/bin/hs-simulate-parser.exe` before running `npm run package:vscode` from the repository root.

If Cabal encounters Windows path-length errors in dependency installation, use short cache and build paths. From `haskell-parser`, run the following in PowerShell.

```powershell
$env:CABAL_DIR = Join-Path $env:LOCALAPPDATA 'hs-cabal'
$store = Join-Path $env:CABAL_DIR 'store'
$build = Join-Path $env:LOCALAPPDATA 'hs-build'
cabal update
cabal --store-dir=$store build --builddir=$build
$parser = (cabal --store-dir=$store list-bin exe:hs-simulate-parser --builddir=$build).Trim()
$parser -replace '\\', '/'
```

## Walkthrough

1. Open `Demo.hs` and run **hs simulate: Show Haskell File as Graph** from the command palette, or use the graph icon in the editor title bar.
2. In the graph, select either `double` call. The Inspector displays the HLS type `Int -> Int`. **정의로 이동** opens the `double` declaration in the editor.
3. Use **평가 Demo.result** to get `16`. The two calls have distinct source ranges. In `Nested.hs`, the graph follows `3 → double → addOne`. In `Imported.hs`, **정의로 이동** follows HLS to `Helper.hs`.
4. Change a call argument in the VS Code editor without saving. The graph refreshes after a short debounce. A syntax error clears the graph and shows its location. If HLS is unavailable, the Inspector reports that and graph conversion and evaluation remain usable.

The native file view mirrors the VS Code editor. Edit that document in VS Code or switch to the webview's paste/file workspace to edit a separate copy. The native parser uses `haskell-src-exts` and `aeson` and sends a versioned AST to the same type checker and graph evaluator used by the browser workspace. Syntax outside the JSON adapter's supported AST subset is reported at its source position. Local imports are resolved from the source directory, inferred module root and conventional workspace source folders. Packages and custom source roots still follow the graph compiler's module support.

The parser takes a UTF-8 JSON object with `uri` and `source` on stdin and emits AST or diagnostic JSON on stdout. Ranges are zero-based UTF-16 offsets with exclusive ends. From the repository root, run `node e2e/haskell-json-hls.mjs --parser $parser` to test the executable and graph together. Pass `--hls <HLS executable>` with the matching GHC on PATH to test real hover and definition responses as well.
