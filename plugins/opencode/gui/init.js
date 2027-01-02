// OpenCode Desktop runs this file once per window. Only the local server shares the daemon's loopback address.
const plugin = require('@opencode/plugin');
const topic = 'rpc.open-artifacts.open';
const loopback = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([0-9]+)([/?#]|$)/i;

function pageOf(href, origin) {
  if (!origin || typeof href !== 'string') return null;
  const artifact = /^open-artifacts:\/\/artifact\/([a-zA-Z0-9_-]+)(?:[?#].*)?$/.exec(href);
  if (artifact) return origin + '/a/' + artifact[1];
  const page = loopback.exec(href);
  return page && page[2] === loopback.exec(origin)[2] ? href : null;
}

module.exports = plugin.defineWindow(ctx => {
  const Server = ctx.GetService('Server');
  const Servers = ctx.GetService('Servers');
  const Tabs = ctx.GetService('Tabs');
  const Sessions = ctx.GetService('Sessions');
  const I18n = ctx.GetService('I18n');
  const System = ctx.GetService('System');
  const browser = ctx.GetService('Contracts').Use('browser');
  let origin = '';

  function current() {
    const session = Sessions.Routed();
    return session && session.serverId === 'local' ? session : null;
  }

  async function rpc(method, input, directory) {
    try {
      const options = { server: 'local', directory };
      if (!input.start) options.timeout = 3;
      const response = await Server.RpcAsync('open-artifacts', method, input, options);
      if (response.ok) return response.json.output;
    } catch {
      // The local server may be restarting. The next check-in will try again.
    }
    return null;
  }

  async function state(start, directory) {
    const answer = await rpc('state', { start }, directory);
    const address = answer && loopback.exec(answer.origin);
    origin = address && address[0] === answer.origin && !address[3] ? answer.origin : '';
    return answer && pageOf(answer.libraryUrl, origin);
  }

  function hello() {
    const tab = Tabs.List().find(t => t.server === 'local' && t.sessionId);
    return state(false, tab?.directory);
  }

  function heartbeat() {
    if (task.signal.aborted) return;
    hello();
    task.delay(60, heartbeat);
  }

  // Focus is queued. Wait up to three seconds for the route and browser to be ready, within the server's eight seconds.
  async function show(id, url, tab, deadline = System.Now() + 3000) {
    if (!id || task.signal.aborted || System.Now() >= deadline) return false;
    const session = { id, server: 'local' };
    try {
      if (browser.State() === 'inactive' || browser.State() === 'failed') return false;
      if (tab && current()?.id !== id) Tabs.Focus(tab.id);
      const end = Math.min(deadline, System.Now() + 3000);
      while (!task.signal.aborted && System.Now() < end) {
        const pane = browser.Get();
        if (pane && pane.canOpen(session, url)) {
          pane.open(session, url);
          return true;
        }
        if (!pane && browser.State() !== 'pending') return false;
        if (pane && (!tab || current()?.id === id)) return false;
        await task.wait(0.1);
      }
    } catch {
      // The tab can close, or Desktop can decline a new browser tab.
    }
    return false;
  }

  Server.OnEvent(topic, { server: 'local' }).Connect(async event => {
    if (event.type !== topic || event.serverId !== 'local') return;
    const data = event.data?.data ?? event.data;
    if (!data || typeof data.id !== 'string' || !data.id || typeof data.session !== 'string' || !data.session || typeof data.url !== 'string') return;
    const tab = Tabs.List().find(t => t.server === 'local' && t.sessionId === data.session);
    if (!tab) return;

    // A first write can start the daemon after the initial check-in.
    const deadline = System.Now() + 6000;
    if (!pageOf(data.url, origin)) await state(false, tab.directory);
    const url = pageOf(data.url, origin);
    const opened = !!url && (await show(tab.sessionId, url, tab, deadline));
    await rpc('opened', { id: data.id, opened }, tab.directory);
  });
  Server.Connected.Connect(connected => { if (connected) hello(); });
  heartbeat();

  // For explicit clicks this window owns the fallback. For automatic opens only the daemon does.
  async function visit(session, url) {
    if (!(await show(session?.id, url)) && !task.signal.aborted) System.OpenExternal(url);
  }

  function linkPage(link) {
    if (link.origin != null || Servers.Current() !== 'local') return null;
    if (link.sessionId && link.sessionId !== current()?.id) return null;
    return pageOf(link.href, origin);
  }

  ctx.AddLinkHandler({
    id: 'artifact',
    priority: 7,
    match: link => !!linkPage(link),
    open(link) {
      const url = linkPage(link);
      if (url) visit(current(), url);
    },
  });

  async function library() {
    const session = current();
    const url = await state(true, session?.directory);
    if (url) await visit(session, url);
    else ctx.GetService('Toast').Error(I18n.T('library.unavailable'));
  }

  const title = I18n.T('library');
  ctx.AddCommand({ id: 'library', title, description: I18n.T('library.description'), keywords: 'open artifacts library', run: library });
  ctx.AddMenuItem({ menu: 'session.panel', id: 'library', title, icon: 'globe', run: library });
});
