const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const path = require('node:path')
const { test } = require('node:test')
const { createSourceBridge } = require('../sourceBridge')

function makeUri(resourcePath) {
  return { path: resourcePath, toString: () => 'file://' + resourcePath, with: ({ path }) => makeUri(path) }
}

function makeDocument(resourcePath, initial) {
  let source = initial
  return {
    uri: makeUri(resourcePath),
    version: 1,
    getText: () => source,
    edit(text) { source = text; this.version++ },
    positionAt(offset) {
      const lines = source.slice(0, offset).split('\n')
      return { line: lines.length - 1, character: lines.at(-1).length }
    },
  }
}

function harness(t, documents, { provider = async () => [], parse = defaultParse } = {}) {
  const events = new EventEmitter()
  const messages = [], commands = [], shown = [], parsedSources = []
  const vscode = {
    Uri: {
      parse: uri => makeUri(uri.slice('file://'.length)),
      joinPath: (dir, ...parts) => makeUri(path.posix.join(dir.path, ...parts)),
    },
    workspace: {
      getWorkspaceFolder: () => ({ uri: makeUri('/workspace') }),
      async openTextDocument(uri) {
        const doc = documents.find(candidate => candidate.uri.toString() === uri.toString())
        if (!doc) throw new Error('Not found')
        return doc
      },
    },
    extensions: { getExtension: () => undefined },
    commands: {
      async executeCommand(command, uri, position) {
        commands.push({ command, uri: uri.toString(), position })
        return provider(command, uri, position)
      },
    },
    window: { async showTextDocument(doc, options) { shown.push({ doc, options }) } },
    ViewColumn: { One: 1 },
  }
  const bridge = createSourceBridge(vscode, {
    debounceMs: 0,
    send(message) { messages.push(message); events.emit('message', message) },
    async parse(input, signal) { parsedSources.push(input); return parse(input, signal) },
  })
  t.after(bridge.reset)
  function waitFor(type, afterRevision = 0) {
    const matches = message => message.type === type && message.revision > afterRevision
    const existing = messages.find(matches)
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        events.off('message', listener)
        reject(new Error(`No ${type} after revision ${afterRevision}`))
      }, 2000)
      function listener(message) {
        if (!matches(message)) return
        clearTimeout(timer)
        events.off('message', listener)
        resolve(message)
      }
      events.on('message', listener)
    })
  }
  return { bridge, messages, commands, shown, parsedSources, waitFor }
}

function defaultParse({ uri }) {
  const root = uri.endsWith('/Demo.hs')
  return {
    version: 1, uri, ast: {
      module: { name: root ? 'Demo' : 'Foo.Lib' }, imports: [], decls: [],
    },
  }
}

function request(snapshot, type, start, requestId = 1) {
  const { uri, documentVersion, revision } = snapshot
  return { type, uri, documentVersion, revision, requestId, start, end: start + 'double'.length }
}

test('dirty source and UTF-16 locations reach both separate HLS hover calls', async t => {
  const doc = makeDocument('/workspace/Demo.hs', 'result = double 1\n')
  const text = '-- Windows source\r\nresult = ("😀" `seq` double 3) + double 5\r\n'
  doc.edit(text)
  const h = harness(t, [doc], { provider: async () => [{ contents: [{ value: '\x60\x60\x60haskell\ndouble :: Int -> Int\n\x60\x60\x60\nDocumentation' }] }] })
  h.bridge.show(doc)
  const snapshot = await h.waitFor('sourceParsed')
  assert.equal(snapshot.documentVersion, 2)
  assert.deepEqual(h.parsedSources, [{ uri: doc.uri.toString(), source: text }])
  assert.equal(snapshot.files[0].source, text)
  const starts = [text.indexOf('double'), text.lastIndexOf('double')]
  await h.bridge.hls(request(snapshot, 'hlsHover', starts[0]))
  await h.bridge.hls(request(snapshot, 'hlsHover', starts[1], 2))
  assert.deepEqual(h.commands, starts.map(start => ({
    command: 'vscode.executeHoverProvider',
    uri: doc.uri.toString(),
    position: { line: 1, character: start - text.indexOf('\n') - 1 },
  })))
  const replies = h.messages.filter(message => message.type === 'hlsResult')
  assert.deepEqual(replies.map(({ requestId, status, text }) => [requestId, status, text]), [
    [1, 'ok', 'double :: Int -> Int'], [2, 'ok', 'double :: Int -> Int'],
  ])
})

