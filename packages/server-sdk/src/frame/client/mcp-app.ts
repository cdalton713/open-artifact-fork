/**
 * A connector tool's app, shown in an element of the page (`embed.render` with a connector and its tool): the page the
 * tool shows its answers in (MCP Apps). Its HTML runs in a frame without an origin, under a policy that lets it load
 * only from where the connector says. It speaks JSON-RPC with this page, and what it asks of the connector goes through
 * the page's own `mcp`: the same declaration, the same questions to the person.
 */

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {});

/** The connector, as the page may use it. */
export interface AppConnector {
  /** A tool's answer, also when the tool says it failed. */
  call(tool: string, input: Fields): Promise<Fields>;
  /** The app's page, or another resource it asks for. */
  resource(uri?: string): Promise<{ contents: Fields[]; notForApps: string[] }>;
}
/** The element the app shows in. */
export interface AppView {
  /** Shows a frame with this document. */
  draw(html: string): HTMLIFrameElement;
  scheme(): 'light' | 'dark';
  live(): void;
  height(px: number): void;
  open(url: string): void;
  failed(error: unknown): void;
}
export interface RunningApp {
  schemeChanged(): void;
  close(): void;
}

/** How long an app may take to start, ms. */
const APP_START_MS = 30_000;
/** An app opens one link in this time, ms. */
const APP_LINK_MS = 10_000;
/** The revision of MCP Apps this page speaks. */
const APP_PROTOCOL = '2026-01-26';

const SECURE_ORIGIN = /^(?:https|wss):\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/i;

