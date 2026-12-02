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
  for (let i = 0; i < 150 && !(await js(`!!document.querySelector('#code-input')`).catch(() => false)); i++) await sleep(100)
  await sleep(450)


  await js(`window.runs=0;window.Worker=class extends Worker {constructor(...args){super(...args);window.runs++}}`)
  const resultText=expr=>'result :: Int\nresult = '+expr
  const run=async(text,expected)=>{await source(text);await click('#run');await waitResult(expected);await waitPlayback()}
  const field=selector=>js(`document.querySelector(${JSON.stringify(selector)})?.textContent`)
  const eq=(a,b,reason)=>expect(JSON.stringify(a)===JSON.stringify(b),reason+': '+JSON.stringify(a))
  const add='add :: Int -> Int -> Int\nadd x y = x + y\n'+resultText('add 3 5')
  await check('runtime error source and node, then edit, recovery and calculation stop',async()=>{
    await source('bad :: Int -> Int\nbad x = div 1 x\n'+resultText('bad 0'))
    await click('#run');await waitResult('error')
    eq(await field('.code-input-highlight mark'),'div 1 x','error origin')
    expect((await field('.code-graph-heading')).startsWith('bad ::'),'error graph does not show its origin')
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
  await check('the Inspector shows only the function and its result', async () => {
    await viewport(1600, 1000)
    await run(add, '8')
    expect(await js(`[...document.querySelector('.code-inspector').children].map(e => e.tagName).join() === 'H2,P'`), 'the Inspector shows more than the function and its result')
    expect(await field('.code-inspector h2') === 'result' && await field('.code-result') === '결과: 8', 'wrong function or result')
    expect(await js(`!document.querySelector('#code-support')`), 'the support notes are still there')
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
