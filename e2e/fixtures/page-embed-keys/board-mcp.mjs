#!/usr/bin/env node
// A stdio MCP server whose tool shows its answer in an app: show_board (its page is ui://board/page), with count (the
// app calls it), and forget, which says that apps may not call it. The page draws what it hears, so a test can read it.
import { createInterface } from 'node:readline';

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const inputSchema = { type: 'object', properties: {} };
const annotations = { readOnlyHint: true };
const tools = [
  { name: 'show_board', description: 'The board.', inputSchema, annotations, _meta: { ui: { resourceUri: 'ui://board/page' } } },
  { name: 'count', description: 'How many calls there were.', inputSchema, annotations },
  { name: 'forget', description: 'Starts again.', inputSchema, annotations, _meta: { ui: { visibility: ['model'] } } },
];
const PAGE = `<!doctype html><html><head><title>Board</title><style>body { margin: 0; height: 260px }</style></head><body>
<p id="said"></p><button id="count">Count</button>
<script>
  const waiting = new Map();
  const state = window.board = { heard: [] };
  let last = 0;
  const post = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  state.ask = (method, params) => new Promise((resolve, reject) => { waiting.set(++last, { resolve, reject }); post({ id: last, method, params }); });
  addEventListener('message', ({ data, source }) => {
    if (source !== parent) return;
    if (data.method) return void state.heard.push([data.method.split('/').at(-1), data.params]);
    const { resolve, reject } = waiting.get(data.id);
    data.error ? reject(data.error) : resolve(data.result);
  });
  document.getElementById('count').onclick = async () => {
    const answer = await state.ask('tools/call', { name: 'count', arguments: {} });
    document.getElementById('said').textContent = 'calls: ' + answer.structuredContent.calls;
  };
  state.ask('ui/initialize', {}).then(host => {
    state.host = host;
    post({ method: 'ui/notifications/size-changed', params: { height: 260 } });
    post({ method: 'ui/notifications/initialized' });
  });
</script></body></html>`;
const resources = {
  'ui://board/page': { mimeType: 'text/html;profile=mcp-app', text: PAGE, _meta: { ui: { csp: { resourceDomains: ['https://cdn.example.com'] } } } },
  'ui://board/names': { mimeType: 'application/json', text: '["Ann"]' },
  'file:///private': { mimeType: 'text/plain', text: 'not for apps' },
};

let calls = 0;
const methods = {
  initialize: () => ({ protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'board', version: '1.0.0' } }),
  'tools/list': () => ({ tools }),
  'tools/call': ({ name, arguments: args }) => ({ content: [{ type: 'text', text: name }], structuredContent: { name, calls: ++calls, args } }),
  'resources/read': ({ uri }) => ({ contents: [{ uri, ...resources[uri] }] }),
};
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  send({ jsonrpc: '2.0', id, ...(methods[method] ? { result: methods[method](params ?? {}) } : { error: { code: -32601, message: `No method ${method}` } }) });
});
