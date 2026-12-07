import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, normalize, resolve, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compileExternalSource, evaluateSource } from '../src/sourceGraph.js'

const { values: options } = parseArgs({ options: { parser: { type: 'string' }, hls: { type: 'string' } } })
if (!options.parser && !options.hls) {
  throw new Error('Usage: node e2e/haskell-json-hls.mjs --parser <executable> [--hls <executable>]')
}
const fixtures = new URL('../test/fixtures/haskell-json-hls/', import.meta.url)

function fixture(name, change = text => text) {
  const file = new URL(name, fixtures)
  return { uri: file.href, name, source: change(readFileSync(file, 'utf8')), documentVersion: 1 }
}

function parse(file) {
  const { uri, source } = file
  const process = spawnSync(options.parser, [], {
    input: JSON.stringify({ uri, source }), encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  if (process.error) throw process.error
  assert.equal(process.status, 0, process.stderr)
  const parsed = JSON.parse(process.stdout)
  assert.equal(parsed.uri, uri)
  assert.equal(parsed.version, 1)
  return { ...file, parsed }
}

function callsInAst(ast, name) {
  const pending = [ast]
  const found = []
  while (pending.length) {
    const item = pending.shift()
    if (item.k === 'app' && item.fn?.name === name) found.push(item)
    pending.push(...Object.values(item).filter(value => value && typeof value === 'object'))
  }
  return found.sort((a, b) => a.span.start - b.span.start)
}

function resultGraph(...files) {
  const document = compileExternalSource(files, 7)
  const entry = document.functions.find(fn => fn.name === 'result')
  return { document, graph: document.functionBodies[entry.id], entry }
}

function expectValue({ document, entry }, expected) {
  const evaluation = evaluateSource(document, entry.id)
  assert.ifError(evaluation.error)
  assert.equal(evaluation.value, expected)
  return evaluation
}

const demo = fixture('Demo.hs')
const imports = fixture('Imported.hs')
const declarationFiles = [demo, imports, fixture('Helper.hs')]
const lookupPositions = ['double 3', 'double 5'].map(call => ({
  file: demo, offset: demo.source.lastIndexOf(call), target: demo, name: 'double',
}))
lookupPositions.push({ file: imports, offset: imports.source.indexOf('H.double') + 2, target: declarationFiles[2], name: 'double' })

if (options.parser) {
  const parsedDemo = parse(demo)
  const calls = callsInAst(parsedDemo.parsed.ast, 'double')
  assert.deepEqual(calls.map(call => String(call.arg.lit.value)), ['3', '5'])
  assert.deepEqual(calls.map(call => demo.source.slice(call.span.start, call.span.end)), ['double 3', 'double 5'])
  assert.deepEqual(calls.map(call => call.fn.span.start), lookupPositions.slice(0, 2).map(call => call.offset))

  const compiled = resultGraph(parsedDemo)
  const double = compiled.document.functions.find(fn => fn.name === 'double')
  const doubleNodes = Object.values(compiled.graph).filter(node => node.sourceFunctionId === double.id)
  assert.equal(doubleNodes.length, 2)
  assert.deepEqual(doubleNodes.map(node => compiled.graph[node.mounted[0]].value), ['3', '5'])
  const nameSpans = doubleNodes.map(node => compiled.document.locations[node.id].calleeNameSpan)
  assert.deepEqual(nameSpans.map(span => span.start), lookupPositions.slice(0, 2).map(call => call.offset))
  for (const span of nameSpans) {
    assert.equal(span.uri, demo.uri)
    assert.equal(span.documentVersion, parsedDemo.documentVersion)
    assert.equal(demo.source.slice(span.start, span.end), 'double')
  }
  const trace = expectValue(compiled, 16)
  assert.equal(trace.debug.steps.filter(step => step.kind === 'enter' && step.functionId === double.id).length, 2)
  console.log('PASS native JSON spans, two distinct graph calls, 16 and real call trace')

  // Keep the original .hs text unchanged and alter only the actual native AST.
  // A converter that quietly re-parses the raw text would still return 16.
  const changedJson = structuredClone(parsedDemo)
  const [, second] = callsInAst(changedJson.parsed.ast, 'double')
  second.arg.lit.value = '6'
  second.arg.lit.text = '6'
  expectValue(resultGraph(changedJson), 18)
  console.log('PASS graph evaluator consumes JSON rather than re-parsing the source')

  const nested = resultGraph(parse(fixture('Nested.hs')))
  const nestedNode = name => Object.values(nested.graph).find(node => node.label === name)
  const inner = nestedNode('double'), outer = nestedNode('addOne')
  assert.equal(nested.graph[inner.mounted[0]].value, '3')
  assert.equal(outer.mounted[0], inner.id)
  assert.equal(nested.graph.output.source, outer.id)
  expectValue(nested, 7)
  console.log('PASS 3 → double → addOne on the native AST')

  const cross = resultGraph(parse(imports), parse(declarationFiles[2]))
  const importedDouble = cross.document.functions.find(fn => fn.moduleName === 'Helper' && fn.name === 'double')
  const qualifiedCall = Object.values(cross.graph).find(node => node.sourceFunctionId === importedDouble.id)
  const importedName = cross.document.locations[qualifiedCall.id].calleeNameSpan
  assert.equal(importedName.uri, imports.uri)
  assert.equal(importedName.documentVersion, imports.documentVersion)
  assert.equal(importedName.start, lookupPositions[2].offset)
  assert.equal(imports.source.slice(importedName.start, importedName.end), 'double')
  expectValue(cross, 10)
  console.log('PASS native JSON renders and evaluates a qualified local import')

  const unsaved = fixture('Demo.hs', source => source.replace('double 5', 'double 7'))
  expectValue(resultGraph(parse({ ...unsaved, documentVersion: 2 })), 20)
  const unicode = fixture('Demo.hs', source => source.replace(
    'result = double 3 + double 5', 'result =\tlength "🦊" + double 3 + double 5',
  ).replace(/\r?\n/g, '\r\n'))
  const unicodeResult = parse(unicode)
  assert.deepEqual(callsInAst(unicodeResult.parsed.ast, 'double').map(call => call.fn.span.start), [
    unicode.source.indexOf('double 3'), unicode.source.indexOf('double 5'),
  ])
  expectValue(resultGraph(unicodeResult), 17)
  const malformed = parse(fixture('Demo.hs', source => source.replace('double 5', '(double 5')))
  assert.equal(malformed.parsed.error?.stage, 'syntax')
  assert.ok(malformed.parsed.error.span.start > malformed.source.indexOf('result ='))
  assert.throws(() => resultGraph(malformed), error => error.stage === 'syntax' && error.fileId === demo.uri)
  console.log('PASS unsaved edit, UTF-16 positions with emoji/tab/CRLF, and located syntax failure')
}

function startHls(executable, cwd) {
  const child = spawn(executable, ['--lsp'], { cwd, windowsHide: true })
  const replies = new Map()
  let buffer = Buffer.alloc(0)
  let nextId = 0
  let stderr = ''
  let stopped
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16000) })
  child.on('error', stop)
  child.on('exit', (code, signal) => stop(new Error(`HLS exited (${code ?? signal})`)))
  child.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (true) {
      const boundary = buffer.indexOf('\r\n\r\n')
      if (boundary < 0) break
      const length = Number(/^content-length:\s*(\d+)/im.exec(buffer.subarray(0, boundary).toString())?.[1])
      if (!Number.isSafeInteger(length)) return stop(new Error('Malformed HLS protocol header'))
      const next = boundary + 4 + length
      if (next > buffer.length) break
      let message
      try { message = JSON.parse(buffer.subarray(boundary + 4, next).toString()) }
      catch (error) { return stop(error) }
      buffer = buffer.subarray(next)
      if (message.method) {
        if (message.id !== undefined) {
          const result = message.method === 'workspace/configuration' ? message.params.items.map(() => null) : null
          send({ id: message.id, result })
        }
      } else {
        const reply = replies.get(message.id)
        if (!reply) continue
        replies.delete(message.id)
        clearTimeout(reply.timer)
        if (message.error) reply.reject(new Error(JSON.stringify(message.error)))
        else reply.resolve(message.result)
      }
    }
  })

  function stop(error) {
    stopped = error
    for (const { timer, reject } of replies.values()) {
      clearTimeout(timer)
      reject(error)
    }
    replies.clear()
  }

  function send(message) {
    const payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }))
    child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`), payload]))
  }

  return {
    request(method, params) {
      if (stopped) return Promise.reject(stopped)
      const id = ++nextId
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          replies.delete(id)
          reject(new Error(`HLS timed out on ${method}`))
        }, 15000)
        replies.set(id, { resolve, reject, timer })
        send({ id, method, params })
      })
    },
    notify(method, params) { send({ method, params }) },
    get stderr() { return stderr },
    kill() { child.kill() },
  }
}

function position(source, offset) {
  const lines = source.slice(0, offset).split('\n')
  return { line: lines.length - 1, character: lines.at(-1).length }
}

function fileKey(uri) {
  const path = normalize(fileURLToPath(uri))
  return process.platform === 'win32' ? path.toLowerCase() : path
}

if (options.hls) {
  // GHC's interface cache keys depend on cradle compiler arguments. A unique
  // include path keeps these fixtures isolated from any simultaneous VS Code run.
  const temporaryRoot = resolve(tmpdir())
  const prefix = 'hs-simulate-hls-'
  const directory = mkdtempSync(join(temporaryRoot, prefix))
  const rootUri = pathToFileURL(directory + sep).href
  const resolvedFiles = new Map(declarationFiles.map(({ name, source }) => {
    writeFileSync(join(directory, name), source)
    return [name, { uri: new URL(name, rootUri).href, source }]
  }))
  writeFileSync(join(directory, 'hie.yaml'), `cradle:\n  direct:\n    arguments: ${JSON.stringify([`-i${directory}`])}\n`)
  const client = startHls(options.hls, directory)
  try {
    const capabilities = await client.request('initialize', {
      processId: process.pid, rootUri,
      workspaceFolders: [{ uri: rootUri, name: basename(directory) }],
      capabilities: { general: { positionEncodings: ['utf-16'] }, textDocument: {
        hover: { contentFormat: ['markdown', 'plaintext'] },
        definition: { linkSupport: true },
      } },
    })
    assert.ok(capabilities.capabilities.hoverProvider)
    assert.ok(capabilities.capabilities.definitionProvider)
    client.notify('initialized', {})
    for (const { uri, source: text } of resolvedFiles.values()) {
      client.notify('textDocument/didOpen', { textDocument: { uri, text, version: 1, languageId: 'haskell' } })
    }
    for (const { file, offset, target, name } of lookupPositions) {
      const params = { textDocument: { uri: resolvedFiles.get(file.name).uri }, position: position(file.source, offset) }
      let hover
      const until = Date.now() + 45000
      do {
        hover = await client.request('textDocument/hover', params)
        if (hover) break
        await wait(500)
      } while (Date.now() < until)
      assert.match(JSON.stringify(hover), /Int\s*->\s*Int/, `HLS hover at ${file.name} offset ${offset}`)
      const definitions = await client.request('textDocument/definition', params)
      const [definition] = Array.isArray(definitions) ? definitions : [definitions]
      assert.ok(definition, `HLS definition at ${file.name} offset ${offset}`)
      const uri = definition.targetUri ?? definition.uri
      const start = (definition.targetSelectionRange ?? definition.range).start
      assert.equal(fileKey(uri), fileKey(resolvedFiles.get(target.name).uri))
      assert.match(target.source.split(/\r?\n/)[start.line].slice(start.character), new RegExp(`^${name}\\b`))
      console.log(`PASS real HLS hover Int -> Int and definition ${file.name}:${params.position.line + 1}:${params.position.character + 1} → ${target.name}:${start.line + 1}:${start.character + 1}`)
    }
    await client.request('shutdown', null)
    client.notify('exit')
  } catch (error) {
    if (client.stderr) console.error(client.stderr)
    throw error
  } finally {
    client.kill()
    if (dirname(directory) === temporaryRoot && basename(directory).startsWith(prefix)) {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}
