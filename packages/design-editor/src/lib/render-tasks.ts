/** React chooses its task source as the renderer module is evaluated. Some
 * embedded browsers pause message ports when a frame is in the background.
 * Give a stalled batch a timer and start the next batch on a new channel. */
type Task = () => void;

function renderingQueue() {
  let batch: Task[] | undefined;
  return (run: Task): void => {
    if (batch) {
      batch.push(run);
      return;
    }
    const work = batch = [run];
    const { port1, port2 } = new MessageChannel();
    function deliver() {
      if (work !== batch) return;
      batch = undefined;
      clearTimeout(timer);
      port1.close();
      port2.close();
      for (const task of work) task();
    }
    const timer = setTimeout(deliver, 1500);
    port1.onmessage = deliver;
    port2.postMessage(0);
  };
}

export async function loadWithTaskQueue<T>(load: () => Promise<T>, host: object = globalThis): Promise<T> {
  const key = 'setImmediate';
  if (typeof MessageChannel === 'undefined' || Reflect.get(host, key) !== undefined) return load();
  const schedule = renderingQueue();
  if (!Reflect.set(host, key, schedule)) return load();
  try {
    return await load();
  } finally {
    if (Reflect.get(host, key) === schedule) Reflect.deleteProperty(host, key);
  }
}
