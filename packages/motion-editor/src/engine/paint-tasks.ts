type Task = () => void;

class PaintTasks {
  readonly #connect: () => MessageChannel;
  #port?: MessageChannel;
  #due?: ReturnType<typeof setTimeout>;
  #batch: Task[] = [];

  constructor(connect: () => MessageChannel) {
    this.#connect = connect;
  }

  readonly enqueue = (work: Task): void => {
    this.#batch.push(work);
    if (!this.#port?.port1.onmessage) {
      this.#close();
      this.#port = this.#connect();
      this.#port.port1.onmessage = this.#run;
    }
    clearTimeout(this.#due);
    this.#due = setTimeout(() => {
      this.#close();
      this.#run();
    }, 1500);
    this.#port.port2.postMessage(0);
  };

  readonly #run = (): void => {
    clearTimeout(this.#due);
    const ready = this.#batch;
    this.#batch = [];
    ready.forEach((work) => work());
  };

  #close(): void {
    if (!this.#port) return;
    this.#port.port1.onmessage = null;
    this.#port.port1.close();
    this.#port.port2.close();
    this.#port = undefined;
  }
}

export function installPaintTasks(host: object, connect = () => new MessageChannel()): () => void {
  if (typeof MessageChannel !== 'function' || Reflect.get(host, 'setImmediate') !== undefined) return () => {};
  const { enqueue } = new PaintTasks(connect);
  Reflect.set(host, 'setImmediate', enqueue);
  return () => {
    if (Reflect.get(host, 'setImmediate') === enqueue) Reflect.deleteProperty(host, 'setImmediate');
  };
}

// The renderer chooses its queue when its module loads. A background tab can lose a MessagePort on return.
export const restoreTaskProvider = installPaintTasks(globalThis);
