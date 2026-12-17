import type { HudPanel } from '../core/panels';
import { byId } from '../core/widgets';

export class CursorInfoPanel implements HudPanel {
  readonly id = 'cursorInfo';
  private readonly cursorInfoEl = byId<HTMLElement>('cursor-info');

  showCursorInfo(text: string, clientX: number, clientY: number): void {
    this.cursorInfoEl.textContent = text;
    this.cursorInfoEl.classList.remove('hidden');
    const pad = 14;
    const maxX = Math.max(8, window.innerWidth - this.cursorInfoEl.offsetWidth - 8);
    const maxY = Math.max(8, window.innerHeight - this.cursorInfoEl.offsetHeight - 8);
    this.cursorInfoEl.style.left = `${Math.min(maxX, clientX + pad)}px`;
    this.cursorInfoEl.style.top = `${Math.min(maxY, clientY + pad)}px`;
  }

  hideCursorInfo(): void {
    this.cursorInfoEl.classList.add('hidden');
  }
}
