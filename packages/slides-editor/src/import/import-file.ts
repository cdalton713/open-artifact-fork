/**
 * High-level orchestration for importing a `.pptx` or `.pdf` file into the
 * open deck: reading/parsing, uploading media blobs, writing `project/sound/*`,
 * `project/slides/*.html`, and `project/deck.json`, and resuming interrupted
 * imports.
 */

import {
  DECK_PATH,
  SOUND_DIR,
  serializeSlide,
  slideIdFromPath,
  slidePath,
  type SlideNode,
} from '@openartifactsai/slides-core';
import { isArtifactError } from '@openartifactsai/runtime';
import { applyRemote, flush } from '../services/sync.ts';
import { fileMark, importBatches, planImport } from './import-plan.ts';
import type { ImportStage } from './import-progress.ts';
import { storeBatch, withRetries, type ImportTarget, type Retrying } from './import-store.ts';
import { importSummary } from './import-summary.ts';
import { soundEnding, soundKeeper } from './sound-files.ts';
import { session, type Session } from '../services/session.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { parsePdfFile } from './pdf-import.ts';
import { parsePptxFile } from './pptx-import.ts';
import { DeckImportError, pageNames, type ImportedAsset } from './import-model.ts';

export interface ImportOutcome {
  slideCount: number;
  notes: string[];
}

