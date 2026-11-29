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
    if(await js(`document.querySelector('#code-stop-playback').disabled&&document.querySelector('.code-surface').dataset.calculating!=='true'`))return
    await sleep(50)
  }
  throw new Error('execution playback did not finish')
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
  const callOptions=()=>js(`[...document.querySelectorAll('#code-trace-call option')].slice(1).map(o=>({id:o.value,label:o.textContent}))`)
  const call=async(id)=>js(`(()=>{const s=document.querySelector('#code-trace-call');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change'))})()`)
  const args=()=>js(`[...document.querySelectorAll('[data-trace-arg]')].map(e=>[e.dataset.traceArg,e.textContent])`)
  const returned=()=>field('.code-trace-return')
  const eq=(a,b,reason)=>expect(JSON.stringify(a)===JSON.stringify(b),reason+': '+JSON.stringify(a))
  const add='add :: Int -> Int -> Int\nadd x y = x + y\n'+resultText('add 3 5')
  await check('add history reveals only known arguments and return; seek, pause and resume never launch another Worker',async()=>{
    await run(add,'8')
    const workerCount=await js('window.runs')
    const addCall=(await callOptions()).find(o=>o.label.includes(' add '))
    await call(addCall.id);eq(await args(),[['x','3'],['y','5']],'argument mapping');eq(await returned(),'8','return')
    await shot('add-call.png')
    await click('#code-trace-site');eq(await field('#code-source-preview mark'),'add 3 5','call site')
    await click('#code-trace-definition');eq(await field('#code-source-preview mark'),'add x y = x + y','definition')
    await click('#code-history-first')
    eq((await callOptions()).length,0,'future call visible')
    for(let i=0;i<15;i++){await click('#code-history-next');if(await js(`document.querySelector('#code-trace-call').value`)===addCall.id)break}
    eq(await args(),[['x','미평가'],['y','미평가']],'arguments leaked from future')
    eq(await returned(),'미평가','return leaked from future')
    await shot('add-entry-unevaluated.png')
    await click('#code-history-prev');expect((await callOptions()).every(x=>x.id!==addCall.id),'previous retained future frame')
    await click('#code-history-next')
    const step=await field('#code-history-position')
    await js(`document.querySelector('#code-stop-playback').click();document.querySelector('#code-stop-playback').click()`)
    await sleep(240);eq(await field('#code-history-position'),step,'pause moved step')
    await click('#code-stop-playback');await waitPlayback();eq(await js('window.runs'),workerCount,'history reevaluated')
    await waitResult('8')
  })
  await check('factorial and mutual recursion have separate calls, arguments, returns and parents',async()=>{
    await run('fac :: Int -> Int\nfac n = if n <= 1 then 1 else n * fac (n - 1)\n'+resultText('fac 4'),'24')
    const frames=(await callOptions()).filter(o=>o.label.includes(' fac '))
    eq(frames.length,4,'factorial frames')
    for(const [i,entry] of frames.entries()){
      await call(entry.id)
      eq(await args(),[['n',String(4-i)]],'recursive argument')
      eq(await returned(),['24','6','2','1'][i],'recursive return')
      if(i)expect(entry.label.includes('부모 #'+frames[i-1].id),'recursive parent')
    }
    await shot('factorial-calls.png')
    await run('evenN :: Int -> Bool\nevenN n = if n == 0 then True else oddN (n - 1)\noddN :: Int -> Bool\noddN n = if n == 0 then False else evenN (n - 1)\nresult :: Bool\nresult = evenN 2','True')
    const calls=await callOptions(),even=calls.find(c=>c.label.includes(' evenN ')),odd=calls.find(c=>c.label.includes(' oddN '))
    expect(odd?.label.includes('부모 #'+even.id),'mutual recursion parent')
  })
  await check('map calls keep captured values, distinct arguments and their map sites',async()=>{
    await run('shift :: Int -> Int -> Int\nshift d x = d + x\nresult :: [Int]\nresult = map (shift 2) [1,3] ++ map (shift 10) [1,3]','[3,5,11,13]')
    const frames=(await callOptions()).filter(o=>o.label.includes(' shift '))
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
    for (let i = 0; i < 40 && !(await field('#code-history-position')).includes('방정식 선택'); i++) await click('#code-history-prev')
    eq(await field('#code-source-preview mark'),'first (x:xs) y = x','selected equation source')
  })
  await check('runtime error source and rewind, then edit, recovery and calculation stop',async()=>{
    await source('bad :: Int -> Int\nbad x = div 1 x\n'+resultText('bad 0'))
    await click('#run');await waitResult('error')
    eq(await field('#code-source-preview mark'),'div 1 x','error origin')
    expect((await field('.code-graph-heading')).startsWith('bad ::'),'error graph does not show its origin')
    for(let i=0;i<8;i++){await click('#code-history-prev');if((await field('#code-history-position')).includes('노드 오류')&&(await field('#code-source-preview mark'))==='div 1 x')break}
    expect((await field('.code-inspector')).includes('이 단계의 오류'),'historical error missing')
    await shot('runtime-error-step.png')
    await click('#code-history-first');expect((await callOptions()).length===0,'error rewind retained calls')
    await run(add,'8')
    await js(`(()=>{const e=document.querySelector('#code-input');e.value+='\\n-- edit';e.dispatchEvent(new Event('input'))})()`)
    expect(await js(`document.querySelector('.code-history').hidden&&!document.querySelector('.code-result')`),'edit retained history')
    await source(resultText('6 * 7'))
    await js(`document.querySelector('#run').click();document.querySelector('#code-stop').click()`)
    await sleep(250);expect(await js(`document.querySelector('.code-history').hidden&&document.querySelector('.code-result').textContent.includes('중단')`),'cancel leaked old messages')
    await run(resultText('6 * 7'),'42')
  })
  await check('record limit, long graph location and narrow viewport controls',async()=>{
    const fib=readFileSync(new URL('../test/fixtures/source-complex/cases/05_fibonacci_window.hs',import.meta.url),'utf8')
    await run(fib,'104')
    expect((await field('#code-history-position')).includes('생략'),'record clipping indicator missing')
    await shot('record-limit.png')
    const items=Array.from({length:80},(_,i)=>i+1).join(',')
    await run('result :: [Int]\nresult = ['+items+']','['+items+']')
    for(let i=0;i<12;i++){await click('#code-history-prev');if(await js(`!document.querySelector('#code-history-find').disabled&&document.querySelector('.code-step-node text')?.textContent==='80'`))break}
    await click('#code-history-find')
    expect(await js(`document.activeElement.classList.contains('code-step-node')&&document.querySelector('.code-surface').scrollTop>0`),'long graph node was not found')
    const oldScroll=await js(`document.querySelector('.code-surface').scrollTop`)
    await click('#code-history-prev')
    eq(await js(`document.querySelector('.code-surface').scrollTop`),oldScroll,'step reset graph scroll')
    await send('Emulation.setDeviceMetricsOverride',{width:420,height:820,deviceScaleFactor:1,mobile:false})
    await sleep(150)
    expect(await js(`(()=>{const b=document.querySelector('#code-history-next').getBoundingClientRect();return b.width>0&&b.right<=innerWidth})()`),'mobile controls clipped')
    await click('#code-history-next');await shot('narrow-history.png')
  })
  const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const fixture = name => readFileSync(new URL(`../test/fixtures/source-scope/${name}.hs`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const body = '.code-scope:has(.code-call-badge:not([hidden]))'
  const summary = '.code-call-browser > summary'
  const callRows = () => js(`[...document.querySelectorAll('.code-call-row')].map(row=>({id:row.querySelector('button').dataset.openCall,label:row.querySelector('button').textContent,values:row.querySelector('.code-call-values').textContent}))`)
  const openRow = id => click(`.code-call-row [data-open-call="${id}"]`)
  async function waitFor(expression, problem) {
    for (let i = 0; i < 40; i++) {
      if (await js(expression)) return
      await sleep(25)
    }
    throw new Error(problem)
  }
  const tone = () => js(`document.querySelector(${JSON.stringify(body)})?.dataset.scopeTone`)
  const callBadge = () => field(`${body} .code-call-badge`)
  const selectedBinding = () => js(`[...document.querySelectorAll('.code-related')].map(node=>[node.dataset.codeBinding,node.dataset.callId])`)
  const namedNode = (label, role) => js(`(() => {
    const root = document.querySelector(${JSON.stringify(body)})
    const node = [...root.querySelectorAll('.code-node')].find(node => node.querySelector('text').textContent === ${JSON.stringify(label)} &&
      (!${role ? JSON.stringify(role) : 'false'} || node.querySelector('.code-binding-role')?.textContent === ${JSON.stringify(role || '')}))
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
  async function mouse(selector) {
    const position = await point(selector)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...position, button: 'left', clickCount: 1 })
  }
  await check('example A: keyboard binding selection, exact source, distinct g.i, and f → g transfer', async () => {
    await viewport(1600, 1000)
    await run(fixture('same-name'), '9')
    const workerCount = await js('window.runs')
    await mouse(summary)
    await waitFor(`!!document.querySelector('.code-call-row')`, 'mouse did not expand the call summary')
    const [f] = await callRows()
    await openRow(f.id)
    const fTone = await tone()
    const declaration = await namedNode('i', '선언')
    await js(`document.querySelector(${JSON.stringify(declaration)}).focus()`)
    await press('Enter')
    const linked = await selectedBinding()
    expect(linked.length === 3 && linked.every(([id, call]) => id === linked[0][0] && call === f.id), 'declaration and both f references should share the exact runtime binding')
    eq(await js(`[...document.querySelectorAll('#code-source-preview mark, #code-source-preview .code-source-related')].map(n=>n.dataset.start)`),
      [fixture('same-name').indexOf('f i') + 2, fixture('same-name').indexOf('g i') + 2, fixture('same-name').indexOf('+ i') + 2].map(String), 'exact variable spans')
    expect(await js(`document.querySelectorAll('.code-binding-edge[marker-end]').length === 4`), 'binding and data flow edges not highlighted')
    expect((await field('.code-binding-detail')).includes(`f의 매개변수 i · 호출 #${f.id} · 현재 값 3`), 'f binding details')
    expect(await js(`document.activeElement.matches('.code-selected:focus-visible') && getComputedStyle(document.querySelector('.code-selected .code-focus-outline')).stroke !== 'none'`), 'keyboard focus ring missing')
    await shot('scope-a-f-binding.png')
    await press('Escape')
    eq(await selectedBinding(), [], 'Escape left linked nodes')
    const [g] = await callRows()
    eq(g.values, 'i=3 → 6', 'g summary')
    await openRow(g.id)
    await mouse((await namedNode('i', '선언')) + ' .code-node-card')
    const gLinked = await selectedBinding()
    expect(gLinked.length === 2 && gLinked.every(([id, call]) => id !== linked[0][0] && call === g.id), 'equal runtime value merged f and g')
    expect((await field('.code-binding-detail')).includes(`g의 매개변수 i · 호출 #${g.id} · 현재 값 3`), 'g binding details')
    expect((await field('.code-argument-origin')).includes(`f · 호출 #${f.id} · i → g · i · 호출 #${g.id}`), 'f → g source edge missing')
    expect(await tone() !== fTone, 'A function tones should be distinct')
    await shot('scope-a-g-transfer.png')
    await mouse('.code-binding-detail + .code-argument-origin button')
    eq(await callBadge(), `호출 #${f.id}`, 'origin navigation call')
    eq(await selectedBinding(), linked, 'origin navigation variable')
    eq(await tone(), fTone, 'origin navigation color')
    await mouse(summary)
    expect(!(await js(`document.querySelector('.code-call-browser').open`)), 'summary did not collapse')
    eq(await selectedBinding(), linked, 'collapse cleared selection')
    await mouse(summary)
    eq(await tone(), fTone, 'reopen changed color')
    eq(await callBadge(), `호출 #${f.id}`, 'reopen changed call ID')
    eq(await js('window.runs'), workerCount, 'graph selection reevaluated')
    await click('#code-history-first')
    expect(await js(`!document.querySelector('.code-result, .code-related, .code-call-badge:not([hidden]), .code-call-row')`), 'rewind showed final result or future call data')
    await click('#code-history-next');await click('#code-history-prev')
    eq((await callOptions()).length, 0, 'step backwards retained future calls')
    await click('#code-stop-playback')
    await waitResult('9')
    eq(await js('window.runs'), workerCount, 'replay reevaluated')
  })
  await check('example B: filter, map, separate adjust invocations, branch and recursive transfer', async () => {
    await viewport(1840, 1100)
    await run(fixture('pipeline'), '49')
    const workerCount = await js('window.runs')
    await click(summary)
    await waitFor(`!!document.querySelector('.code-call-row')`, 'score summary did not open')
    const score = (await callRows()).find(row => row.label.startsWith('score · '))
    await openRow(score.id)
    for (const [operation, expected] of [['filter', '[2, 4, 6]'], ['map', '[6, 16, 27]']]) {
      await mouse((await namedNode(operation)) + ' .code-node-card')
      expect(await js(`[...document.querySelectorAll('.code-inspector p')].some(p=>p.textContent === ${JSON.stringify('이 단계의 노드 값 · ' + expected)})`), operation + ' recorded value differs')
    }
    const adjustments = (await callRows()).filter(row => row.label.startsWith('adjust · '))
    eq(adjustments.map(row => row.values).sort(), ['i=3, x=2 → 6', 'i=3, x=4 → 16', 'i=3, x=6 → 27'], 'individual adjust results')
    expect(new Set(adjustments.map(row => row.id)).size === 3, 'adjust call IDs collapsed')
    let adjustTone
    for (const row of adjustments) {
      if (!row.values.includes('x=6')) {
        await openRow(row.id)
        eq(await callBadge(), `호출 #${row.id}`, 'adjust body ID')
        adjustTone ??= await tone()
        eq(await tone(), adjustTone, 'adjust color between distinct calls')
        expect((await field(`${await namedNode('if')} .code-node-state`)).includes(row.values.includes('x=2') ? 'else 선택' : 'then 선택'), 'recorded if branch not visible')
        await click(`.code-call-list > button[data-open-call="${score.id}"]`)
      }
    }
    const six = adjustments.find(row => row.values.includes('x=6'))
    await openRow(six.id)
    eq(await tone(), adjustTone, 'adjust color between distinct calls')
    const children = await callRows()
    eq(children.map(row => row.values), ['i=6 → 21', 'i=3 → 6'], 'triangular and bonus call relation')
    const ifNode = await namedNode('if')
    expect((await field(ifNode + ' .code-node-state')).includes('then 선택'), 'adjust 3 6 branch label')
    expect(await js(`document.querySelectorAll('.code-edge[data-branch="taken"]').length === 1 && document.querySelectorAll('.code-edge[data-branch="other"]').length === 1`), 'chosen and alternate branch edges indistinguishable')
    await mouse((await namedNode('i', '선언')) + ' .code-node-card')
    expect((await field('.code-argument-origin')).includes(`score · 호출 #${score.id} · i → adjust · i · 호출 #${six.id}`), 'captured argument lost score environment')
    await js(`document.querySelector('.code-surface').scrollTo(0,0)`)
    await shot('scope-b-adjust.png')
    await openRow(children[0].id)
    const recursive = (await callRows()).find(row => row.values.startsWith('i=5 '))
    await mouse((await namedNode('i', '선언')) + ' .code-node-card')
    const outer = await selectedBinding(), recursiveTone = await tone()
    expect(outer.length > 1 && outer.every(([, call]) => call === children[0].id), 'triangular 6 binding leaked')
    await openRow(recursive.id)
    eq(await selectedBinding(), [], 'switching recursive call retained another call selection')
    await mouse((await namedNode('i', '선언')) + ' .code-node-card')
    eq(await selectedBinding(), outer.map(([key]) => [key, recursive.id]), 'recursive declaration identity and call isolation')
    eq(await tone(), recursiveTone, 'recursive color consistency')
    expect((await field('.code-binding-detail')).includes('현재 값 5'), 'wrong recursive argument')
    await shot('scope-b-recursion.png')
    await click(summary);await click(summary)
    eq(await selectedBinding(), outer.map(([key]) => [key, recursive.id]), 'collapse cleared recursive selection')
    await waitResult('49')
    eq(await js('window.runs'), workerCount, 'opening bodies recalculated')
    await click('#run');await waitResult('49')
    eq(await selectedBinding(), [], 'rerun retained old selection')
    await js(`document.querySelector('#code-input').value += '\\n-- edit';document.querySelector('#code-input').dispatchEvent(new Event('input'))`)
    expect(await js(`document.querySelector('.code-history').hidden && !document.querySelector('.code-result, .code-related, .code-call-badge:not([hidden])')`), 'edit retained call or binding')
    await click('#code-convert')
    expect(!(await js(`!!document.querySelector('.code-related, .code-call-badge:not([hidden])')`)), 'reconversion retained stale selection')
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
      await click(summary)
      await waitFor(`!!document.querySelector('.code-call-row')`, 'long call summary did not open')
      const rows = await callRows()
      eq(rows.length, 14, 'equal-valued calls were grouped')
      expect(rows.every(row => row.label.includes(name) && row.values.startsWith('xs=[1, 2, 3')), 'long argument/name lost')
      expect(await js(`(() => {const e=document.querySelector('.code-call-list');const btn=e.querySelector('button');return e.scrollHeight>e.clientHeight && e.scrollWidth<=e.clientWidth+1 && btn.getBoundingClientRect().right<=innerWidth})()`), 'narrow call browser overflow or wrapped control clipped')
      await shot('scope-narrow-calls.png')
      const position = await point(`.code-call-row [data-open-call="${rows[0].id}"]`)
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [position] })
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await waitFor(`document.querySelector('.code-call-badge:not([hidden])')?.textContent === ${JSON.stringify(`호출 #${rows[0].id}`)}`, 'touch did not open body')
      eq(await callBadge(), `호출 #${rows[0].id}`, 'touch did not open body')
      await click(summary)
      const declaration = (await namedNode('i', '선언')) + ' .code-node-card'
      const nodePosition = await point(declaration)
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [nodePosition] })
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await waitFor(`!!document.querySelector('.code-related')`, 'touch did not select binding')
      expect((await selectedBinding()).length === 2, 'touch did not select binding')
      expect(await js(`document.querySelector('.code-call-badge:not([hidden])').getBoundingClientRect().right <= innerWidth`), 'call badge clipped')
      await shot('scope-narrow-binding.png')
    } finally {
      await send('Emulation.setTouchEmulationEnabled', { enabled: false })
    }
  })
  await check('main IO waits in the Inspector, resumes one Worker and hides final output on rewind', async () => {
    await viewport(1600, 1000)
    const workerCount = await js('window.runs')
    await source('main :: IO ()\nmain = do\n  putStrLn "Name?"\n  name <- getLine\n  putStrLn name')
    await click('#run')
    await waitFor(`document.activeElement.id === 'code-stdin'`, 'getLine did not open and focus the Inspector')
    expect((await field('.code-output')).includes('Name?'), 'output before input missing')
    await send('Input.insertText', { text: 'Ada' })
    await js(`document.querySelector('.code-stdin').requestSubmit()`)
    await waitResult('IO 실행 완료 · 출력 3줄')
    expect((await field('.code-output')).includes('Ada'), 'resumed output missing')
    await click('#code-history-first')
    expect(await js(`!document.querySelector('.code-result, .code-output')`), 'rewind revealed future IO output')
    await click('#code-stop-playback')
    await waitResult('IO 실행 완료 · 출력 3줄')
    eq(await js('window.runs'), workerCount + 1, 'getLine or playback launched another Worker')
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
