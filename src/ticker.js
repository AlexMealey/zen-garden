// A timer that keeps firing in background tabs. Main-thread timers in hidden tabs are throttled
// (to once a second, or once a minute after a while in Chrome); a tiny worker's interval is not.
const SRC = 'let id; onmessage = (e) => { clearInterval(id); if (e.data) id = setInterval(() => postMessage(0), e.data); };';

export function makeTicker(fn) {
  let worker = null;
  return {
    start(ms) {
      if (!worker) {
        worker = new Worker(URL.createObjectURL(new Blob([SRC], { type: 'text/javascript' })));
        worker.onmessage = () => fn();
      }
      worker.postMessage(Math.max(1, Math.round(ms)));
    },
    stop() { worker?.postMessage(0); },
  };
}
