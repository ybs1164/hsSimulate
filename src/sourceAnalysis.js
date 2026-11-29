// Haskell source analysis now lives in hsParser.js (syntax), hsCheck.js
// (scope, desugaring, types) and hsLower.js (graphs). Kept for imports of
// the type printer.
export { showHsType as showSourceType } from './hsCheck.js'
