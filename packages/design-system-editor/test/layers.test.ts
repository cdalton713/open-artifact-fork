import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path/posix';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';

const src = fileURLToPath(new URL('../src/', import.meta.url)).replaceAll('\\', '/');

/** The stores, and what reaches the page or its host. Every other `.ts` file holds rules: they run anywhere, and
 * their tests call them with plain values. */
const withEffects = new Set([
  'agent/activity.ts', 'agent/agent.ts',
  'app/view.ts',
  'collab/collab.ts', 'collab/presence.ts',
  'comments/annotate.ts', 'comments/comments.ts',
  'files/downloads.ts', 'files/file-source.ts',
  'history/announce.ts', 'history/history.ts',
  'host/session.ts', 'host/shell.ts',
  'model/edit.ts', 'model/model.ts',
  'navigation/keys.ts', 'navigation/regions.ts',
  'own-pages/own-pages.ts',
  'preview/print.ts',
  'sections/row-menu.ts',
  'sync/files.ts', 'sync/recovery.ts', 'sync/sync.ts', 'sync/transfer.ts',
  'tokens/token-actions.ts',
  'typography/fonts.ts',
]);
const pageOnly = new Set(['react', 'react-dom', 'react-dom/client', 'zustand', '@openartifactsai/ui']);

/** What a module loads when it runs; `import type` loads nothing. */
function loads(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(src, file), 'utf8'), ts.ScriptTarget.Latest);
  return source.statements.flatMap((node) => {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return [];
    if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) return [];
    if (ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly) return [];
    return [node.moduleSpecifier.text];
  });
}

const rules = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => file.endsWith('.ts') && !withEffects.has(file));

it('keeps the rules free of React, the stores and the host', () => {
  const wrong = rules.flatMap((file) => loads(file).flatMap((name) => {
    const target = name.startsWith('.') ? normalize(join(dirname(file), name)) : name;
    return pageOnly.has(target) || withEffects.has(target) || target.endsWith('.tsx') ? [`${file} loads ${target}`] : [];
  }));
  assert.deepEqual(wrong, []);
});

it('lists only files that exist', () => {
  const there = new Set(readdirSync(src, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/')));
  assert.deepEqual([...withEffects].filter((file) => !there.has(file)), []);
});
