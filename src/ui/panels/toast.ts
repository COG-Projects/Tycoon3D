import type { HudPanel } from '../core/panels';
import { byId } from '../core/widgets';

export class ToastPanel implements HudPanel {
  readonly id = 'toast';
  private readonly toastEl = byId<HTMLElement>('toast');
  private toastTimer: number | undefined;
  private toastText = '';
  private toastTime = 0;

  toast(text: string, kind: 'info' | 'error' = 'info'): void {
    const now = performance.now();
    if (text === this.toastText && now - this.toastTime < 900) return;
    this.toastText = text;
    this.toastTime = now;
    this.toastEl.textContent = text;
    this.toastEl.classList.toggle('error', kind === 'error');
    this.toastEl.classList.add('visible');
    if (this.toastTimer !== undefined) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('visible'), 2800);
  }
}