/** The content policy of an app: its own code, and the origins its connector names for it. */
export function appPolicy(csp: unknown): string {
  const { connectDomains, resourceDomains } = fieldsOf(csp);
  const origins = (list: unknown): string[] => (Array.isArray(list) ? list.filter((origin): origin is string => typeof origin === 'string' && SECURE_ORIGIN.test(origin)) : []);
  const from = origins(resourceDomains);
  const own = { script: ["'unsafe-inline'", 'blob:'], style: ["'unsafe-inline'"], img: ['data:', 'blob:'], font: ['data:'], media: ['data:', 'blob:'], worker: ['blob:'] };
  const connect = origins(connectDomains);
  return [
    "default-src 'none'",
    ...Object.entries(own).map(([kind, sources]) => `${kind}-src ${[...sources, ...from].join(' ')}`),
    `connect-src ${connect.length ? connect.join(' ') : "'none'"}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

const APP_TYPES = ['text/html;profile=mcp-app', 'text/html+mcp'];

/** The document an app runs as, made of what its connector gave; null when that is not an app's page. */
export function appDocument(contents: Fields[]): string | null {
  const [page] = contents;
  if (!page || contents.length !== 1 || !APP_TYPES.includes(String(page.mimeType).replaceAll(' ', ''))) return null;
  let html = page.text;
  if (typeof html !== 'string') {
    try {
      html = new TextDecoder().decode(Uint8Array.from(atob(String(page.blob)), (char) => char.charCodeAt(0)));
    } catch {
      return null;
    }
  }
  const policy = appPolicy(fieldsOf(fieldsOf(page._meta).ui).csp);
  // A plain link would take the frame away from the app: links open through the page (`ui/open-link`).
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><base target="_blank">${String(html)}`;
}

/** A request the app gets no answer to but an error. */
class Refused extends Error {
  readonly code: number;
  constructor(message: string, code = -32000) {
    super(message);
    this.code = code;
  }
}
const codeOf = (error: unknown): unknown => (typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined);

/** Calls the tool and starts its app; `view` hears how that goes until it is closed. */
export function runApp(tool: string, input: Fields, connector: AppConnector, view: AppView): RunningApp {
  let frame: HTMLIFrameElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let greeted = false;
  let started = false;
  let notForApps: string[] = [];
  let linkAt = -Infinity;

  const close = (): void => {
    closed = true;
    clearTimeout(timer);
    window.removeEventListener('message', hear);
  };
  const fail = (error: unknown): void => {
    if (closed) return;
    close();
    view.failed(error);
  };
  const say = (message: Fields): void => frame?.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*');

  const answers = new Map<unknown, (params: Fields) => unknown>([
    ['ping', () => ({})],
    [
      'ui/initialize',
      () => {
        greeted = true;
        return {
          protocolVersion: APP_PROTOCOL,
          hostInfo: { name: 'Open Artifacts', version: '1.0.0' },
          hostCapabilities: { openLinks: {}, serverTools: {}, serverResources: {} },
          hostContext: {
            theme: view.scheme(),
            displayMode: 'inline',
            availableDisplayModes: ['inline'],
            platform: 'web',
            locale: navigator.language,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
        };
      },
    ],
    ['ui/request-display-mode', () => ({ mode: 'inline' })],
    [
      'ui/open-link',
      ({ url }) => {
        const now = Date.now();
        if (typeof url === 'string' && /^https?:\/\//i.test(url) && now - linkAt >= APP_LINK_MS) {
          linkAt = now;
          view.open(url);
        }
        return {};
      },
    ],
    [
      'tools/call',
      ({ name, arguments: input }) => {
        if (typeof name !== 'string' || notForApps.includes(name)) throw new Refused("apps can't call this tool");
        return connector.call(name, fieldsOf(input));
      },
    ],
    ['resources/read', ({ uri }) => connector.resource(String(uri)).then(({ contents }) => ({ contents }))],
  ]);

  async function answer(id: unknown, method: unknown, params: Fields): Promise<void> {
    let reply: Fields;
    try {
      const make = answers.get(method);
      if (!make) throw new Refused('Method not found', -32601);
      reply = { result: await make(params) };
    } catch (error) {
      reply = { error: { code: error instanceof Refused ? error.code : -32000, message: error instanceof Error ? error.message : String(error) } };
    }
    if (!closed) say({ id, ...reply });
  }

  const first = connector.call(tool, input);
  first.catch(() => undefined);
  async function start(): Promise<void> {
    clearTimeout(timer);
    try {
      const result = await first;
      if (closed) return;
      view.live();
      say({ method: 'ui/notifications/tool-input', params: { arguments: input } });
      say({ method: 'ui/notifications/tool-result', params: result });
    } catch (error) {
      fail(error);
    }
  }

  function hear(ev: MessageEvent<unknown>): void {
    if (!frame || ev.source !== frame.contentWindow) return;
    const { id, method, params } = fieldsOf(ev.data);
    if (typeof method !== 'string') return;
    if (id !== undefined && id !== null) return void answer(id, method, fieldsOf(params));
    if (method === 'ui/notifications/size-changed') {
      const { height } = fieldsOf(params);
      if (typeof height === 'number' && Number.isFinite(height)) view.height(height);
    } else if (method === 'ui/notifications/initialized' && !started) {
      started = true;
      void start();
    }
  }

  async function open(): Promise<void> {
    const page = await connector.resource().catch(async (error: unknown) => {
      if (codeOf(error) !== 'consent_required') throw error;
      // The call is asking the person whether the page may use the connector.
      await first;
      return connector.resource();
    });
    if (closed) return;
    const html = appDocument(page.contents);
    if (html === null) throw new Error(`${tool} has no app that a page can show.`);
    notForApps = page.notForApps;
    window.addEventListener('message', hear);
    frame = view.draw(html);
    let loads = 0;
    // Another document in the frame is not the app.
    frame.addEventListener('load', () => void (loads++ && fail(new Error(`The app of ${tool} went to another page.`))));
    timer = setTimeout(() => fail(new Error(`The app of ${tool} did not start in ${APP_START_MS / 1000} seconds.`)), APP_START_MS);
  }
  void open().catch(fail);

  return {
    schemeChanged: () => {
      if (greeted && !closed) say({ method: 'ui/notifications/host-context-changed', params: { theme: view.scheme() } });
    },
    close,
  };
}
