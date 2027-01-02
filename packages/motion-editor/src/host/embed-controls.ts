import { create } from 'zustand';
import type { ShellConnection } from '@openartifactsai/runtime';

export interface FooterOffer {
  open: string;
  title: string;
  share?: string;
  height: number;
}

export function footerFrom(input: unknown): FooterOffer | null {
  if (!input || typeof input !== 'object') return null;
  if (!('open' in input) || typeof input.open !== 'string' || !input.open.trim()) return null;
  if (!('height' in input) || typeof input.height !== 'number' || !Number.isFinite(input.height) || input.height <= 0) return null;
  const title = 'title' in input && typeof input.title === 'string' ? input.title : '';
  const share = 'share' in input && typeof input.share === 'string' ? input.share : undefined;
  return { open: input.open, title, height: input.height, ...(share && { share }) };
}

interface Access {
  offer: FooterOffer | null;
  alongside: boolean;
  request(action: 'open' | 'share'): void;
}

export const useEmbedAccess = create<Access>(() => ({ offer: null, alongside: false, request() {} }));

/** Expansion changes who sizes the player, never its editing permissions. */
export function watchPreview(shell: ShellConnection, fit: () => void) {
  const html = document.documentElement;
  const original = html.dataset.embedSize;
  const emit = (data: unknown) => shell.embedEmit?.(data);
  let cancel: (() => void) | undefined;
  let offer: FooterOffer | null = null;
  const layout = () => {
    const alongside = !!offer && !offer.share && window.matchMedia('(min-width: 32rem)').matches;
    if (offer !== useEmbedAccess.getState().offer || alongside !== useEmbedAccess.getState().alongside) {
      useEmbedAccess.setState({ offer, alongside, request: (action) => emit({ footer: action }) });
    }
  };
  const read = (input: unknown) => {
    if (!input || typeof input !== 'object') return;
    if ('footer' in input) {
      offer = footerFrom(input.footer);
      layout();
      fit();
    }
    if (!('expanded' in input) || typeof input.expanded !== 'boolean') return;
    const expanded = input.expanded;
    cancel?.();
    const apply = () => {
      cancel?.();
      html.dataset.embedSize = expanded ? 'full' : 'small';
      fit();
      emit({ expanded });
    };
    if (!expanded || html.dataset.embedSize === 'full' || ('animate' in input && input.animate === false) ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      apply();
      return;
    }
    const width = 'width' in input ? Number(input.width) : NaN;
    let timer = setTimeout(apply, 1000);
    const settle = () => {
      if (Math.abs(innerWidth - width) > 2) return;
      window.removeEventListener('resize', settle);
      clearTimeout(timer);
      timer = setTimeout(apply, 1000);
    };
    window.addEventListener('resize', settle);
    cancel = () => {
      window.removeEventListener('resize', settle);
      clearTimeout(timer);
      cancel = undefined;
    };
    settle();
  };
  window.addEventListener('resize', layout);
  return {
    read,
    stop() {
      cancel?.();
      window.removeEventListener('resize', layout);
      useEmbedAccess.setState(useEmbedAccess.getInitialState(), true);
      if (original === undefined) delete html.dataset.embedSize;
      else html.dataset.embedSize = original;
    },
  };
}
