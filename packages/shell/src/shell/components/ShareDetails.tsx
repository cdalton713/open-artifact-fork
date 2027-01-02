/**
 * The Share dialog's Settings page, as far as the artifact itself goes (its card: the thumbnail, the title, edited in
 * its place, and whose it is), and the page behind it that makes the thumbnail: from a picture of the current view or
 * from an image uploaded, dropped or pasted (moved in its frame by dragging or with the arrow keys), or the captured
 * one again with Use original.
 */

import { Camera, Image as ImageIcon, LoaderCircle, RotateCcw, Upload } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton, TextInput, cn, errorToast, toast } from '@openartifactsai/ui';
import { api } from '../../lib/api.ts';
import { mayEdit } from '../../lib/cloud.ts';
import { t } from '../../lib/i18n.ts';
import {
  CENTER,
  PICTURE_TYPES,
  arrowMove,
  canReposition,
  moveFocus,
  pictureOf,
  placementStyle,
  refusedFile,
  sameFocus,
  spare,
  type Focus,
  type Size,
} from '../../lib/thumbnail-picture.ts';
import { saveDetails } from '../actions.ts';
import { frameSize } from '../bridge.ts';
import { detailsRights, hostViewPicture, useDetailsHost, type DetailsRights, type DetailsShown } from '../details-host.ts';
import { useCloud, useRole, useTitle } from '../hooks.ts';
import { actionOf, pageAddress } from '../model.ts';
import { useBoot, useShell } from '../store.ts';
import { PanelBody, PanelHeader } from './share/PanelRows.tsx';
import { PanelButton } from './share/parts.tsx';

/** The longest title the Library keeps. */
const TITLE_MAX = 200;

/** What the person may change of the details ({@link detailsRights}), or `null` when they may not change the details at all. */
export function useDetailsRights(): DetailsRights | null {
  const boot = useBoot();
  const role = useRole();
  const cloud = !!useCloud();
  const docRenames = useShell((state) => !!actionOf(state.report, 'rename_doc'));
  const host = useDetailsHost((state) => state.host);
  return detailsRights({ typeServer: !!boot.typeServer, mayEdit: mayEdit(role), cloud, docs: boot.type === 'docs', docRenames, host });
}

/** The thumbnail shown now, and whether it was picked: the Library's, or on a type server's own Shell the page's. */
function useThumbnail(): DetailsShown {
  const hosted = !!useBoot().typeServer;
  const thumbnail = useShell((state) => state.artifact?.thumbnail ?? null);
  const picked = useShell((state) => !!state.artifact?.thumbnailPicked);
  const hostThumbnail = useDetailsHost((state) => state.thumbnail);
  const hostPicked = useDetailsHost((state) => state.thumbnailPicked);
  return hosted ? { thumbnail: hostThumbnail, thumbnailPicked: hostPicked } : { thumbnail, thumbnailPicked: picked };
}

/** A thumbnail's box, in the thumbnail's shape: the picture, a note in its place, or an image sign. */
function PictureBox({ src, note, dim, busy, over, className, children }: { src: string | null; note?: string; dim?: boolean; busy?: boolean; over?: boolean; className?: string; children?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span className={cn('relative block aspect-[1200/630] shrink-0 overflow-hidden bg-surface-2 text-fg-muted', className)}>
      {children ??
        (src && !failed ? (
          <img src={src} alt="" draggable={false} onError={() => setFailed(true)} className={cn('absolute inset-0 size-full object-cover', dim && 'opacity-40')} />
        ) : note ? (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-4 text-center text-note">
            <ImageIcon aria-hidden className="size-5" />
            {note}
          </span>
        ) : (
          <span className="absolute inset-0 grid place-items-center">
            <ImageIcon className="size-5" />
          </span>
        ))}
      {busy ? (
        <span className="pointer-events-none absolute inset-0 grid place-items-center text-fg">
          <LoaderCircle className="size-5 animate-spin" />
        </span>
      ) : null}
      <span aria-hidden className={cn('pointer-events-none absolute inset-0 rounded-[inherit] border', over ? 'border-2 border-accent' : 'border-line')} />
    </span>
  );
}

