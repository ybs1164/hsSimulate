// Actual calculation lives in a disposable worker, separately from trace playback.
// While the program waits for a line of input (getLine) the time limit is
// paused; `onWaiting(output, answer)` gets what it wrote so far and a way to answer.
export function createSourceRunner({ makeWorker = () => new Worker(new URL('./sourceWorker.js', import.meta.url), { type:'module' }), timeout = 4000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let pending = null
  function cancel() {
    if (!pending) return
    const old = pending; pending = null
    clearTimer(old.timer); old.worker.terminate(); old.resolve(null)
  }
  return {
    cancel,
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
          pending = null; clearTimer(entry.timer); worker.terminate(); resolve(result)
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
