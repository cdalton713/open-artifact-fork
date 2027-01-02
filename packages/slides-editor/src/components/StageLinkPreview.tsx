/** Link details on the canvas, for a link in the words and for an object that is one. Separate from a caret's editable link card. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isApplePlatform } from '@openartifactsai/editor-kit';
import { LinkDetailsCard, isComposingKey, pressIsClick, screenBox } from '@openartifactsai/ui';
import { isSafeHref, pathKey, type NodePath } from '@openartifactsai/slides-core';
import { deckOrder, useDeck } from '../state/deck.ts';
import { useOrder } from '../state/outline.ts';
import { useView } from '../state/view.ts';
import { jumpName, jumpTarget, objectLinkAt } from '../lib/slide-jump.ts';
import { copySlideLink, currentSlide, editableEntry } from '../services/commands.ts';
import { goToSlide, localSlide, openAddress } from '../services/location.ts';
import { maybeSession } from '../services/session.ts';
import { hitPath } from './stage/gestures.ts';
import { copyLink } from './TextLinkCard.tsx';

export function followsLink(key: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return !key.shiftKey && !key.altKey && (useDeck.getState().readOnly || key.metaKey || (key.ctrlKey && !isApplePlatform()));
}

/** A link on the stage; `path` is the object that is one, null for a link in the words. */
interface StageLink {
  element: Element;
  href: string;
  path: NodePath | null;
}

function linkUnder(target: Element, stage: HTMLElement): StageLink | null {
  if (!stage.contains(target)) return null;
  const words = target.closest('a[href]');
  if (words) return { element: words, href: words.getAttribute('href') ?? '', path: null };
  const hit = hitPath(target, stage);
  const slide = currentSlide();
  const object = hit && slide ? objectLinkAt(slide, hit) : null;
  if (!object) return null;
  const element = stage.querySelector(`[data-open-artifacts-path="${pathKey(object.path)}"]`);
  return element && { element, ...object };
}

/** Goes where an object's link goes: to the slide it jumps to, else to its address. */
function followObject(href: string): void {
  const slide = jumpTarget(href, deckOrder(useDeck.getState()), useView.getState().current);
  if (slide) goToSlide(slide);
  else openAddress(href);
}

export function StageLinkPreview({ stage }: { stage: HTMLElement | null }): ReactNode {
  const [link, setLink] = useState<StageLink | null>(null);
  /** The object whose card a press opened: it stays when the pointer leaves. */
  const pressed = useRef<Element | null>(null);
  const drop = (): void => {
    pressed.current = null;
    setLink(null);
  };
  const order = useOrder();
  const slides = useDeck((s) => s.slides);
  const current = useView((s) => s.current);
  const selection = useView((s) => s.selection);
  const slide = current === null ? undefined : slides[current]?.slide;

  // The object may have moved, changed or gone; a card a press opened is for that selection only.
  useEffect(drop, [slide, selection]);

  useEffect(() => {
    if (!stage) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hovered: Element | null | undefined = null;
    let press: { x: number; y: number; at: number; type: string } | null = null;
    function close(): void {
      clearTimeout(timer);
      hovered = null;
      drop();
    }
    function move(event: PointerEvent): void {
      const element = event.target as Element;
      if (element.closest('[data-slide-link-preview]')) {
        hovered = undefined;
        clearTimeout(timer);
        return;
      }
      const under = event.buttons || !stage ? null : linkUnder(element, stage);
      if (hovered === (under?.element ?? null)) return;
      hovered = under?.element ?? null;
      clearTimeout(timer);
      if (pressed.current && (!under || under.element === pressed.current)) return;
      timer = setTimeout(() => {
        pressed.current = null;
        setLink(under);
      }, under ? 320 : 180);
    }
    function down(event: PointerEvent): void {
      if ((event.target as Element).closest('[data-slide-link-preview]')) return;
      press = { x: event.clientX, y: event.clientY, at: event.timeStamp, type: event.pointerType };
      close();
    }
    function click(event: MouseEvent): void {
      const from = press;
      press = null;
      if (!from || !stage || event.button !== 0 || event.detail > 1) return;
      const under = linkUnder(event.target as Element, stage);
      if (!under?.path) return;
      const moved = Math.hypot(event.clientX - from.x, event.clientY - from.y);
      if (!pressIsClick({ pointerType: from.type, ms: event.timeStamp - from.at, moved })) return;
      if (followsLink(event)) return followObject(under.href);
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      hovered = under.element;
      // After the selection this click makes.
      timer = setTimeout(() => {
        pressed.current = under.element;
        setLink(under);
      });
    }
    function key(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || isComposingKey(event) || !document.querySelector('[data-slide-link-preview]')) return;
      event.stopPropagation();
      event.preventDefault();
      close();
    }
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    document.addEventListener('pointermove', move, options);
    document.addEventListener('pointerdown', down, options);
    document.addEventListener('click', click, options);
    document.addEventListener('keydown', key, options);
    stage.addEventListener('scroll', close, options);
    window.addEventListener('resize', close, options);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [stage]);

  if (!link?.element.isConnected) return null;
  const { href, path } = link;
  const target = path && jumpTarget(href, order, current);
  const jumped = target ? slides[target]?.slide : undefined;
  const bar = document.querySelector('[data-open-artifacts-format-bar]')?.getBoundingClientRect();
  return createPortal(
    <LinkDetailsCard
      data-slide-link-preview=""
      href={href}
      words={target && jumped ? jumpName(jumped, order.indexOf(target), order.length) : undefined}
      anchor={screenBox(link.element.getBoundingClientRect())}
      avoid={path && bar?.width ? screenBox(bar) : null}
      openable={Boolean(target) || isSafeHref(href)}
      onOpen={
        target
          ? () => {
              drop();
              goToSlide(target);
            }
          : localSlide(href)
            ? openAddress
            : undefined
      }
      onCopy={!target ? copyLink : maybeSession()?.shell ? () => {
        copySlideLink(target);
        return false;
      } : undefined}
      onEdit={path && editableEntry(current) ? () => {
        drop();
        useView.getState().select([path]);
        useView.getState().toggle('showProperties', true);
      } : undefined}
      onClose={drop}
      className="z-[1000]"
    />,
    document.body,
  );
}
