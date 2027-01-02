// A gate between Chrome and the servers a test runs: a small proxy that lets every request through, until the test
// holds one back or cuts it off, as a slow or a broken connection does. The page then meets what a person's page meets,
// which no mock inside it can show: a picture that never arrives, a script that takes a second.
//
//   const gate = await openGate();
//   const browser = await launch({ args: gate.args });
//   gate.hold(/slow\.png/);      // asked for, no answer yet
//   gate.cut(/photo\.png/);      // the connection breaks
//   gate.open();                 // what was held goes on, and nothing is cut any more
//   gate.seen(/photo\.png/);     // the requests so far that match, as `METHOD url`
//
import http from 'node:http';
import net from 'node:net';

export async function openGate() {
  /** Requests being held back, and what sends each on. */
  let held = [];
  let holds = [];
  let cuts = [];
  const requests = [];

  const pass = (req, res) => {
    const to = new URL(req.url);
    // Every name a test's server has (`<id>.frame.localhost`) is this computer.
    const onward = http.request({ host: '127.0.0.1', port: to.port || 80, method: req.method, path: to.pathname + to.search, headers: req.headers }, answer => {
      res.writeHead(answer.statusCode, answer.rawHeaders);
      answer.pipe(res);
    });
    onward.on('error', () => res.destroy());
    res.on('close', () => onward.destroy());
    req.pipe(onward);
  };

  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (cuts.some(rule => rule.test(req.url))) return void req.socket.destroy();
    if (holds.some(rule => rule.test(req.url))) return void held.push({ url: req.url, go: () => pass(req, res) });
    pass(req, res);
  });
  // A WebSocket goes through as a tunnel.
  server.on('connect', (req, socket, head) => {
    const onward = net.connect(Number(req.url.split(':').at(-1)), '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      onward.write(head);
      onward.pipe(socket).pipe(onward);
    });
    onward.on('error', () => socket.destroy());
    socket.on('error', () => onward.destroy());
    socket.on('close', () => onward.destroy());
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    /** What Chrome is started with to go through the gate, to this computer too. */
    args: [`--proxy-server=http://127.0.0.1:${server.address().port}`, '--proxy-bypass-list=<-loopback>'],
    hold: rule => void holds.push(rule),
    cut: rule => void cuts.push(rule),
    open() {
      holds = [];
      cuts = [];
      const waiting = held;
      held = [];
      for (const { go } of waiting) go();
    },
    /** How many requests wait. */
    holding: () => held.length,
    seen: rule => requests.filter(line => rule.test(line)),
    async close() {
      held = [];
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
