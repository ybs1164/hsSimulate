const { execFile } = require('node:child_process')
const { existsSync, statSync } = require('node:fs')
const path = require('node:path')

const executable = process.platform === 'win32' ? 'hs-simulate-parser.exe' : 'hs-simulate-parser'

function parserOnPath() {
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    const dir = entry.trim().replace(/^"(.+)"$/, '$1')
    if (!path.isAbsolute(dir)) continue
    const candidate = path.join(dir, executable)
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch { /* Continue searching trusted absolute PATH entries. */ }
  }
  return null
}

const missingParser = () => new Error('Haskell 파서 실행 파일이 없습니다. 파서를 빌드하고 hsSimulate.parserPath에 실행 파일의 절대 경로를 설정하세요.')

function createNativeParser(vscode, context) {
  return (input, signal) => {
    const configured = vscode.workspace.getConfiguration('hsSimulate').get('parserPath', '').trim()
    if (configured && !path.isAbsolute(configured)) {
      throw new Error('hsSimulate.parserPath에는 파서 실행 파일의 절대 경로를 입력하세요.')
    }
    const bundled = context.asAbsolutePath(path.join('bin', executable))
    // Resolve PATH explicitly so the current directory is never executable search input.
    const command = configured || (existsSync(bundled) ? bundled : parserOnPath())
    if (!command) throw missingParser()
    return runParser(command, input, signal)
  }
}

function runParser(command, input, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, { encoding: 'utf8', timeout: 8000, maxBuffer: 16 * 1024 * 1024, signal, windowsHide: true }, (error, stdout) => {
      if (error) {
        if (error.name === 'AbortError') reject(error)
        else if (error.code === 'ENOENT') reject(missingParser())
        else if (error.killed) reject(new Error('Haskell 파서가 시간 제한(8초) 안에 응답하지 않았습니다.'))
        else reject(new Error(`Haskell 파서를 실행하지 못했습니다 (${error.code ?? 'unknown'}).`))
        return
      }
      try { resolve(JSON.parse(stdout)) }
      catch { reject(new Error('Haskell 파서가 올바른 JSON을 반환하지 않았습니다.')) }
    })
    // A process which fails to start or exits before reading input can close
    // the pipe first. The execFile callback reports the process error.
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(input), 'utf8')
  })
}

module.exports = { createNativeParser }
