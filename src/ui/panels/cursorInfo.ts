import type { HudPanel } from '../core/panels';
import { byId } from '../core/widgets';

// UI-027 compact bottom-left help and cursor info. Plain TypeScript and DOM APIs only.
//
// The cursor info box stays clear of the left column (toolbar and tool panels): when the
// pointer is over or near that column the box moves to the right side of it. Help and hints
// can be hidden with the small Hide button in the help header; the button then reads Show.

export interface CursorInfoRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface CursorInfoPoint {
  readonly left: number;
  readonly top: number;
}

const CURSOR_PAD = 14;
const VIEW_MARGIN = 8;

function isUsableRect(rect: CursorInfoRect | null | undefined): rect is CursorInfoRect {
  return (
    !!rect &&
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.right) &&
    Number.isFinite(rect.bottom) &&
    rect.right > rect.left &&
    rect.bottom > rect.top
  );
}

function intersects(
  left: number,
  top: number,
  width: number,
  height: number,
  rect: CursorInfoRect,
): boolean {
  return left < rect.right && left + width > rect.left && top < rect.bottom && top + height > rect.top;
}

/**
 * Place the cursor info box next to the pointer and keep it inside the viewport.
 * When the box would overlap one of the avoid rects (the left column), it moves to the right
 * of that rect, or to its left when there is no room on the right.
 */
export function placeCursorInfo(
  clientX: number,
  clientY: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  avoid: readonly (CursorInfoRect | null | undefined)[] = [],
): CursorInfoPoint {
  const w = Number.isFinite(width) ? Math.max(0, width) : 0;
  const h = Number.isFinite(height) ? Math.max(0, height) : 0;
  const maxX = Math.max(VIEW_MARGIN, viewportWidth - w - VIEW_MARGIN);
  const maxY = Math.max(VIEW_MARGIN, viewportHeight - h - VIEW_MARGIN);
  let left = Math.min(maxX, clientX + CURSOR_PAD);
  let top = Math.min(maxY, clientY + CURSOR_PAD);

  for (const rect of avoid) {
    if (!isUsableRect(rect)) continue;
    if (!intersects(left, top, w, h, rect)) continue;
    const rightSide = rect.right + VIEW_MARGIN;
    const leftSide = rect.left - w - VIEW_MARGIN;
    if (rightSide <= maxX) {
      left = rightSide;
    } else if (leftSide >= VIEW_MARGIN) {
      left = leftSide;
    } else {
      left = maxX;
      top = rect.top - h - VIEW_MARGIN >= VIEW_MARGIN ? rect.top - h - VIEW_MARGIN : maxY;
    }
  }

  return { left, top };
}

function rectOf(id: string, doc: Document): CursorInfoRect | null {
  const element = doc.getElementById(id);
  if (!element || typeof (element as HTMLElement).getBoundingClientRect !== 'function') return null;
  const rect = (element as HTMLElement).getBoundingClientRect();
  if (!rect || !Number.isFinite(rect.width) || rect.width <= 0 || rect.height <= 0) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

export class CursorInfoPanel implements HudPanel {
  readonly id = 'cursorInfo';
  private readonly cursorInfoEl = byId<HTMLElement>('cursor-info');
  private hintsHidden = false;
  private readonly helpEl: HTMLElement | null;
  private readonly helpBodyEl: HTMLElement | null;
  private readonly toggleBtn: HTMLButtonElement | null;

  constructor() {
    const doc = typeof document !== 'undefined' ? document : null;
    this.helpEl = doc ? doc.getElementById('help') : null;
    this.helpBodyEl = doc ? doc.getElementById('help-body') : null;
    this.toggleBtn = doc ? (doc.getElementById('btn-help-hide') as HTMLButtonElement | null) : null;
    if (this.toggleBtn) {
      this.toggleBtn.addEventListener('click', () => {
        this.toggleHints();
      });
      this.syncHelpToggle();
    }
  }

  showCursorInfo(text: string, clientX: number, clientY: number): void {
    if (this.hintsHidden) {
      this.hideCursorInfo();
      return;
    }
    this.cursorInfoEl.textContent = text;
    this.cursorInfoEl.classList.remove('hidden');
    const doc = this.cursorInfoEl.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    const avoid = doc
      ? [rectOf('left-column', doc), rectOf('toolbar', doc)]
      : [];
    const pos = placeCursorInfo(
      clientX,
      clientY,
      this.cursorInfoEl.offsetWidth,
      this.cursorInfoEl.offsetHeight,
      window.innerWidth,
      window.innerHeight,
      avoid,
    );
    this.cursorInfoEl.style.left = `${pos.left}px`;
    this.cursorInfoEl.style.top = `${pos.top}px`;
  }

  hideCursorInfo(): void {
    this.cursorInfoEl.classList.add('hidden');
  }

  /** True when the user hid the help and hints. */
  isHintsHidden(): boolean {
    return this.hintsHidden;
  }

  /** Show or hide the compact help body and the cursor hints. */
  setHintsHidden(hidden: boolean): void {
    this.hintsHidden = !!hidden;
    this.syncHelpToggle();
    if (this.hintsHidden) this.hideCursorInfo();
  }

  toggleHints(): boolean {
    this.setHintsHidden(!this.hintsHidden);
    return this.hintsHidden;
  }

  private syncHelpToggle(): void {
    if (this.helpEl) this.helpEl.classList.toggle('collapsed', this.hintsHidden);
    if (this.helpBodyEl) this.helpBodyEl.classList.toggle('hidden', this.hintsHidden);
    if (this.toggleBtn) {
      this.toggleBtn.textContent = this.hintsHidden ? 'Show' : 'Hide';
      this.toggleBtn.setAttribute('aria-expanded', this.hintsHidden ? 'false' : 'true');
      this.toggleBtn.title = this.hintsHidden ? 'Show help and hints' : 'Hide help and hints';
    }
  }
}
