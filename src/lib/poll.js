// Reusable polling utility — returns a promise that resolves when predicate returns truthy

export default function pollUntil(predicate, interval, timeout, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const result = predicate();
    if (result) { resolve(result); return; }

    let timeoutId;
    let timer;
    const onAbort = () => {
      clearInterval(timer);
      clearTimeout(timeoutId);
      reject(signal.reason);
    };
    timer = setInterval(() => {
      const value = predicate();
      if (value) {
        clearInterval(timer);
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      }
    }, interval);

    timeoutId = setTimeout(() => {
      clearInterval(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`Poll timed out after ${timeout / 1000}s`));
    }, timeout);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
