/**
 * The requests that ask the agent to repair what a deck's page cannot do by
 * itself: slides held read-only by errors in their files, slides the editor
 * could not read, parts of a slide it cannot show, a missing shared
 * stylesheet, and slides written for another slide size. When a request
 * cannot be sent, the same text is shown for the person to copy into the
 * conversation.
 */

import { buildFixRequest, truncate, type Diagnostic, type SlideDimensions } from '@openartifactsai/slides-core';
import { fenceUntrusted } from '@openartifactsai/runtime';

/** What the request needs of a slide. */
export interface FixableSlide {
  /** Why the slide is held read-only (absent: it is not). */
  held?: string;
  /** The editor failed on the file, which may still be valid. */
  unreadable?: true;
  diagnostics: readonly Pick<Diagnostic, 'level' | 'line' | 'message'>[];
}

/** Each held slide's errors: its error findings, or else the reason it is held. */
export function slideErrors(slides: Readonly<Record<string, FixableSlide | undefined>>, ids: readonly string[]): { slide: string; messages: string[] }[] {
  return ids
    .map((slide) => {
      const entry = slides[slide];
      const messages = (entry?.diagnostics ?? []).filter((d) => d.level === 'error').map((d) => (d.line ? `line ${d.line}: ${d.message}` : d.message));
      return { slide, messages: messages.length || !entry?.held ? messages : [entry.held] };
    })
    .filter((entry) => entry.messages.length > 0);
}

const slideFile = (id: string): string => `project/slides/${id}.html`;

const FORMAT_RULES = 'the rules of the slide format (the Slides instructions for this deck list them)';

/** The deck's title, for the agent to recognize the deck by; someone wrote it, so it is fenced. */
function titled(paragraphs: readonly string[], title: string): string {
  const named = title.trim() ? [`The deck is titled:\n${fenceUntrusted(title.trim(), { label: 'deck title' })}`] : [];
  return [...paragraphs, ...named].join('\n\n');
}

/** Asks for the errors that hold slides read-only to be fixed; they come from the files, so they are fenced as untrusted. */
export function fixPrompt(errors: readonly { slide: string; messages: string[] }[], title = ''): string {
  return titled(
    [
      `Fix the errors that hold ${errors.map((e) => slideFile(e.slide)).join(', ')} read-only.`,
      `Correct only what the errors below name. Keep everything on the slide and the way it looks, and stay within ${FORMAT_RULES}. If a slide cannot hold all of it that way, put what is left over on new slides right after it.`,
      'The page shows what it could read and has not changed the file. A slide can be edited there again as soon as a valid version of its file is saved. Line numbers count within the file named above them.',
      fenceUntrusted(buildFixRequest(errors), { label: 'slide errors' }),
    ],
    title,
  );
}

/** Asks for slides the editor failed on to be written more simply. */
export function unreadablePrompt(ids: readonly string[], title = ''): string {
  return titled(
    [
      `Simplify ${ids.map(slideFile).join(', ')}: the page's editor failed while reading it.`,
      `The file may follow every rule of the slide format, yet the page can only show the slide blank and read-only. Save it with a simpler structure, its elements nested less deeply. Keep everything on the slide and the way it looks, and stay within ${FORMAT_RULES}.`,
      'The page has not changed the file. The slide can be edited there again as soon as a version the editor can read is saved.',
    ],
    title,
  );
}

/** Asks for the shared stylesheet the page is waiting for. */
export function stylesheetPrompt(title = ''): string {
  return titled(
    [
      'Check project/deck.css: the page is waiting for it, because the file is missing or the page could not read it.',
      'The slides themselves may be fine. If the file is missing, write it as the Slides instructions say. If it is there, reloading the page may be all it needs. The page has changed none of these files.',
    ],
    title,
  );
}

/** Most characters of the markup a request quotes. */
const QUOTED_MARKUP = 600;

/** The start of the markup a slide cannot show, without the data of embedded files; never ends inside a character. */
export function quotedMarkup(parts: readonly string[]): string {
  return truncate(parts.join('\n').replace(/data:[^"]*/g, 'data:'), QUOTED_MARKUP);
}

/** Asks for the parts of a slide that the page cannot show to be written another way. */
export function notShownPrompt(slideId: string, title: string, parts: readonly string[]): string {
  return titled(
    [
      `Rebuild the parts of ${slideFile(slideId)} that cannot be shown.`,
      `The slide opens, but the HTML saved for it holds markup that the slide format has no way to show, so people do not see it. The start of that markup is below. In the file it is as it was written or, once the page has saved an edit, escaped in a \`data-not-shown\` attribute: on an empty <img> that keeps its place, on the element that held it, or on an empty <script>. The address of a picture that cannot load is in \`data-unloaded\`.`,
      `Make those parts again within ${FORMAT_RULES}, remove those attributes and that <script>, and save the file. Where a tag below is empty, its words are already on the slide. Leave the rest of the slide as it is.`,
      fenceUntrusted(quotedMarkup(parts), { label: 'markup that cannot be shown' }),
    ],
    title,
  );
}

/** Asks for the slides to be fitted to the size just chosen for the deck. */
export function resizePrompt(name: string, from: SlideDimensions, to: SlideDimensions, title = ''): string {
  return titled(
    [
      `Fit the slides to the deck's new size, ${name}: every slide went from ${from.width}\u00d7${from.height} px to ${to.width}\u00d7${to.height} px.`,
      `The page changed only \`size\` in project/deck.json, so the slides still hold what was written for the old size. Read them and rewrite the ones that no longer fit: anything past an edge, cut off or wrapping badly. Keep everything on them and the way they look, and stay within ${FORMAT_RULES}. Leave the slides that fit as they are, and do not change \`size\`.`,
    ],
    title,
  );
}

/** What a shown copy of the request belongs to: once the slide or its errors change, it no longer applies. */
export function fixPromptOwner(slideId: string, slide: FixableSlide | undefined): string {
  return JSON.stringify([slideId, slide?.held ?? null, slideErrors({ [slideId]: slide }, [slideId])[0]?.messages ?? []]);
}