/** Whose artifact it is: the site's owner, or this computer's account. */
function useOwnerName(): string {
  const boot = useBoot();
  const cloud = useShell((state) => state.share.view?.cloud?.owner?.name);
  return (boot.cloud ? cloud : boot.userName) ?? '';
}

/**
 * The artifact's card on the Settings page. `saved`: called once a new title was saved. Escape while the title is
 * edited ends the edit (SharePanel.tsx, which has the dialog's Escape).
 */
export function DetailsCard({ rights, onSaved }: { rights: DetailsRights; onSaved: () => void }) {
  const current = useTitle();
  const owner = useOwnerName();
  const { thumbnail } = useThumbnail();
  const edit = useShell((state) => state.titleEdit);
  const setEdit = useShell((state) => state.setTitleEdit);
  const [problem, setProblem] = useState('');
  const card = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const ids = { title: useId(), problem: useId() };
  const editing = edit !== null && rights.title;
  const title = edit?.text ?? current;
  const empty = title.trim() === '';
  const wrong = empty ? t('detailsNoTitle') : problem;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The field has the keyboard when the edit starts, and Edit when it ends, unless the person is elsewhere by then.
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (editing === wasEditing.current) return;
    wasEditing.current = editing;
    if (editing) {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
      return;
    }
    setProblem('');
    const active = document.activeElement;
    if (active === null || active === document.body || card.current?.contains(active)) card.current?.querySelector<HTMLElement>('[data-details-rename]')?.focus({ preventScroll: true });
  }, [editing]);

  const save = async (): Promise<void> => {
    const words = edit?.text?.trim();
    if (words === undefined || words === current) return setEdit(null);
    setProblem('');
    setEdit({ text: title, saving: true });
    const ok = await saveDetails({ title: words }, (said) => (mounted.current ? setProblem(said) : errorToast(said)));
    // Typed again, or another artifact's by now: not this save's to end.
    const now = useShell.getState().titleEdit;
    if (!now?.saving) return;
    setEdit(ok ? null : { ...now, saving: false });
    if (ok && mounted.current) onSaved();
  };

  return (
    <form
      ref={card}
      data-details-form=""
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (empty) field.current?.focus();
        else if (!edit?.saving) void save();
      }}
    >
      <div className="relative">
        <PictureBox src={thumbnail} className="w-full rounded-xl" />
        {rights.thumbnail ? (
          <span className="absolute bottom-1.5 end-1.5 flex rounded-control bg-surface shadow-popup">
            <IconButton size="sm" label={t('detailsEditThumbnail')} icon={<ImageIcon className="size-4 text-fg" />} data-share-step="thumbnail" onClick={() => useShell.getState().setSharePage('thumbnail')} />
          </span>
        ) : null}
      </div>
      {editing ? (
        <>
          <div>
            <label htmlFor={ids.title} className="mb-1.5 block text-note font-medium">
              {t('title')}
            </label>
            <TextInput
              ref={field}
              id={ids.title}
              data-details-title=""
              value={title}
              maxLength={TITLE_MAX}
              readOnly={edit.saving}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={!!wrong || undefined}
              aria-describedby={wrong ? ids.problem : undefined}
              className={cn('text-sm!', wrong && 'border-danger')}
              onChange={(event) => {
                setProblem('');
                setEdit({ text: event.target.value, saving: false });
              }}
            />
            {wrong ? (
              <div id={ids.problem} role="alert" className="mt-1.5 text-note text-danger">
                {wrong}
              </div>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <PanelButton variant="soft" disabled={edit.saving} onClick={() => setEdit(null)}>
              {t('cancel')}
            </PanelButton>
            <PanelButton data-details-save="" type="submit" variant="primary" aria-busy={edit.saving || undefined}>
              {edit.saving ? t('saving') : t('save')}
            </PanelButton>
          </div>
        </>
      ) : (
        <div className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span dir="auto" data-details-shown="" className="truncate font-medium">
              {current}
            </span>
            {owner ? (
              <span dir="auto" className="truncate text-note text-fg-muted">
                {owner}
              </span>
            ) : null}
          </div>
          {rights.title ? (
            <PanelButton variant="soft" data-details-rename="" aria-label={t('detailsEdit')} onClick={() => setEdit({ text: null, saving: false })}>
              {t('detailsRename')}
            </PanelButton>
          ) : null}
        </div>
      )}
    </form>
  );
}

