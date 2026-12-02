// Isolated browser integration of the source document. No user profile/storage.
import { spawn } from 'node:child_process'
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const port = 5188, debug = 9488
const chromePath = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => p && existsSync(p))
if (!chromePath) throw new Error('Chrome/Chromium required (set CHROME)')
const profile = mkdtempSync(join(tmpdir(), 'hs-debug-e2e-'))
const artifacts = process.env.HS_DEBUG_ARTIFACTS || profile
mkdirSync(artifacts, { recursive: true })
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { stdio: 'ignore' })
const chrome = spawn(chromePath, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', `--user-data-dir=${profile}`, `--remote-debugging-port=${debug}`, 'about:blank'], { stdio: 'ignore' })
const sleep = ms => new Promise(r => setTimeout(r, ms)), expect = (value, why) => { if (!value) throw new Error(why) }
let ws, serial = 0, failures = 0, checks = 0
const pending = new Map(), errors = []
const send = (method, params = {}) => new Promise(r => { const id = ++serial; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })) })
async function js(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text)
  return r.result?.result?.value
}
const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`)
const source = async text => { await js(`(() => { const el = document.querySelector('#code-input'); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })) })()`); await click('#code-convert'); await sleep(100) }
async function waitResult(expected) {
  for(let i=0;i<120;i++){
    const result=await js(`document.querySelector('.code-result')?.dataset.result`)
    if(result===expected)return
    if(result==='error')throw new Error(await js(`document.querySelector('.code-result').textContent`))
    await sleep(50)
  }
  throw new Error('result was not ready: '+expected)
}
async function waitPlayback() {
  for(let i=0;i<160;i++){
    if(await js(`document.querySelector('.code-surface').dataset.calculating!=='true'`))return
    await sleep(50)
  }
  throw new Error('evaluation did not finish')
}
const shot = async name => writeFileSync(join(artifacts, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'))
async function check(name, run) { checks++; try { await run(); console.log(`✓ ${name}`) } catch (e) { failures++; console.log(`✗ ${name}: ${e.message}`); await shot(`source-failure-${failures}.png`) } }
try {
  for (let i = 0; i < 80; i++) {
    try { const tabs = await (await fetch(`http://127.0.0.1:${debug}/json`)).json(); if (tabs.some(t => t.type === 'page')) { ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl); break } } catch {}
    await sleep(100)
  }
  if (!ws) throw new Error('test Chrome failed to start')
  await new Promise(r => ws.addEventListener('open', r))
  ws.addEventListener('message', event => {
    const m = JSON.parse(event.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.description || a.value).join(' '))
  })
  await send('Runtime.enable'); await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false })
  for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${port}`); break } catch { await sleep(100) } }
  await send('Page.navigate', { url: `http://127.0.0.1:${port}` })
  for (let i = 0; i < 150 && !(await js(`!!document.querySelector('#code-tab')`).catch(() => false)); i++) await sleep(100)
  await sleep(450)


  await click('#code-tab')
  await js(`window.runs=0;window.Worker=class extends Worker {constructor(...args){super(...args);window.runs++}}`)
  const resultText=expr=>'result :: Int\nresult = '+expr
  const run=async(text,expected)=>{await source(text);await click('#run');await waitResult(expected);await waitPlayback()}
  const field=selector=>js(`document.querySelector(${JSON.stringify(selector)})?.textContent`)
  // Calls are browsed in the Inspector (호출 관계): the graph has no call list or playback controls.
  const callOptions=()=>js(`[...document.querySelectorAll('#code-trace-call option')].slice(1).map(o=>({id:o.value,label:o.textContent}))`)
  const call=async(id)=>js(`(()=>{const s=document.querySelector('#code-trace-call');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change'))})()`)
  const callsOf=async name=>(await callOptions()).filter(o=>o.label.includes(' '+name+' ')||o.label.endsWith(' '+name))
  const args=()=>js(`[...document.querySelectorAll('[data-trace-arg]')].map(e=>[e.dataset.traceArg,e.textContent])`)
  const returned=()=>field('.code-trace-return')
  const eq=(a,b,reason)=>expect(JSON.stringify(a)===JSON.stringify(b),reason+': '+JSON.stringify(a))
  const add='add :: Int -> Int -> Int\nadd x y = x + y\n'+resultText('add 3 5')
  await check('add call shows its arguments, return, site and definition; browsing never launches another Worker',async()=>{
    await run(add,'8')
    const workerCount=await js('window.runs')
    const [addCall]=await callsOf('add')
    await call(addCall.id);eq(await args(),[['x','3'],['y','5']],'argument mapping');eq(await returned(),'8','return')
    eq(await field('.code-crumb-call'),`호출 #${addCall.id}`,'opened call not named in the breadcrumb')
    expect(await js(`[...document.querySelectorAll('.code-node-value')].some(v=>v.textContent==='= 8')`),'returned value not on the graph')
    await shot('add-call.png')
    await click('#code-trace-site');eq(await field('#code-source-preview mark'),'add 3 5','call site')
    await click('#code-trace-definition');eq(await field('#code-source-preview mark'),'add x y = x + y','definition')
    eq(await js('window.runs'),workerCount,'browsing reevaluated')
    await waitResult('8')
  })
  await check('factorial and mutual recursion have separate calls, arguments, returns and parents',async()=>{
    await run('fac :: Int -> Int\nfac n = if n <= 1 then 1 else n * fac (n - 1)\n'+resultText('fac 4'),'24')
    const frames=await callsOf('fac')
    eq(frames.length,4,'factorial frames')
    for(const [i,entry] of frames.entries()){
      await call(entry.id)
      eq(await args(),[['n',String(4-i)]],'recursive argument')
      eq(await returned(),['24','6','2','1'][i],'recursive return')
      if(i)expect(entry.label.includes('부모 #'+frames[i-1].id),'recursive parent')
    }
    await shot('factorial-calls.png')
    await run('evenN :: Int -> Bool\nevenN n = if n == 0 then True else oddN (n - 1)\noddN :: Int -> Bool\noddN n = if n == 0 then False else evenN (n - 1)\nresult :: Bool\nresult = evenN 2','True')
    const [even]=await callsOf('evenN'),[odd]=await callsOf('oddN')
    expect(odd?.label.includes('부모 #'+even.id),'mutual recursion parent')
  })
  await check('map calls keep captured values, distinct arguments and their map sites',async()=>{
    await run('shift :: Int -> Int -> Int\nshift d x = d + x\nresult :: [Int]\nresult = map (shift 2) [1,3] ++ map (shift 10) [1,3]','[3,5,11,13]')
    const frames=await callsOf('shift')
    eq(frames.length,4,'map frames')
    for(const [i,entry] of frames.entries()){
      await call(entry.id)
      eq(await args(),[['d',i<2?'2':'10'],['x',i%2?'3':'1']],'map capture')
      eq(await returned(),['3','5','11','13'][i],'map return')
      await click('#code-trace-site')
      eq(await field('#code-source-preview mark'),i<2?'map (shift 2) [1,3]':'map (shift 10) [1,3]','map site')
    }
    await shot('map-captures.png')
  })
  await check('unexecuted if, unused recursive argument and unused list element stay unevaluated',async()=>{
    const loop='loop :: Int -> Int\nloop x = loop x\n'
    await run(loop+resultText('if True then 8 else loop 0'),'8')
    expect((await callOptions()).every(c=>!c.label.includes(' loop ')),'dead conditional branch executed')
    await run(loop+'first :: [Int] -> Int -> Int\nfirst [] _ = loop 0\nfirst (x:xs) y = x\n'+resultText('first [8,loop 0] (loop 0)'),'8')
    const frames=await callOptions()
    expect(frames.every(c=>!c.label.includes(' loop ')&&!c.label.includes('방정식 1')),'dead recursion/branch recorded')
    await call(frames.find(c=>c.label.includes(' first ')&&!c.label.includes('방정식')).id)
    eq(await args(),[['arg1','[8, 미평가]'],['arg2','미평가']],'unexpected demand')
    expect((await field('.code-trace-inspector')).includes('2 · (x:xs) y'),'selected pattern missing')
    await shot('pattern-unevaluated.png')
  })
  await check('runtime error source and node, then edit, recovery and calculation stop',async()=>{
    await source('bad :: Int -> Int\nbad x = div 1 x\n'+resultText('bad 0'))
    await click('#run');await waitResult('error')
    eq(await field('#code-source-preview mark'),'div 1 x','error origin')
    expect((await field('.code-graph-heading')).startsWith('bad ::'),'error graph does not show its origin')
    const [badCall]=await callsOf('bad');await call(badCall.id)
    expect(await js(`[...document.querySelectorAll('.code-node[data-state="error"] + .code-node-strip .code-node-value')].some(v=>v.textContent==='오류')`),'error node has no 오류 chip')
    await shot('runtime-error-step.png')
    await run(add,'8')
    await js(`(()=>{const e=document.querySelector('#code-input');e.value+='\\n-- edit';e.dispatchEvent(new Event('input'))})()`)
    expect(await js(`!document.querySelector('.code-node[data-state="done"]')&&!document.querySelector('.code-result')`),'edit retained the run')
    await source(resultText('6 * 7'))
    await js(`document.querySelector('#run').click();document.querySelector('#code-stop').click()`)
    await sleep(250);expect(await js(`!document.querySelector('.code-node[data-state="done"]')&&document.querySelector('.code-result').textContent.includes('중단')`),'cancel leaked old messages')
    await run(resultText('6 * 7'),'42')
  })
  await check('record limit is reported; long graphs scroll and zoom; narrow viewport keeps the run and zoom controls',async()=>{
    const fib=readFileSync(new URL('../test/fixtures/source-complex/cases/05_fibonacci_window.hs',import.meta.url),'utf8')
    await run(fib,'104')
    expect((await field('.code-runtime-status')).includes('생략'),'record clipping indicator missing')
    await shot('record-limit.png')
    const items=Array.from({length:80},(_,i)=>i+1).join(',')
    await run('result :: [Int]\nresult = ['+items+']','['+items+']')
    expect(await js(`(()=>{const s=document.querySelector('.code-surface');return s.scrollHeight>s.clientHeight})()`),'long graph does not scroll')
    await click('#code-fit')
    expect(await js(`(()=>{const s=document.querySelector('.code-surface');return parseFloat(document.querySelector('.code-graph-sheet').style.zoom)<1&&s.scrollTop===0})()`),'fit did not zoom out')
    await click('#code-zoom-in')
    eq(await js(`document.querySelector('#code-zoom-level').textContent`),`${Math.round(parseFloat(await js(`document.querySelector('.code-graph-sheet').style.zoom`))*100)}%`,'zoom level label')
    await send('Emulation.setDeviceMetricsOverride',{width:420,height:820,deviceScaleFactor:1,mobile:false})
    await sleep(150)
    expect(await js(`(()=>{const r=document.querySelector('#run').getBoundingClientRect(),z=document.querySelector('.code-zoom').getBoundingClientRect();return r.width>0&&r.right<=innerWidth&&z.width>0&&z.right<=innerWidth})()`),'mobile controls clipped')
    await shot('narrow-graph.png')
  })
  const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const fixture = name => readFileSync(new URL(`../test/fixtures/source-scope/${name}.hs`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const body = '.code-scope:not([data-call-id=""])'
  async function waitFor(expression, problem) {
    for (let i = 0; i < 40; i++) {
      if (await js(expression)) return
      await sleep(25)
    }
    throw new Error(problem)
  }
  const callBadge = () => field('.code-crumb-call')
  const selectedBinding = () => js(`[...document.querySelectorAll('.code-related')].map(node=>[node.dataset.codeBinding,node.dataset.callId])`)
  const namedNode = (label, role) => js(`(() => {
    const root = document.querySelector(${JSON.stringify(body)})
    const node = [...root.querySelectorAll('.code-node')].find(node => node.querySelector('.code-node-name').textContent === ${JSON.stringify(label)} &&
      (!${role ? JSON.stringify(role) : 'false'} || node.dataset.bindingRole === ${JSON.stringify(role || '')}))
    return node && '[data-code-node="' + CSS.escape(node.dataset.codeNode) + '"]'
  })()`)
  async function point(selector) {
    return js(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)})
      node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      const rect = node.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })()`)
  }
  async function press(key) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key })
  }
  async function mouse(selector, clickCount = 1) {
    const position = await point(selector)
    for (let n = 1; n <= clickCount; n++) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', buttons: 1, clickCount: n })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...position, button: 'left', clickCount: n })
    }
  }
  await check('example A: keyboard binding selection, exact source, distinct g.i, f → g transfer and double-click into a call', async () => {
    await viewport(1600, 1000)
    await run(fixture('same-name'), '9')
    const workerCount = await js('window.runs')
    const [f] = await callsOf('f'), [g] = await callsOf('g')
    // Double-clicking the f call in result's graph opens that recorded call.
    await mouse(await namedNode('f'), 2)
    await waitFor(`document.querySelector('.code-crumb-call')?.textContent === ${JSON.stringify(`호출 #${f.id}`)}`, 'double click did not open the f call')
    const declaration = await namedNode('i', '선언')
    await js(`document.querySelector(${JSON.stringify(declaration)}).focus()`)
    await press('Enter')
    const linked = await selectedBinding()
    expect(linked.length === 3 && linked.every(([id, call]) => id === linked[0][0] && call === f.id), 'declaration and both f references should share the exact runtime binding')
    eq(await js(`[...document.querySelectorAll('#code-source-preview mark, #code-source-preview .code-source-related')].map(n=>n.dataset.start)`),
      [fixture('same-name').indexOf('f i') + 2, fixture('same-name').indexOf('g i') + 2, fixture('same-name').indexOf('+ i') + 2].map(String), 'exact variable spans')
    expect(await js(`document.querySelectorAll('.code-binding-edge[marker-end]').length === 4`), 'binding and data flow edges not highlighted')
    expect((await field('.code-binding-detail')).includes(`f의 매개변수 i · 호출 #${f.id} · 현재 값 3`), 'f binding details')
    expect(await js(`document.activeElement.matches('.code-selected:focus-visible') && getComputedStyle(document.activeElement).outlineStyle !== 'none'`), 'keyboard focus ring missing')
    await shot('scope-a-f-binding.png')
    await press('Escape')
    eq(await selectedBinding(), [], 'Escape left linked nodes')
    await call(g.id)
    eq(await args(), [['i', '3']], 'g argument'); eq(await returned(), '6', 'g return')
    await mouse(await namedNode('i', '선언'))
    const gLinked = await selectedBinding()
    expect(gLinked.length === 2 && gLinked.every(([id, call]) => id !== linked[0][0] && call === g.id), 'equal runtime value merged f and g')
    expect((await field('.code-binding-detail')).includes(`g의 매개변수 i · 호출 #${g.id} · 현재 값 3`), 'g binding details')
    expect((await field('.code-argument-origin')).includes(`f · 호출 #${f.id} · i → g · i · 호출 #${g.id}`), 'f → g source edge missing')
    await shot('scope-a-g-transfer.png')
    await mouse('.code-binding-detail + .code-argument-origin button')
    eq(await callBadge(), `호출 #${f.id}`, 'origin navigation call')
    eq(await selectedBinding(), linked, 'origin navigation variable')
    await click('.code-crumb-back')
    expect(await js(`document.querySelector('.code-crumb-name').textContent === 'ƒ result' && document.querySelector('.code-crumb-back').hidden`), '← 코드 did not return to the entry')
    eq(await js('window.runs'), workerCount, 'graph selection reevaluated')
  })
  await check('example B: filter, map, separate adjust invocations, branch and recursive transfer', async () => {
    await viewport(1840, 1100)
    await run(fixture('pipeline'), '49')
    const workerCount = await js('window.runs')
    const [score] = await callsOf('score')
    await call(score.id)
    for (const [operation, expected] of [['filter', '[2, 4, 6]'], ['map', '[6, 16, 27]']]) {
      const node = await namedNode(operation)
      expect(await js(`document.querySelector(${JSON.stringify(node)} + ' + .code-node-strip .code-node-value')?.textContent === ${JSON.stringify('= ' + expected)}`), operation + ' value chip differs')
      await mouse(node)
      expect(await js(`[...document.querySelectorAll('.code-inspector p')].some(p=>p.textContent === ${JSON.stringify('이 단계의 노드 값 · ' + expected)})`), operation + ' recorded value differs')
    }
    const adjustments = await callsOf('adjust')
    const values = []
    for (const row of adjustments) { await call(row.id); values.push([JSON.stringify(await args()), await returned()]) }
    eq(values.map(([a, r]) => a + ' → ' + r).sort(), ['[["i","3"],["x","2"]] → 6', '[["i","3"],["x","4"]] → 16', '[["i","3"],["x","6"]] → 27'], 'individual adjust results')
    expect(new Set(adjustments.map(row => row.id)).size === 3, 'adjust call IDs collapsed')
    let six
    for (const [index, row] of adjustments.entries()) {
      await call(row.id)
      eq(await callBadge(), `호출 #${row.id}`, 'adjust body ID')
      const x = JSON.parse(values[index][0])[1][1]
      expect(await js(`document.querySelector(${JSON.stringify(await namedNode('if'))}).dataset.branch`) === (x === '2' ? 'else' : 'then'), 'recorded if branch not visible')
      if (x === '6') six = row
    }
    await call(six.id)
    const children = (await callOptions()).filter(o => o.label.includes('부모 #' + six.id))
    const childValues = []
    for (const child of children) { await call(child.id); childValues.push(JSON.stringify(await args()) + ' → ' + await returned()) }
    eq(childValues, ['[["i","6"]] → 21', '[["i","3"]] → 6'], 'triangular and bonus call relation')
    await call(six.id)
    expect(await js(`document.querySelector(${JSON.stringify(await namedNode('if'))}).dataset.branch === 'then'`), 'adjust 3 6 branch label')
    expect(await js(`document.querySelectorAll('.code-edge[data-branch="taken"]').length === 1 && document.querySelectorAll('.code-edge[data-branch="other"]').length === 1`), 'chosen and alternate branch edges indistinguishable')
    await mouse(await namedNode('i', '선언'))
    expect((await field('.code-argument-origin')).includes(`score · 호출 #${score.id} · i → adjust · i · 호출 #${six.id}`), 'captured argument lost score environment')
    await js(`document.querySelector('.code-surface').scrollTo(0,0)`)
    await shot('scope-b-adjust.png')
    await call(children[0].id)
    const recursive = (await callOptions()).find(o => o.label.includes('부모 #' + children[0].id) && o.label.includes(' triangular'))
    await mouse(await namedNode('i', '선언'))
    const outer = await selectedBinding()
    expect(outer.length > 1 && outer.every(([, call]) => call === children[0].id), 'triangular 6 binding leaked')
    await call(recursive.id)
    eq(await selectedBinding(), [], 'switching recursive call retained another call selection')
    await mouse(await namedNode('i', '선언'))
    eq(await selectedBinding(), outer.map(([key]) => [key, recursive.id]), 'recursive declaration identity and call isolation')
    expect((await field('.code-binding-detail')).includes('현재 값 5'), 'wrong recursive argument')
    await shot('scope-b-recursion.png')
    await waitResult('49')
    eq(await js('window.runs'), workerCount, 'opening bodies recalculated')
    await click('#run');await waitResult('49')
    eq(await selectedBinding(), [], 'rerun retained old selection')
    await js(`document.querySelector('#code-input').value += '\\n-- edit';document.querySelector('#code-input').dispatchEvent(new Event('input'))`)
    expect(await js(`!document.querySelector('.code-result, .code-related, .code-node[data-state="done"]') && document.querySelector('.code-crumb-call').hidden`), 'edit retained call or binding')
    await click('#code-convert')
    expect(!(await js(`!!document.querySelector('.code-related, .code-crumb-call:not([hidden])')`)), 'reconversion retained stale selection')
  })
  await check('narrow touch viewport with long function name, long arguments and many calls', async () => {
    await viewport(420, 820)
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    const name = 'aVeryLongFunctionNameForBindingNavigation'
    const items = Array.from({ length: 20 }, (_, i) => i + 1).join(',')
    const input = Array(14).fill('3').join(',')
    const code = `${name} :: [Int] -> Int -> Int\n${name} xs i = foldl (+) 0 xs + i\nresult :: [Int]\nresult = map (${name} [${items}]) [${input}]`
    try {
      await run(code, '[' + Array(14).fill('213').join(',') + ']')
      const rows = await callsOf(name)
      eq(rows.length, 14, 'equal-valued calls were grouped')
      await click('.mobile-tabs [data-view="inspector"]')
      await call(rows[0].id)
      expect((await args())[0][1].startsWith('[1, 2, 3'), 'long argument lost')
      expect(await js(`document.querySelector('#code-trace-call').getBoundingClientRect().right <= innerWidth`), 'call selector clipped')
      await click('.mobile-tabs [data-view="canvas"]')
      await waitFor(`document.querySelector('.code-crumb-call:not([hidden])')?.textContent === ${JSON.stringify(`호출 #${rows[0].id}`)}`, 'call did not open its body')
      await shot('scope-narrow-calls.png')
      const nodePosition = await point(await namedNode('i', '선언'))
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [nodePosition] })
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await waitFor(`!!document.querySelector('.code-related')`, 'touch did not select binding')
      expect((await selectedBinding()).length === 2, 'touch did not select binding')
      expect(await js(`document.querySelector('.code-crumb-call:not([hidden])').getBoundingClientRect().right <= innerWidth`), 'call chip clipped')
      await shot('scope-narrow-binding.png')
    } finally {
      await send('Emulation.setTouchEmulationEnabled', { enabled: false })
    }
  })
  await check('main IO waits in the Inspector and resumes one Worker', async () => {
    await viewport(1600, 1000)
    const workerCount = await js('window.runs')
    await source('main :: IO ()\nmain = do\n  putStrLn "Name?"\n  name <- getLine\n  putStrLn name')
    expect(await js(`document.querySelector('#run').textContent.includes('실행 main')`), 'IO main is not run (실행)')
    await click('#run')
    await waitFor(`document.activeElement.id === 'code-stdin'`, 'getLine did not open and focus the Inspector')
    expect((await field('.code-output')).includes('Name?'), 'output before input missing')
    await send('Input.insertText', { text: 'Ada' })
    await js(`document.querySelector('.code-stdin').requestSubmit()`)
    await waitResult('IO 실행 완료 · 출력 3줄')
    expect((await field('.code-output')).includes('Ada'), 'resumed output missing')
    eq(await js('window.runs'), workerCount + 1, 'getLine launched another Worker')
  })
  console.log(errors.length ? errors.join('\n') : 'No page or console errors.')
  console.log(`${checks-failures}/${checks} visual debugger UI checks passed`)
  process.exitCode=failures||errors.length?1:0
} catch (error) { console.error(error); process.exitCode = 1 }
finally {
  try { ws?.close() } catch {}
  chrome.kill(); vite.kill()
  await sleep(500)
  // Only this test's mkdtemp directory is removed, never a real browser profile.
  if (profile.startsWith(join(tmpdir(), 'hs-debug-e2e-'))) try { rmSync(profile, { recursive: true, force: true }) } catch {}
}
