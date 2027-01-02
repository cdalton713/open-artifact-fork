import type { ReactNode } from 'react';
// The window's own glyphs (the design's). The type icons and the library icon are the page package's.
const glyph = (size: number) => ({ width: size, height: size, display: 'block', flex: 'none' });

export const SidebarIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" style={glyph(17)}>
    <rect x="3" y="4.5" width="14" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.4" />
    <path d="M7.5 4.5v11" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

export const BackIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" style={glyph(14)}>
    <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ForwardIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" style={glyph(14)}>
    <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const PlusIcon = ({ size = 16 }) => (
  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" style={glyph(size)}>
    <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const SearchIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" style={glyph(16)}>
    <circle cx="9" cy="9" r="5.2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M13 13l3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const ChevronIcon = ({ open }: { open?: boolean }) => (
  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" style={{ ...glyph(11), transform: open ? 'none' : 'rotate(-90deg)' }}>
    <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const CloseIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" style={glyph(9)}>
    <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const SettingsIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" style={glyph(16)}>
    <path d="M3 6h8M15.5 6H17M3 14h1.5M9 14h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="13.2" cy="6" r="2" stroke="currentColor" strokeWidth="1.5" />
    <circle cx="6.8" cy="14" r="2" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

/** This app's sections in the settings view, drawn as the page draws its own (16×16, a 1.3 stroke, round ends). */
const sectionGlyph = (children: ReactNode) => (
  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" style={glyph(16)}>
    {children}
  </svg>
);

/** General (this app's look and language): a screen, not the sidebar's Settings sliders. */
export const GeneralIcon = () =>
  sectionGlyph(
    <>
      <rect x="2" y="3" width="12" height="8.5" rx="1.5" />
      <path d="M6 13.5h4M8 11.5v2" />
    </>,
  );

export const FolderIcon = () => sectionGlyph(<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7.5Z" />);

export const ServiceIcon = () =>
  sectionGlyph(
    <>
      <rect x="2.5" y="3" width="11" height="4.25" rx="1.25" />
      <rect x="2.5" y="8.75" width="11" height="4.25" rx="1.25" />
      <path d="M5 5.1h.01M5 10.9h.01" strokeWidth="1.8" />
    </>,
  );

/** Agent plugins: a plug. */
export const AgentsIcon = () =>
  sectionGlyph(
    <>
      <path d="M6 2.5v3M10 2.5v3" />
      <path d="M4.5 5.5h7v2.25a3.5 3.5 0 0 1-7 0V5.5Z" />
      <path d="M8 11.25v2.25" />
    </>,
  );

/** Templates: a 2×2 grid of tiles. */
export const TemplatesIcon = () =>
  sectionGlyph(
    <>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </>,
  );

export const AdvancedIcon = () => sectionGlyph(<path d="M5.5 4.5 2.5 8l3 3.5M10.5 4.5l3 3.5-3 3.5" />);

/** Import from link in the tab bar's + menu: a link, drawn as the page draws its own. */
export const LinkIcon = () =>
  sectionGlyph(<path d="M6.75 9.25a2.5 2.5 0 0 0 3.54 0l2.25-2.25a2.5 2.5 0 0 0-3.54-3.54l-.75.75M9.25 6.75a2.5 2.5 0 0 0-3.54 0L3.46 9a2.5 2.5 0 0 0 3.54 3.54l.75-.75" />);

/** A tab on its site's page: waves from a point, as the library page draws "Live editing". */
export const LiveIcon = () =>
  sectionGlyph(<><circle cx="8" cy="8" r="1.25" /><path d="M5.35 10.65a3.75 3.75 0 0 1 0-5.3M10.65 5.35a3.75 3.75 0 0 1 0 5.3M3.4 12.6a6.5 6.5 0 0 1 0-9.2M12.6 3.4a6.5 6.5 0 0 1 0 9.2" /></>);
