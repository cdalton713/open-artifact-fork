/**
 * The library page's tokens (`--oa-page-*`, `@openartifactsai/library-page`'s README lists them), light and dark, the
 * same values Open Artifacts Desktop gives its home page. `data-theme` on the root picks the dark ones.
 */

/** Each token's light and dark value. */
export const PAGE_TOKENS: Readonly<Record<string, readonly [light: string, dark: string]>> = Object.freeze({
  '--oa-page-text-primary': ['#1a1a1a', '#ececea'],
  '--oa-page-text-secondary': ['#4a4a4a', '#b8b8b4'],
  '--oa-page-text-tertiary': ['#5c5c5c', '#8f8f8a'],
  '--oa-page-text-caption': ['#8a8a8a', '#6b6b67'],
  '--oa-page-bg': ['#ffffff', '#1c1c1e'],
  '--oa-page-hover-bg': ['#f1f1f1', '#2a2a2c'],
  '--oa-page-accent': ['#2f5fe0', '#5b84f0'],
  '--oa-page-danger': ['#d1373b', '#f06a6e'],
  '--oa-page-success': ['#1f8a4c', '#4cc38a'],
  '--oa-page-warning': ['#b26b00', '#e0a43c'],
  '--oa-page-border-strong': ['#cfcfcf', '#4a4a4c'],
  '--oa-page-border': ['#e2e2e2', '#333335'],
  '--oa-page-border-floating': ['rgba(0,0,0,.14)', 'rgba(255,255,255,.14)'],
  '--oa-page-skeleton-bg': ['#f1f1f1', '#2a2a2c'],
  '--oa-page-focus-ring-width': ['2px', '2px'],
  '--oa-page-focus-ring-color': ['#2f5fe0', '#5b84f0'],
  '--oa-page-top-clearance': ['0px', '0px'],
});

const declare = (which: 0 | 1) =>
  Object.entries(PAGE_TOKENS)
    .map(([name, values]) => `${name}:${values[which]}`)
    .join(';');

/** The tokens and the document around the page, injected before the page's own CSS. */
export const TOKEN_CSS = `
:root{color-scheme:light;${declare(0)}}
:root[data-theme=dark]{color-scheme:dark;${declare(1)}}
html,body,#root{height:100%;margin:0}
body{background:var(--oa-page-bg);color:var(--oa-page-text-primary);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
`;
