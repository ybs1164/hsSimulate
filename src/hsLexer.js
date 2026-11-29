// Haskell 2010 lexical syntax (Report ch. 2): identifiers (qualified too),
// operator symbols, numeric/char/string literals with every escape, line
// and nested block comments (pragmas are comments). Offsets are UTF-16,
// end-exclusive; `line`/`col` are 1-based (a tab advances to the next
// multiple of 8, as the layout rule counts). Layout itself is applied by the
// parser, which reads each token's line and column.
import { SourceError } from './sourceError.js'

export const RESERVED_IDS = new Set('case class data default deriving do else foreign if import in infix infixl infixr instance let module newtype of then type where _'.split(' '))
export const RESERVED_OPS = new Set(['..', ':', '::', '=', '\\', '|', '<-', '->', '@', '~', '=>'])
const SYMBOL = /[!#$%&*+./<=>?@\\^|\-~:\p{S}]/u
const isSymbol = (c) => !!c && SYMBOL.test(c) && !'`"\'_(),;[]{}'.includes(c)
const ID_START_LOWER = /[\p{Ll}_]/u
const ID_START_UPPER = /[\p{Lu}\p{Lt}]/u
const ID_CHAR = /[\p{L}\p{N}_']/u
const ASCII_NAMES = { NUL: 0, SOH: 1, STX: 2, ETX: 3, EOT: 4, ENQ: 5, ACK: 6, BEL: 7, BS: 8, HT: 9, LF: 10, VT: 11, FF: 12, CR: 13, SO: 14, SI: 15, DLE: 16, DC1: 17, DC2: 18, DC3: 19, DC4: 20, NAK: 21, SYN: 22, ETB: 23, CAN: 24, EM: 25, SUB: 26, ESC: 27, FS: 28, GS: 29, RS: 30, US: 31, SP: 32, DEL: 127 }
const SIMPLE_ESCAPES = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34, "'": 39 }
export const MAX_SOURCE_LENGTH = 200000

export function lexHaskell(source) {
  const fail = (message, start, end = start + 1) => { throw new SourceError('syntax', message, source, { start, end }) }
  if (source.length > MAX_SOURCE_LENGTH) fail(`코드는 ${MAX_SOURCE_LENGTH.toLocaleString()}자까지 지원합니다.`, 0, 0)
  const tokens = []
  let i = 0, line = 1, col = 1
  const advance = (n = 1) => {
    for (let k = 0; k < n; k++) {
      const c = source[i++]
      if (c === '\n') { line++; col = 1 } else if (c === '\t') col += 8 - ((col - 1) % 8)
      else if (c !== '\r') col++
    }
  }
  const push = (kind, start, startLine, startCol, extra = {}) => tokens.push({ kind, text: source.slice(start, i), start, end: i, line: startLine, col: startCol, ...extra })

  /** One escape after a backslash at `i` (pointing past the backslash); returns the code point, or null for `\&`. */
  function escape(litStart) {
    const c = source[i]
    if (c in SIMPLE_ESCAPES) { advance(); return SIMPLE_ESCAPES[c] }
    if (c === '&') { advance(); return null }
    if (c === '^') {
      const d = source[i + 1]
      if (!/[@A-Z[\\\]^_]/.test(d || '')) fail('\\^ 뒤에는 @ A-Z [ \\ ] ^ _ 중 하나가 필요합니다.', litStart, i + 2)
      advance(2); return d.charCodeAt(0) - 64
    }
    const digits = (re, radix, skip) => {
      advance(skip)
      const s = i
      while (re.test(source[i] || '')) advance()
      if (s === i) fail('숫자 이스케이프에 숫자가 필요합니다.', litStart, i + 1)
      const n = parseInt(source.slice(s, i), radix)
      if (n > 0x10ffff) fail('문자 코드가 너무 큽니다 (최대 0x10FFFF).', litStart, i)
      return n
    }
    if (/[0-9]/.test(c)) return digits(/[0-9]/, 10, 0)
    if (c === 'x') return digits(/[0-9a-fA-F]/, 16, 1)
    if (c === 'o') return digits(/[0-7]/, 8, 1)
    for (const name of Object.keys(ASCII_NAMES).sort((a, b) => b.length - a.length)) {
      if (source.startsWith(name, i)) { advance(name.length); return ASCII_NAMES[name] }
    }
    fail(`알 수 없는 이스케이프 \\${c ?? ''}입니다.`, litStart, i + 1)
  }

  while (i < source.length) {
    const start = i, startLine = line, startCol = col, c = source[i]
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v') { advance(); continue }
    if (c === '-' && source[i + 1] === '-') {
      let j = i
      while (source[j] === '-') j++
      if (!isSymbol(source[j])) {
        while (i < source.length && source[i] !== '\n') advance()
        continue
      }
    }
    if (c === '{' && source[i + 1] === '-') {
      let depth = 0
      do {
        if (i >= source.length) fail('{- 블록 주석을 닫는 -} 가 필요합니다.', start, start + 2)
        if (source[i] === '{' && source[i + 1] === '-') { depth++; advance(2) }
        else if (source[i] === '-' && source[i + 1] === '}') { depth--; advance(2) }
        else advance()
      } while (depth > 0)
      continue
    }
    if (ID_START_UPPER.test(c)) {
      // A qualified name: Conid(.Conid)*.(varid | conid | symbol)
      const parts = []
      let qualEnd = i
      for (;;) {
        const s = i
        while (i < source.length && ID_CHAR.test(source[i])) advance()
        parts.push(source.slice(s, i))
        const next = source[i + 1]
        if (source[i] === '.' && next && (ID_START_UPPER.test(next))) { qualEnd = i; advance(); continue }
        if (source[i] === '.' && next && ID_START_LOWER.test(next)) {
          const save = [i, line, col]
          advance()
          const vs = i
          while (i < source.length && ID_CHAR.test(source[i])) advance()
          const name = source.slice(vs, i)
          if (RESERVED_IDS.has(name)) { [i, line, col] = save; break }
          push('qvarid', start, startLine, startCol, { qual: parts.join('.'), name })
          parts.length = 0
          break
        }
        if (source[i] === '.' && isSymbol(next)) {
          advance()
          const ss = i
          while (isSymbol(source[i])) advance()
          const sym = source.slice(ss, i)
          push(sym.startsWith(':') ? 'qconsym' : 'qvarsym', start, startLine, startCol, { qual: parts.join('.'), name: sym })
          parts.length = 0
          break
        }
        break
      }
      void qualEnd
      if (parts.length) {
        const name = parts.pop()
        push(parts.length ? 'qconid' : 'conid', start, startLine, startCol, { qual: parts.join('.'), name })
      }
      continue
    }
    if (ID_START_LOWER.test(c)) {
      while (i < source.length && ID_CHAR.test(source[i])) advance()
      const text = source.slice(start, i)
      push(RESERVED_IDS.has(text) ? text : 'varid', start, startLine, startCol, { name: text })
      continue
    }
    if (/[0-9]/.test(c)) {
      let kind = 'integer', value
      const radix = c === '0' && /[xXoObB]/.test(source[i + 1] || '') && /[0-9a-fA-F]/.test(source[i + 2] || '') ? { x: 16, o: 8, b: 2 }[source[i + 1].toLowerCase()] : 0
      if (radix) {
        advance(2)
        const s = i
        const re = radix === 16 ? /[0-9a-fA-F_]/ : radix === 8 ? /[0-7_]/ : /[01_]/
        while (re.test(source[i] || '')) advance()
        const digits = source.slice(s, i).replaceAll('_', '')
        value = BigInt((radix === 16 ? '0x' : radix === 8 ? '0o' : '0b') + digits)
      } else {
        while (/[0-9_]/.test(source[i] || '')) advance()
        if (source[i] === '.' && /[0-9]/.test(source[i + 1] || '')) {
          kind = 'float'; advance()
          while (/[0-9_]/.test(source[i] || '')) advance()
        }
        if (/[eE]/.test(source[i] || '') && (/[0-9]/.test(source[i + 1] || '') || (/[+-]/.test(source[i + 1] || '') && /[0-9]/.test(source[i + 2] || '')))) {
          kind = 'float'; advance(2)
          while (/[0-9]/.test(source[i] || '')) advance()
        }
        const text = source.slice(start, i).replaceAll('_', '')
        value = kind === 'float' ? text : BigInt(text)
      }
      push(kind, start, startLine, startCol, { value })
      continue
    }
    if (c === "'") {
      advance()
      let code
      if (source[i] === '\\') { advance(); code = escape(start); if (code === null) fail("문자 리터럴에는 \\& 를 쓸 수 없습니다.", start, i) }
      else if (source[i] === "'" || source[i] === '\n' || i >= source.length) fail("문자 리터럴은 'a' 형태로 작성하세요.", start, i + 1)
      else { code = source.codePointAt(i); advance(code > 0xffff ? 2 : 1) }
      if (source[i] !== "'") fail("문자 리터럴을 닫는 ' 가 필요합니다.", start, i + 1)
      advance()
      push('char', start, startLine, startCol, { value: String.fromCodePoint(code) })
      continue
    }
    if (c === '"') {
      advance()
      let value = ''
      for (;;) {
        if (i >= source.length || source[i] === '\n') fail('문자열 리터럴은 한 줄 안에서 닫는 " 가 필요합니다 (여러 줄은 \\ 간격 사용).', start, i)
        const d = source[i]
        if (d === '"') { advance(); break }
        if (d === '\\') {
          advance()
          if (/[ \t\r\n]/.test(source[i] || '')) { // a gap: \ whitespace \
            while (/[ \t\r\n]/.test(source[i] || '')) advance()
            if (source[i] !== '\\') fail('문자열 간격(gap)은 \\ 로 닫아야 합니다.', start, i + 1)
            advance(); continue
          }
          const code = escape(start)
          if (code !== null) value += String.fromCodePoint(code)
          continue
        }
        const code = source.codePointAt(i)
        value += String.fromCodePoint(code); advance(code > 0xffff ? 2 : 1)
      }
      push('string', start, startLine, startCol, { value })
      continue
    }
    if ('(),;[]`{}'.includes(c)) { advance(); push(c, start, startLine, startCol); continue }
    if (isSymbol(c)) {
      while (isSymbol(source[i])) advance()
      const text = source.slice(start, i)
      push(RESERVED_OPS.has(text) ? text : text.startsWith(':') ? 'consym' : 'varsym', start, startLine, startCol, { name: text })
      continue
    }
    fail(`해석할 수 없는 문자 ${JSON.stringify(c)}입니다.`, start)
  }
  tokens.push({ kind: 'eof', text: '', start: source.length, end: source.length, line: line + 1, col: 0 })
  if (tokens.length > 60000) fail('코드가 너무 큽니다 (토큰 최대 60,000개).', 0, 0)
  return tokens
}
