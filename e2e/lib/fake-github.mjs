// A stand-in for GitHub on this computer, for the suites that read a marketplace from a GitHub repository: the requests
// the daemon makes (a branch's commit, the commit's tree, a file at the commit, and the branches as git lists them, asked
// when the API refuses), answered from folders. `push(repo, dir)` publishes a folder as the repository `<owner>/<name>` at
// a new commit and answers that commit; an earlier one is still read, from the folder it was pushed from, and
// `push(repo, dir, commit)` names it, for a folder that is a real commit's. `slow(repo, ms)` makes GitHub take `ms` to
// answer which commit a branch of it is at; `limit(status)` makes its API refuse everything with `status` (403 or 429, as
// past its hourly limit) until `limit(null)`. Point OPEN_ARTIFACTS_GITHUB_API at `<origin>/api`,
// OPEN_ARTIFACTS_GITHUB_RAW at `<origin>/raw` and, for the branches, OPEN_ARTIFACTS_GITHUB_GIT at `<origin>/git`.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export function fakeGitHub() {
  const repos = new Map(); // "<o>/<r>" -> { commit, dir }: what its branch is at
  const commits = new Map(); // "<o>/<r>@<commit>" -> dir: every commit pushed, as GitHub keeps them
  const slow = new Map(); // "<o>/<r>" -> ms
  const requests = [];
  let limited = null;
  const walk = (root, dir = root, out = []) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (fs.statSync(full).isDirectory()) {
        out.push({ path: rel, mode: '040000', type: 'tree' });
        walk(root, full, out);
      } else out.push({ path: rel, mode: '100644', type: 'blob', size: fs.statSync(full).size });
    }
    return out;
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    requests.push({ path: url.pathname + url.search, headers: req.headers });
    const send = (status, body) => res.writeHead(status).end(body);
    if (limited && url.pathname.startsWith('/api/')) return void res.writeHead(limited, { 'X-RateLimit-Remaining': '0' }).end('{"message":"API rate limit exceeded"}');
    let m = /^\/git\/([^/]+\/[^/]+)\.git\/info\/refs$/.exec(url.pathname);
    if (m) {
      if (!repos.has(m[1])) return send(401, 'Repository not found.');
      const line = text => (text.length + 4).toString(16).padStart(4, '0') + text;
      const { commit } = repos.get(m[1]);
      return send(200, `${line('# service=git-upload-pack\n')}0000${line(`${commit} HEAD\0symref=HEAD:refs/heads/main\n`)}${line(`${commit} refs/heads/main\n`)}0000`);
    }
    m = /^\/api\/repos\/([^/]+\/[^/]+)\/commits\/(.+)$/.exec(url.pathname);
    if (m) {
      const answer = () => (repos.has(m[1]) && req.headers.accept === 'application/vnd.github.sha' ? send(200, repos.get(m[1]).commit) : send(404, '{}'));
      return slow.has(m[1]) ? void setTimeout(answer, slow.get(m[1])) : answer();
    }
    m = /^\/api\/repos\/([^/]+\/[^/]+)\/git\/trees\/([0-9a-f]+)$/.exec(url.pathname);
    if (m) {
      const dir = commits.get(`${m[1]}@${m[2]}`);
      return dir ? send(200, JSON.stringify({ sha: m[2], tree: walk(dir), truncated: false })) : send(404, '{}');
    }
    m = /^\/raw\/([^/]+\/[^/]+)\/([0-9a-f]+)\/(.+)$/.exec(url.pathname);
    const dir = m && commits.get(`${m[1]}@${m[2]}`);
    const file = dir ? path.join(dir, ...decodeURIComponent(m[3]).split('/')) : null;
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return send(200, fs.readFileSync(file));
    send(404, '404: Not Found');
  });
  return {
    server,
    requests,
    push(repo, dir, at) {
      const commit = at ?? createHash('sha1').update(`${repo}${Date.now()}${Math.random()}`).digest('hex');
      repos.set(repo, { commit, dir });
      commits.set(`${repo}@${commit}`, dir);
      return commit;
    },
    /** The folder its branch is at. */
    dirOf(repo) {
      return repos.get(repo)?.dir;
    },
    slow(repo, ms) {
      slow.set(repo, ms);
    },
    limit(status) {
      limited = status;
    },
    /** Starts it on a free port of this computer; answers its origin. */
    listen() {
      return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
