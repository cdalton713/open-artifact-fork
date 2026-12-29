/** Read text without holding a second, complete copy of the bytes. A short
 * pause is fine between packets, but neither a silent nor a trickling server
 * can hold a file open indefinitely. */
export async function fileText(open: (init: RequestInit) => Promise<Response>): Promise<string> {
  const controller = new AbortController();
  const { signal } = controller;
  let idle: ReturnType<typeof setTimeout>;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    signal.onabort = () => {
      reject(signal.reason);
      void reader?.cancel().catch(() => {});
    };
  });
  function expire() {
    controller.abort(new DOMException('File transfer timed out', 'TimeoutError'));
  }
  function progress() {
    clearTimeout(idle);
    idle = setTimeout(expire, 30_000);
  }
  async function read(): Promise<string> {
    const response = await open({ signal, cache: 'no-store', redirect: 'error' });
    signal.throwIfAborted();
    if (!response.body) return '';
    reader = response.body.getReader();
    progress();
    const decoder = new TextDecoder();
    let text = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      if (!chunk.value.byteLength) continue;
      progress();
      text += decoder.decode(chunk.value, { stream: true });
    }
  }
  const limit = setTimeout(expire, 120_000);
  progress();
  try {
    return await Promise.race([read(), timedOut]);
  } finally {
    signal.onabort = null;
    clearTimeout(limit);
    clearTimeout(idle!);
    reader?.releaseLock();
  }
}
