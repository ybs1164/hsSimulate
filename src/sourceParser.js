// Haskell source code: errors with locations, and parsing (hsParser.js).
export { SourceError, sourceLocation, locateSourceError } from './sourceError.js'
import { parseHaskell } from './hsParser.js'

/** Parse a Haskell module: `{ module, imports, decls }` (module may be null). */
export function parseSource(source) {
  return parseHaskell(source)
}