export function isKeynoteFile(file: File): boolean {
  return /\.key$/i.test(file.name);
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function safeSoundName({ name, mime }: ImportedAsset, idx: number): string {
  const base = name
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || `sound-${idx}`}.${soundEnding(mime)}`;
}

const retrying: Retrying = {
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  stopped: () => useDeck.getState().readOnly,
};

async function storeAsset(
  host: Session, asset: ImportedAsset, mark: string, existing: ReadonlySet<string>, keepSound: ReturnType<typeof soundKeeper>,
): Promise<string | null> {
  if (asset.kind === 'sound') {
    const number = Number(asset.token.replace(/\D/g, ''));
    const path = `${SOUND_DIR}${mark.slice(0, 12)}-${number}-${safeSoundName(asset, number)}`;
    if (existing.has(path)) return path;
    const sound = await keepSound(asset.bytes, asset.mime);
    if (!sound) return null;
    const content = toBase64(sound);
    return withRetries(async () => {
      try {
        await host.artifact.publish({ [path]: { content, encoding: 'base64', ifMatch: null } });
      } catch (error) {
        // The path names the file and the sound in it, so one that is there is this one.
        if (!isArtifactError(error, 'conflict')) throw error;
      }
      return path;
    }, retrying);
  }
  const { assets } = host;
  if (!assets) return null;
  const blob = new Blob([Uint8Array.from(asset.bytes)], { type: asset.mime });
  return withRetries(async () => (await assets.upload(blob, { name: asset.name })).url, retrying);
}

function resolveMedia(node: SlideNode, urls: ReadonlyMap<string, string>): SlideNode[] {
  if (node.kind === 'image') {
    const { video, ...picture } = node;
    const src = node.src && urls.get(node.src);
    if (!src) return [];
    const media = video?.src && urls.get(video.src);
    return [{ ...picture, src, ...(media ? { video: { ...video, src: media } } : {}) }];
  }
  if (node.kind === 'box') {
    return [{ ...node, children: node.children.flatMap(c => resolveMedia(c, urls)) }];
  }
  return [node];
}

export async function runDeckImport(
  file: File,
  onProgress: (stage: ImportStage) => void,
  options: { resume?: boolean } = {},
): Promise<ImportOutcome> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.ppt')) throw new DeckImportError('old');
  if (!lower.endsWith('.pptx') && !lower.endsWith('.pdf')) {
    throw new DeckImportError('damaged');
  }

  onProgress({ phase: 'reading' });
  const buffer = await file.arrayBuffer();
  const mark = await fileMark(buffer);
  const resume = options.resume === true;
  if (resume && useDeck.getState().index.importing?.mark !== mark) throw new DeckImportError('other-file');
  const kind = lower.endsWith('.pdf') ? 'pdf' : 'pptx';
  const parse = kind === 'pdf' ? parsePdfFile : parsePptxFile;
  const nameOf = pageNames(mark, useDeck.getState().index.order);
  const parsed = await parse(new Uint8Array(buffer), file.name, nameOf);
  const host = session();
  await flush();
  const listing = await host.artifact.list();
  const existing = new Set(Object.keys(listing));
  if (!resume && [...existing].some(path => slideIdFromPath(path))) throw new Error('This deck already contains slides.');
  const state = useDeck.getState();
  const plan = planImport(state.index, parsed, mark, existing, resume, nameOf);
  // Schedule each asset with the first unsaved page that uses it. Later
  // uploads may fail, but completed batches can already be reopened.
  const pending = new Map(parsed.assets.map(asset => [asset.token, asset]));
  const encoder = new TextEncoder();
  let total = 0;
  const files = plan.pages.map(page => {
    const uploads: ImportedAsset[] = [];
    const take = (token?: string): void => {
      const asset = token && pending.get(token);
      if (!asset) return;
      uploads.push(asset);
      pending.delete(asset.token);
      total++;
    };
    const collect = (node: SlideNode): void => {
      if (node.kind === 'box') node.children.forEach(collect);
      if (node.kind === 'image') {
        take(node.src);
        take(node.video?.src);
      }
    };
    page.slide.children.forEach(collect);
    return { ...page, uploads, bytes: encoder.encode(serializeSlide(page.slide, { file: true })).length };
  });
  const batches = importBatches(files);
  if (!batches.length) batches.push([]);
  const urls = new Map<string, string>();
  const numbers = new Map(parsed.slides.map((_, i) => [slidePath(nameOf(i + 1)), i + 1]));
  const alreadyThere: number[] = [];
  let done = 0;
  let uploadFailures = 0;
  let soundLost = false;
  const keepSound = soundKeeper();
  let remaining = plan.count;
  const started = state.index.importing?.at ?? new Date().toISOString();
  for (const [i, group] of batches.entries()) {
    for (const asset of group.flatMap(entry => entry.uploads)) {
      onProgress({ phase: 'uploading', done: ++done, total });
      try {
        const url = await storeAsset(host, asset, mark, existing, keepSound);
        if (!url) throw new Error('There is nowhere to upload to.');
        urls.set(asset.token, url);
      } catch (error) {
        // A PDF page is nothing but its picture.
        if (kind === 'pdf') throw error;
        if (asset.kind === 'sound') soundLost = true;
        else uploadFailures++;
      }
    }
    onProgress({ phase: 'saving' });
    remaining -= group.filter(entry => !entry.layout).length;
    const first = !resume && i === 0;
    const target: ImportTarget = {
      first,
      settle: flush,
      list: () => host.artifact.list(),
      publish: batch => host.artifact.publish(batch),
      outline() {
        const current = useDeck.getState();
        const changed = first ? Object.keys(current.slides).length > 0 : current.index.importing?.mark !== mark;
        if (current.readOnly || changed) throw new Error('The deck changed during import.');
        const index = { ...(first ? planImport(current.index, parsed, mark, existing, false, nameOf).index : current.index) };
        if (i === batches.length - 1) delete index.importing;
        else {
          index.importing = {
            mark, last: nameOf(parsed.slides.length), kind, total: parsed.slides.length,
            done: parsed.slides.length - remaining, at: started,
          };
        }
        return { index, hash: current.indexHash };
      },
      readOutline: hash => applyRemote({ [DECK_PATH]: hash }),
    };
    const pages = group.map(({ path, slide }) => ({
      path, content: serializeSlide({ ...slide, children: slide.children.flatMap(node => resolveMedia(node, urls)) }, { file: true }),
    }));
    const stored = await storeBatch(target, pages, retrying);
    alreadyThere.push(...stored.alreadyThere.flatMap(path => numbers.get(path) ?? []));
    await applyRemote(stored.hashes, { contents: stored.contents });
    if (first && plan.index.order[0]) useView.getState().showSlide(plan.index.order[0]);
  }

  const { index, save } = useDeck.getState();
  if (plan.index.title !== state.index.title && save !== 'offline') useDeck.setState({ title: index.title });
  return {
    slideCount: plan.count,
    notes: importSummary({ notes: parsed.notes, layoutsOmitted: plan.layoutsOmitted, uploadFailures, soundLost, alreadyThere }),
  };
}
