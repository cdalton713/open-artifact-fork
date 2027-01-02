/**
 * The part of Azure Blob Storage's REST API the host uses, in this process: whole blobs with etags, conditions on writes,
 * listing in pages. `faults` says what goes wrong with the next requests. It checks no signature (Azurite does, in CI).
 */
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BlobSettings } from '../src/node/azure-blob.ts';

export interface Seen {
  method: string;
  /** The blob's name in the container; empty for the container itself. */
  name: string;
  headers: IncomingMessage['headers'];
  query: URLSearchParams;
}

type Fault = number | 'lost' | undefined;

export interface BlobServer {
  settings: BlobSettings;
  /** `OA_ARTIFACTS_URL` and `OA_ARTIFACTS_KEY` for it. */
  env: Record<string, string>;
  blobs: Map<string, { bytes: Buffer; etag: string }>;
  seen: Seen[];
  /**
   * Asked for each request; a status answers with that, and nothing is done. `'lost'`: it is done, and the connection
   * ends before the answer. A promise holds the request until then.
   */
  fault: ((seen: Seen) => Fault | Promise<Fault>) | null;
  text(name: string): string | undefined;
  names(prefix?: string): string[];
  stop(): Promise<void>;
}

/** Not a real key: what Azurite's account uses in every installation. */
export const TEST_KEY = 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==';

export async function startBlobServer(options: { container?: string; pageSize?: number } = {}): Promise<BlobServer> {
  const { container = 'site', pageSize = 5_000 } = options;
  const blobs = new Map<string, { bytes: Buffer; etag: string }>();
  const seen: Seen[] = [];
  let count = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const [, account, box, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const one: Seen = { method: req.method!, name: rest.join('/'), headers: req.headers, query: url.searchParams };
    seen.push(one);
    const answer = (status: number, headers: Record<string, string> = {}, body?: Buffer | string): void => void res.writeHead(status, headers).end(body);
    const refuse = (status: number, code: string): void => answer(status, { 'x-ms-error-code': code });
    const fault = await api.fault?.(one);
    if (typeof fault === 'number') return refuse(fault, 'Injected');
    if (fault === 'lost') res.writeHead = (() => res.destroy()) as never;
    if (account !== 'devstoreaccount1' || box !== container) return refuse(404, 'ContainerNotFound');
    if (!one.name) {
      const prefix = url.searchParams.get('prefix') ?? '';
      const from = Number(url.searchParams.get('marker') || 0);
      const names = api.names(prefix);
      const most = Math.min(pageSize, Number(url.searchParams.get('maxresults') || pageSize));
      const xml = `<?xml version="1.0"?><EnumerationResults><Blobs>${names.slice(from, from + most).map((name) => `<Blob><Name>${name.replace(/&/g, '&amp;')}</Name></Blob>`).join('')}</Blobs><NextMarker>${from + most < names.length ? from + most : ''}</NextMarker></EnumerationResults>`;
      return answer(200, { 'content-type': 'application/xml' }, xml);
    }
    const have = blobs.get(one.name);
    if (req.method === 'GET') return have ? answer(200, { etag: have.etag }, have.bytes) : refuse(404, 'BlobNotFound');
    if (req.headers['if-none-match'] === '*' && have) return refuse(409, 'BlobAlreadyExists');
    if (req.headers['if-match'] && req.headers['if-match'] !== have?.etag) return refuse(412, 'ConditionNotMet');
    if (req.method === 'DELETE') {
      if (!blobs.delete(one.name)) return refuse(404, 'BlobNotFound');
      return answer(202);
    }
    if (req.method !== 'PUT' || req.headers['x-ms-blob-type'] !== 'BlockBlob') return refuse(400, 'InvalidInput');
    const etag = `"0x${(++count).toString(16)}"`;
    blobs.set(one.name, { bytes: Buffer.concat(chunks), etag });
    answer(201, { etag });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/devstoreaccount1`;
  const api: BlobServer = {
    settings: { endpoint: at, account: 'devstoreaccount1', container, prefix: '', key: TEST_KEY },
    env: { OA_ARTIFACTS_URL: `${at}/${container}`, OA_ARTIFACTS_KEY: TEST_KEY },
    blobs,
    seen,
    fault: null,
    text: (name) => blobs.get(name)?.bytes.toString('utf8'),
    names: (prefix = '') => [...blobs.keys()].filter((name) => name.startsWith(prefix)).sort(),
    async stop() {
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closed;
    },
  };
  return api;
}
