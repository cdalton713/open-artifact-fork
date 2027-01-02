/** What runs in the sandboxed page a still is taken of. Each function is sent there as text: none may name anything outside itself. */

/** Without a frame of the browser's for this long, the page's frames are played for it. */
const NO_FRAME_MS = 250;
/** How often they are played then. */
const PLAYED_FRAME_MS = 33;
/** The longest stretch played at once. */
const PLAYED_MS = 1000;
/** The longest a picture waits for the pictures in it. */
const PICTURES_MS = 2000;

/**
 * A browser stops the frames of a page out of sight, and with them all that draws itself frame by frame. Returns what
 * plays every frame due by now: its timers are slow there too.
 */
export function playFramesUnseen(without: number, every: number, most: number): () => void {
  const ask = window.requestAnimationFrame.bind(window);
  const due = new Map<number, FrameRequestCallback>();
  let lastId = 0;
  let told = 0;
  let asked: number | null = null;
  const play = (time: number): void => {
    told = time > told ? time : Math.max(told, performance.now());
    for (const id of [...due.keys()]) {
      const draw = due.get(id);
      due.delete(id);
      try {
        draw?.(told);
      } catch (error) {
        reportError(error);
      }
    }
  };
  window.requestAnimationFrame = (draw) => {
    due.set(++lastId, draw);
    if (asked === null) {
      asked = performance.now();
      ask((time) => {
        asked = null;
        play(time);
      });
    }
    return lastId;
  };
  window.cancelAnimationFrame = (id) => {
    due.delete(id);
  };
  const catchUp = (): void => {
    const now = performance.now();
    if (asked === null || now - asked < without) return;
    for (let at = Math.max(asked, told, now - most) + every; at <= now && due.size > 0; at += every) play(at);
  };
  setInterval(catchUp, every);
  return catchUp;
}

/** Writes what the fields of a page hold now into a copy of it: a copy only has what their markup says. */
export function copyFields(page: ParentNode, copy: ParentNode): void {
  const fields = 'input,textarea,option';
  const copies = copy.querySelectorAll(fields);
  page.querySelectorAll<HTMLInputElement & HTMLOptionElement>(fields).forEach((field, i) => {
    const shown = copies[i];
    if (!shown) return;
    if (field.localName === 'option') shown.toggleAttribute('selected', field.selected);
    else if (field.localName === 'textarea') shown.textContent = field.value;
    else if (field.type === 'checkbox' || field.type === 'radio') shown.toggleAttribute('checked', field.checked);
    else if (field.value !== field.defaultValue) shown.setAttribute('value', field.value);
  });
}

/** Until every picture of the page is there and decoded, those put in meanwhile too, or `limit` has passed. */
export async function picturesDecoded(page: ParentNode, limit: number): Promise<void> {
  const known = new Set<HTMLImageElement>();
  let late = false;
  const over = new Promise<void>((resolve) => {
    setTimeout(() => {
      late = true;
      resolve();
    }, limit);
  });
  while (!late) {
    const more = Array.from(page.querySelectorAll('img')).filter((picture) => !known.has(picture));
    if (more.length === 0) return;
    const decoded = more.map(async (picture) => {
      known.add(picture);
      if (picture.loading === 'lazy') picture.loading = 'eager';
      if (!picture.complete) {
        await new Promise((resolve) => {
          picture.addEventListener('load', resolve, { once: true });
          picture.addEventListener('error', resolve, { once: true });
        });
      }
      await picture.decode().catch(() => undefined);
    });
    await Promise.race([Promise.all(decoded), over]);
  }
}

/** Animations are over: a copy of a page would run them from the start. */
const AT_REST_STYLE = '*,::before,::after{animation-delay:-999999s!important;animation-iteration-count:1!important}';

/** Takes a picture of the page each time the editor asks, `true` for one at rest. Only a raster image crosses back into the editor. */
function answerWithPictures(playFrames: () => void, writeFields: typeof copyFields, pictures: typeof picturesDecoded, limit: number, restStyle: string): void {
  // Not a timer: those are slow in a page just opened, and in a tab out of sight.
  const nextTask = (): Promise<unknown> => new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = resolve;
    port2.postMessage(null);
  });
  const draw = async (atRest: boolean): Promise<Blob | null> => {
    playFrames();
    await document.fonts.ready;
    await pictures(document, limit);
    const body = document.querySelector('body')!;
    const copy = document.documentElement.cloneNode(true) as HTMLElement;
    writeFields(document, copy);
    for (const [i, canvas] of Array.from(copy.querySelectorAll('canvas')).entries()) {
      const picture = document.createElement('img');
      picture.src = document.querySelectorAll('canvas')[i]!.toDataURL();
      for (const attr of canvas.attributes) picture.setAttribute(attr.name, attr.value);
      canvas.replaceWith(picture);
    }
    copy.querySelectorAll('script,meta,iframe,link,object').forEach((el) => el.remove());
    copy.querySelectorAll('img').forEach((picture) => picture.setAttribute('decoding', 'sync'));
    if (atRest) copy.append(Object.assign(document.createElement('style'), { textContent: restStyle }));
    const width = innerWidth;
    const height = innerHeight;
    copy.style.width = width + 'px';
    copy.style.height = height + 'px';
    // Body backgrounds normally paint the viewport, including when the body is empty.
    const bodyColor = getComputedStyle(body).backgroundColor;
    const html = new XMLSerializer().serializeToString(copy);
    // The page's own styles reach what it is wrapped in.
    const seen = 'style="display:block!important;visibility:visible!important;opacity:1!important;transform:none!important"';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" ${seen} width="${width}" height="${height}"><foreignObject ${seen} width="100%" height="100%">${html}</foreignObject></svg>`;
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await image.decode();
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2560 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d')!;
    const paint = (): void => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (getComputedStyle(document.documentElement).backgroundColor === 'rgba(0, 0, 0, 0)') {
        ctx.fillStyle = bodyColor;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    };
    // The first drawing may come before the pictures in the image are decoded.
    paint();
    await nextTask();
    paint();
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  };
  window.addEventListener('message', (event) => {
    const port = event.ports[0];
    if (event.source !== parent || !port || event.data !== 'capture') return;
    event.stopImmediatePropagation();
    port.onmessage = ({ data }) => {
      void draw(data === true).catch(() => null).then((picture) => port.postMessage(picture));
    };
  });
}

/** The scripts of a page a still is taken of. They run before its own. */
export function stillScripts(): string {
  const playFrames = `(${playFramesUnseen.toString()})(${NO_FRAME_MS},${PLAYED_FRAME_MS},${PLAYED_MS})`;
  return `<script>(${answerWithPictures.toString()})(${playFrames},${copyFields.toString()},${picturesDecoded.toString()},${PICTURES_MS},${JSON.stringify(AT_REST_STYLE)})<\/script>`;
}
