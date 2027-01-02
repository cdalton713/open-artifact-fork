// DeepSeek Harness as a process of its own, as far as the plugin sees it (e2e/dsh-quit.test.mjs): the built plugin
// (plugins/dsh/lib/index.js) applied to a stand-in for DSH's context. It makes a data dashboard through the plugin's
// own `Artifact` tool and opens it, so the daemon and a type server run, prints one JSON line, then waits to be killed.
//
//   node e2e/lib/dsh-app.mjs <folder of the session> <the plugin's config, JSON>
//
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { apply } = await import(pathToFileURL(path.join(root, 'plugins', 'dsh', 'lib', 'index.js')).href);
const [cwd, config] = process.argv.slice(2);

const tools = new Map();
const agent = { id: 'dsh-session', status: 'running', session: {}, followup: () => {}, inject: () => {} };
const services = { workingDirectory: { ensure: async () => cwd }, agents: { get: () => agent } };
const plugin = apply(
  {
    tools: { register: tool => void tools.set(tool.name, tool) },
    get: name => services[name],
    on: () => () => {},
    effect: run => void run(),
    logger: { warn: line => console.error(line), info: () => {} },
  },
  JSON.parse(config),
);
const harness = await plugin.harness();
await harness.ready();
const call = args => tools.get('Artifact').execute(args, { agent });
const made = await call({ action: 'publish', type_url: 'open-artifacts://type/data', title: 'Quit with DSH', open: 'never' });
await call({ action: 'open', url: made.url });
process.stdout.write(`${JSON.stringify({ daemon: harness.client.state.pid, url: made.url })}\n`);
setInterval(() => {}, 1000);
