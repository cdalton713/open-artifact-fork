// A process that runs an installed type's commands one after another, for `cli()` in cli.mjs: the installed cli.mjs is
// loaded once, and each command is its `main(argv)`, with the environment and the working folder the command was given.
// Started as `node cli-host.mjs <script>`; asked and answered over the process channel.
import { pathToFileURL } from 'node:url';

const [script] = process.argv.slice(2);
// cli.mjs runs by itself only when it is the process's own script, which it is not here.
const { main } = await import(pathToFileURL(script).href);

let out = null;
for (const name of ['stdout', 'stderr']) {
  process[name].write = (chunk, encoding, done) => {
    if (out) out[name] += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    (typeof encoding === 'function' ? encoding : done)?.();
    return true;
  };
}

process.on('message', async ({ args, env, cwd }) => {
  const answer = (out = { stdout: '', stderr: '' });
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  let code;
  try {
    process.chdir(cwd);
    code = await main(args);
  } catch (error) {
    answer.stderr += `${error instanceof Error ? error.stack : String(error)}\n`;
    code = 1;
  }
  out = null;
  process.send({ code, ...answer });
});
process.on('disconnect', () => process.exit());
process.send('ready');