/** An image the person gave, moved in the thumbnail's frame by dragging it or with the arrow keys. */
function Reposition({ source, focus, disabled, dim, onFocus }: { source: Blob; focus: Focus; disabled: boolean; dim: boolean; onFocus(next: Focus): void }) {
  const how = useId();
  const [address, setAddress] = useState<string | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [moving, setMoving] = useState<Focus | null>(null);
  const drag = useRef<{ pointer: number; x: number; y: number; width: number; height: number; from: Focus; to: Focus } | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(source);
    setAddress(url);
    setSize(null);
    return () => URL.revokeObjectURL(url);
  }, [source]);
  const shown = moving ?? focus;
  const end = (pointer: number, keep: boolean): void => {
    const at = drag.current;
    if (at?.pointer !== pointer) return;
    drag.current = null;
    setMoving(null);
    if (keep && !sameFocus(at.to, at.from)) onFocus(at.to);
  };
  return (
    <>
      {address ? (
        <img
          src={address}
          alt=""
          dir="ltr"
          draggable={false}
          onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          className={cn('pointer-events-none absolute max-w-none', size ? 'bg-white' : 'inset-0 size-full object-cover', dim && 'opacity-40')}
          style={size ? placementStyle(size, shown) : undefined}
        />
      ) : null}
      {size && canReposition(size) ? (
        <button
          type="button"
          data-thumbnail-crop=""
          aria-label={t('detailsCrop')}
          aria-describedby={how}
          aria-disabled={disabled || undefined}
          className={cn(
            'absolute inset-0 select-none rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
            spare(size).x > 0 ? 'touch-pan-y' : 'touch-pan-x',
            !disabled && (moving ? 'cursor-grabbing' : 'cursor-grab'),
          )}
          onPointerDown={(event) => {
            const held = drag.current?.pointer;
            if (disabled || event.button !== 0 || (held !== undefined && held !== event.pointerId)) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            event.currentTarget.focus({ preventScroll: true });
            const box = event.currentTarget.getBoundingClientRect();
            drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, width: box.width, height: box.height, from: focus, to: focus };
            setMoving(focus);
          }}
          onPointerMove={(event) => {
            const at = drag.current;
            if (at?.pointer !== event.pointerId) return;
            if (!(event.buttons & 1)) return end(event.pointerId, true);
            at.to = moveFocus(at.from, size, (event.clientX - at.x) / at.width, (event.clientY - at.y) / at.height);
            setMoving(at.to);
          }}
          onPointerUp={(event) => end(event.pointerId, true)}
          onPointerCancel={(event) => end(event.pointerId, false)}
          onLostPointerCapture={(event) => end(event.pointerId, true)}
          onKeyDown={(event) => {
            const step = arrowMove(event.key, event.shiftKey);
            if (!step || event.ctrlKey || event.metaKey || event.altKey) return;
            const next = moveFocus(focus, size, step[0], step[1]);
            if (disabled || drag.current || sameFocus(next, focus)) return;
            event.preventDefault();
            onFocus(next);
          }}
        >
          <span id={how} hidden>
            {t('detailsCropHow')}
          </span>
        </button>
      ) : null}
    </>
  );
}

/** A new thumbnail not saved yet: the picture (`''`: the captured one again), and the image it is cut from, if given. */
interface Staged {
  picture: string;
  source?: Blob;
  focus?: Focus;
}

