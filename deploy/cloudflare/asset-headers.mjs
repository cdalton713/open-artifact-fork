/**
 * Builds `dist/assets/_headers` for Cloudflare Workers Static Assets:
 *
 * - every file under `/_open-artifacts/*` carries `nosniff` and `Origin-Agent-Cluster: ?1`;
 * - hashed Shell, home, frame client and built-in editor bundles are cached for a year (`immutable`);
 * - any non-hashed file inside an editor's `assets/` folder (such as `sheets/assets/chart-frame.txt`) detaches the
 *   wildcard `Cache-Control` rule and stays `no-cache` so updates take effect immediately.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Matches Vite's 8-char hashes and 12-hex content hashes (mirrors `packages/type-server/src/http.ts`). */
export const isHashedAssetName = (name) => /-(?:[A-Za-z0-9_-]{8}|[0-9a-f]{12})\.[A-Za-z0-9]+$/.test(name);

function unhashedUnder(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...unhashedUnder(join(dir, entry.name), rel));
    else if (entry.isFile() && !isHashedAssetName(entry.name)) out.push(rel);
  }
  return out;
}

/** Generates the `_headers` file text for `editorsDir` (`dist/server/editors`). */
export function cloudflareAssetHeaders(editorsDir) {
  const lines = [
    '/_open-artifacts/*',
    '  X-Content-Type-Options: nosniff',
    '  Origin-Agent-Cluster: ?1',
    '/_open-artifacts/shell/assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '/_open-artifacts/home/assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '/_open-artifacts/frame/*',
    '  Cache-Control: public, max-age=31536000, immutable',
  ];
  if (existsSync(editorsDir)) {
    const editors = readdirSync(editorsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
    for (const editor of editors) {
      const assetsDir = join(editorsDir, editor, 'assets');
      if (!existsSync(assetsDir)) continue;
      lines.push(`/_open-artifacts/editors/${editor}/assets/*`, '  Cache-Control: public, max-age=31536000, immutable');
      for (const rel of unhashedUnder(assetsDir)) {
        lines.push(`/_open-artifacts/editors/${editor}/assets/${rel}`, '  ! Cache-Control', '  Cache-Control: no-cache');
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}
