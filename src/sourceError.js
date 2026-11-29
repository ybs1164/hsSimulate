// Errors located in Haskell source code. Offsets are UTF-16, end-exclusive.
export class SourceError extends Error {
  constructor(stage, message, source, span = { start: 0, end: 0 }) {
    const location = sourceLocation(source, span.start)
    super(`${location.line}행 ${location.column}열 · ${message}`)
    Object.assign(this, { stage, span, ...location })
  }
}
export function sourceLocation(source, offset) {
  const before = source.slice(0, offset).split('\n')
  return { line: before.length, column: before.at(-1).length + 1 }
}
export function locateSourceError(error, file) {
  if (!(error instanceof SourceError) || !file || error.fileId) return error
  error.fileId = file.id
  error.span = { ...error.span, fileId: file.id }
  if (file.name) error.message = `${file.name} · ${error.message}`
  return error
}