/** The view's size for a picture of it: the page frame's, within what the Library takes. */
function viewSize(): Size | null {
  const size = frameSize();
  if (!size || size.width <= 0 || size.height <= 0) return null;
  const within = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, Math.round(value)));
  return { width: within(size.width, 320, 3840), height: within(size.height, 240, 2160) };
}

/**
 * The page that makes the thumbnail. `onBack` is absent when it was opened by itself; `onDone` is called once the new
 * one is saved or the person cancels.
 */
export function ThumbnailPage({ rights, onBack, onDone }: { rights: DetailsRights; onBack?: (() => void) | undefined; onDone: () => void }) {
  const boot = useBoot();
  const { thumbnail, thumbnailPicked: picked } = useThumbnail();
  const [staged, setStaged] = useState<Staged | undefined>();
  const [busy, setBusy] = useState<'view' | 'file' | undefined>();
  const [saving, setSaving] = useState(false);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const how = useId();
  const locked = saving || busy !== undefined;
  const canView = rights.view && !!boot.page && viewSize() !== null;
  const none = !staged && !thumbnail;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Makes the staged picture from the page's current view or from an image. */
  const make = async (from: Blob | 'view'): Promise<void> => {
    setProblem('');
    setBusy(from === 'view' ? 'view' : 'file');
    let picture: string | undefined;
    if (from === 'view') {
      const size = viewSize();
      const hash = new URL(pageAddress(boot, location.href) ?? location.href).hash;
      try {
        if (size) {
          const request = { ...size, ...(hash ? { hash } : {}) };
          picture = await pictureOf(await (boot.typeServer ? hostViewPicture(request) : api.thumbnailView({ id: boot.id, ...request })));
        }
      } catch {
        picture = undefined;
      }
    } else picture = await pictureOf(from);
    if (!mounted.current) return;
    setBusy(undefined);
    if (picture === undefined) {
      errorToast(t(from === 'view' ? 'detailsNoViewUpload' : 'detailsUnreadable'));
      return;
    }
    setStaged(from === 'view' ? { picture } : { picture, source: from, focus: CENTER });
  };

  /** An image file given: taken when it is a PNG or JPEG under the size limit. */
  const take = (file: File | undefined): void => {
    if (!file || locked) return;
    const refused = refusedFile(file);
    if (refused) {
      errorToast(t(refused === 'wrongType' ? 'detailsWrongType' : 'detailsTooLarge'));
      return;
    }
    void make(file);
  };
  const taking = useRef(take);
  taking.current = take;

  // A pasted image is the thumbnail while the page is open.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const file = event.clipboardData?.files[0];
      const active = document.activeElement ?? document.body;
      if (!file || (active !== document.body && !form.current?.closest('[data-share-pop]')?.contains(active))) return;
      event.preventDefault();
      event.stopPropagation();
      group.current?.scrollIntoView({ block: 'nearest' });
      if (active.matches('button')) group.current?.focus({ preventScroll: true });
      taking.current(file);
    };
    document.addEventListener('paste', onPaste, true);
    return () => document.removeEventListener('paste', onPaste, true);
  }, []);

  const save = async (): Promise<void> => {
    if (!staged) return onDone();
    setProblem('');
    setSaving(true);
    let picture = staged.picture;
    if (staged.source && staged.focus && !sameFocus(staged.focus, CENTER)) picture = (await pictureOf(staged.source, staged.focus)) ?? picture;
    const ok = await saveDetails({ picture, uploaded: !!staged.source }, (said) => (mounted.current ? setProblem(said) : errorToast(said)));
    if (ok) toast.add({ title: t('detailsSaved') });
    if (!mounted.current) return;
    setSaving(false);
    if (ok) onDone();
  };

  return (
    <form
      ref={form}
      data-details-form="thumbnail"
      className="contents"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!locked) void save();
      }}
    >
      <PanelHeader title={t('detailsEditThumbnail')} onBack={onBack} backDisabled={saving} />
      <PanelBody>
        <div
          data-details-scroller=""
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={(event) => {
            // Moving onto the picture or a button is not leaving the page.
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
          }}
          onDrop={(event) => {
            const file = event.dataTransfer.files[0];
            if (file) event.preventDefault();
            setOver(false);
            take(file);
          }}
        >
          <div
            ref={group}
            data-thumbnail=""
            role="group"
            tabIndex={-1}
            aria-label={t('detailsThumbnail')}
            aria-describedby={how}
            className="flex flex-col gap-2 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <PictureBox
              src={staged ? staged.picture || null : thumbnail}
              note={staged?.picture === '' ? t('detailsOriginalLater') : none ? t('detailsPasteHere') : undefined}
              dim={busy !== undefined}
              busy={busy !== undefined}
              over={over && !locked}
              className="w-full rounded-xl"
            >
              {staged?.source ? (
                <Reposition
                  source={staged.source}
                  focus={staged.focus ?? CENTER}
                  disabled={locked}
                  dim={busy !== undefined}
                  onFocus={(focus) => setStaged((now) => (now?.source ? { ...now, focus } : now))}
                />
              ) : undefined}
            </PictureBox>
            <span className="flex flex-wrap gap-2">
              {canView ? (
                <PanelButton
                  variant="soft"
                  data-details-view=""
                  className="flex-1"
                  icon={busy === 'view' ? <LoaderCircle className="size-4 animate-spin" /> : <Camera className="size-4" />}
                  aria-label={busy === 'view' ? t('detailsLoading') : undefined}
                  aria-busy={busy === 'view' || undefined}
                  disabled={saving || busy === 'file'}
                  onClick={() => {
                    if (!locked) void make('view');
                  }}
                >
                  {t('detailsCurrentView')}
                </PanelButton>
              ) : null}
              <PanelButton
                variant="soft"
                data-details-upload=""
                className="flex-1"
                icon={busy === 'file' ? <LoaderCircle className="size-4 animate-spin" /> : <Upload className="size-4" />}
                aria-label={busy === 'file' ? t('detailsLoading') : undefined}
                aria-busy={busy === 'file' || undefined}
                disabled={saving || busy === 'view'}
                onClick={() => {
                  if (!locked) files.current?.click();
                }}
              >
                {t('detailsUpload')}
              </PanelButton>
            </span>
            {/* With no picture yet, its box says so. */}
            <p id={how} className={cn('m-0 text-note text-fg-muted', none && 'invisible')}>
              {t(staged?.source ? 'detailsCropHow' : 'detailsCanPaste')}
            </p>
            {problem ? (
              <p role="alert" data-details-problem="" className="m-0 text-note text-danger">
                {problem}
              </p>
            ) : null}
            <input
              ref={files}
              type="file"
              accept={PICTURE_TYPES.join(',')}
              disabled={locked}
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                take(file);
              }}
            />
            <span role="status" aria-live="polite" className="sr-only">
              {!locked && staged ? t('detailsStaged') : ''}
            </span>
          </div>
        </div>
      </PanelBody>
      <div data-details-actions="" className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-6 pb-6 max-sm:px-4 max-sm:pb-4">
        {(staged ? staged.picture !== '' : picked) ? (
          <PanelButton
            variant="ghost"
            icon={<RotateCcw className="size-4" />}
            className="-ms-2.5 me-auto"
            disabled={locked}
            onClick={() => {
              group.current?.focus({ preventScroll: true });
              setProblem('');
              setStaged(picked ? { picture: '' } : undefined);
            }}
          >
            {t('detailsOriginal')}
          </PanelButton>
        ) : null}
        <PanelButton variant="soft" disabled={saving} onClick={onDone}>
          {t('cancel')}
        </PanelButton>
        <PanelButton data-details-save="" type="submit" variant="primary" aria-busy={saving || undefined} disabled={busy !== undefined}>
          {saving ? t('saving') : t('save')}
        </PanelButton>
      </div>
    </form>
  );
}
