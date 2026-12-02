// Actual calculation lives in a disposable worker, separately from trace playback.
// While the program waits for a line of input (getLine) the time limit is
// paused; `onWaiting(output, answer)` gets what it wrote so far and a way to answer.
export function createSourceRunner({ makeWorker = () => new Worker(new URL('./sourceWorker.js', import.meta.url), { type:'module' }), timeout = 4000, gameTimeout = 2000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let pending = null, playing = null
  function cancel() {
    stopGame()
    if (!pending) return
    const old = pending; pending = null
    clearTimer(old.timer); old.worker.terminate(); old.resolve(null)
  }
  function stopGame() {
    if (!playing) return
    const old = playing; playing = null
    clearTimer(old.timer); old.worker.terminate()
    old.waiters.splice(0).forEach(w => w.reject(new Error('게임을 닫았습니다.')))
  }
  /**
   * A played game lives on in its worker: each request (`dispatch` a button's
   * message index, `tick` seconds, a `key`, `reset`) answers with the next
   * frame, one at a time, each under its own time limit.
   */
  function gameSession(worker) {
    const session = { worker, timer: null, waiters: [] }
    playing = session
    worker.onmessage = event => {
      if (playing !== session) return
      clearTimer(session.timer)
      const waiter = session.waiters.shift()
      if (event.data?.gameError) waiter?.reject(new Error(event.data.gameError))
      else waiter?.resolve(event.data.frame)
    }
    worker.onerror = () => { if (playing === session) { session.waiters.splice(0).forEach(w => w.reject(new Error('계산 Worker가 멈췄습니다.'))); stopGame() } }
    return {
      request(message) {
        if (playing !== session) return Promise.reject(new Error('게임이 끝났습니다.'))
        return new Promise((resolve, reject) => {
          session.waiters.push({ resolve, reject })
          clearTimer(session.timer)
          session.timer = setTimer(() => {
            if (playing !== session) return
            session.waiters.splice(0).forEach(w => w.reject(new Error(`게임 계산이 ${gameTimeout / 1000}초를 넘어 중단했습니다.`)))
            stopGame()
          }, gameTimeout)
          worker.postMessage(message)
        })
      },
      stop() { if (playing === session) stopGame() },
      get active() { return playing === session },
    }
  }
  return {
    cancel,
    stopGame,
    get waiting() { return !!pending?.waiting },
    run(document, functionId, { onWaiting } = {}) {
      cancel()
      return new Promise(resolve => {
        let worker
        try { worker = makeWorker() }
        catch { resolve({error:{message:'계산 Worker를 시작하지 못했습니다.',stage:'worker'},events:[],allEvents:[]});return }
        const entry = {worker,resolve,timer:null,waiting:false}
        pending = entry
        const finish = result => {
          if (pending !== entry) return
          pending = null; clearTimer(entry.timer)
          // main played a game: the worker stays, holding it.
          if (result?.play) resolve({ ...result, game: gameSession(worker) })
          else { worker.terminate(); resolve(result) }
        }
        const arm = () => { entry.timer = setTimer(() => finish({error:{message:'코드 계산 시간 제한(4초)을 초과해 Worker를 중단했습니다.',stage:'limit'},events:[],allEvents:[]}),timeout) }
        worker.onmessage = event => {
          if (pending !== entry) return
          if (event.data?.waiting) {
            clearTimer(entry.timer); entry.waiting = true
            onWaiting?.(event.data.output || '', line => {
              if (pending !== entry || !entry.waiting) return
              entry.waiting = false; arm()
              worker.postMessage({ input: String(line) })
            })
            return
          }
          finish(event.data)
        }
        worker.onerror = () => finish({error:{message:'계산 Worker를 실행하지 못했습니다.',stage:'worker'},events:[],allEvents:[]})
        arm()
        worker.postMessage({document,functionId})
      })
    },
  }
}