test('local imported files use their editor snapshots and a cross-file definition keeps the provider URI and exact selection', async t => {
  const root = makeDocument('/workspace/Demo.hs', 'import Foo.Lib\nresult = double 3\n')
  const dep = makeDocument('/workspace/Foo/Lib.hs', 'module Foo.Lib where\ndouble = undefined\n')
  dep.edit('module Foo.Lib where\ndouble n = n + n\n')
  const targetSelectionRange = { start: { line: 1, character: 0 }, end: { line: 1, character: 6 } }
  const h = harness(t, [root, dep], {
    parse(input) {
      const parsed = defaultParse(input)
      if (input.uri === root.uri.toString()) parsed.ast.imports.push({ name: 'Foo.Lib' })
      return parsed
    },
    provider: async () => [{
      targetUri: dep.uri, targetSelectionRange,
      targetRange: { start: { line: 1, character: 0 }, end: { line: 1, character: 20 } },
    }],
  })
  h.bridge.show(root)
  const snapshot = await h.waitFor('sourceParsed')
  assert.deepEqual(snapshot.files.map(({ uri, source, documentVersion }) => [uri, source, documentVersion]), [
    [root.uri.toString(), root.getText(), 1], [dep.uri.toString(), dep.getText(), 2],
  ])
  await h.bridge.hls(request(snapshot, 'hlsDefinition', root.getText().indexOf('double')))
  assert.deepEqual(h.shown, [{ doc: dep, options: { viewColumn: 1, selection: targetSelectionRange } }])
  assert.equal(h.messages.at(-1).status, 'ok')
  dep.edit(dep.getText().replace('n + n', 'n * 2'))
  h.bridge.change(dep)
  assert.equal(h.messages.at(-1).type, 'sourcePending')
  await h.bridge.hls(request(snapshot, 'hlsDefinition', root.getText().indexOf('double')))
  assert.equal(h.messages.at(-1).status, 'stale')
  assert.equal(h.shown.length, 1)
  const refreshed = await h.waitFor('sourceParsed', snapshot.revision)
  assert.equal(refreshed.files[1].source, dep.getText())
})

test('a definition result cannot open an old location after an edit while HLS is answering', async t => {
  const doc = makeDocument('/workspace/Demo.hs', 'result = double 3\n')
  let stamp, release
  const arrived = new Promise(resolve => { stamp = resolve })
  const response = new Promise(resolve => { release = resolve })
  const h = harness(t, [doc], { provider: () => { stamp(); return response } })
  h.bridge.show(doc)
  const snapshot = await h.waitFor('sourceParsed')
  const location = request(snapshot, 'hlsDefinition', doc.getText().indexOf('double'))
  const navigation = h.bridge.hls(location)
  await arrived
  doc.edit('result = let x = 1 in double 3\n')
  h.bridge.change(doc)
  release([{ uri: doc.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } } }])
  await navigation
  assert.equal(h.shown.length, 0)
  assert.equal(h.messages.findLast(message => message.type === 'hlsResult').status, 'stale')
})

test('hover and definition can run together for one selection, and a different selection cancels an old jump', async t => {
  const doc = makeDocument('/workspace/Demo.hs', 'result = double 3 + double 5\n')
  const target = [{ uri: doc.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } } }]
  const tooltip = [{ contents: ['double :: Int -> Int'] }]
  let holdHover, holdDefinition, definitionStarted
  const h = harness(t, [doc], {
    provider(command) {
      if (command === 'vscode.executeHoverProvider') return holdHover || tooltip
      if (holdDefinition) definitionStarted()
      return holdDefinition || target
    },
  })
  h.bridge.show(doc)
  const snapshot = await h.waitFor('sourceParsed')
  const first = doc.getText().indexOf('double')
  const second = doc.getText().lastIndexOf('double')
  let unholdHover, unholdDefinition
  holdHover = new Promise(resolve => { unholdHover = resolve })
  const hover = h.bridge.hls(request(snapshot, 'hlsHover', first, 1))
  await h.bridge.hls(request(snapshot, 'hlsDefinition', first, 2))
  unholdHover(tooltip)
  await hover
  assert.equal(h.shown.length, 1)
  assert.equal(h.messages.at(-1).status, 'ok')
  assert.equal(h.messages.at(-1).action, 'hover')

  holdHover = null
  holdDefinition = new Promise(resolve => { unholdDefinition = resolve })
  const started = new Promise(resolve => { definitionStarted = resolve })
  const jump = h.bridge.hls(request(snapshot, 'hlsDefinition', first, 3))
  await started
  await h.bridge.hls(request(snapshot, 'hlsHover', second, 4))
  unholdDefinition(target)
  await jump
  assert.equal(h.shown.length, 1)
  assert.equal(h.messages.find(message => message.requestId === 3).status, 'stale')
})

test('no HLS response keeps the parsed document available and parser errors invalidate it', async t => {
  const doc = makeDocument('/workspace/Demo.hs', 'result = double 3\n')
  const h = harness(t, [doc], {
    parse(input) {
      return input.source.includes('(') ? {
        version: 1, uri: input.uri, error: { stage: 'syntax', message: 'Parse error', span: { start: 9, end: 10 } },
      } : defaultParse(input)
    },
  })
  h.bridge.show(doc)
  const snapshot = await h.waitFor('sourceParsed')
  const location = request(snapshot, 'hlsHover', doc.getText().indexOf('double'))
  await h.bridge.hls(location)
  assert.equal(h.messages.at(-1).status, 'unavailable')
  doc.edit('result = (')
  h.bridge.change(doc)
  const failure = await h.waitFor('sourceError', snapshot.revision)
  assert.deepEqual(failure.error.span, { start: 9, end: 10 })
  assert.equal(failure.error.uri, doc.uri.toString())
  await h.bridge.hls(location)
  assert.equal(h.messages.at(-1).status, 'stale')
  assert.equal(h.bridge.detach(snapshot.session - 1), false)
  assert.equal(h.bridge.detach(failure.session), true)
  const sent = h.messages.length
  doc.edit('result = double 5')
  h.bridge.change(doc)
  assert.equal(h.messages.length, sent)
})

test('a detach cancels edits already queued in the same open session and cannot detach a newer open', async t => {
  const doc = makeDocument('/workspace/Demo.hs', 'result = double 3\n')
  const h = harness(t, [doc])
  h.bridge.show(doc)
  const first = await h.waitFor('sourceParsed')
  doc.edit('result = double 5\n')
  h.bridge.change(doc)
  const queued = h.messages.at(-1)
  assert.equal(queued.type, 'sourcePending')
  assert.equal(queued.session, first.session)
  assert.ok(queued.revision > first.revision)
  assert.equal(h.bridge.detach(first.session), true)
  h.bridge.show(doc)
  const reopened = h.messages.at(-1)
  assert.ok(reopened.session > first.session)
  assert.equal(h.bridge.detach(first.session), false)
  const updated = await h.waitFor('sourceParsed', queued.revision)
  assert.equal(updated.session, reopened.session)
  assert.equal(updated.text, 'result = double 5\n')
  assert.equal(h.messages.some(message => message.revision === queued.revision && message.type !== 'sourcePending'), false)
})
