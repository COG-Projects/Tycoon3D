import { SETTINGS } from '../../data/settings';
import { formatDate } from '../../sim/date';
import type { HudPanel, HudSnapshot } from '../core/panels';
import { byId, formatMoney } from '../core/widgets';
import { setButtonPressed } from './toolbar';

export interface TopBarCallbacks {
  onSpeed: (speed: number) => void;
  onSave: () => void;
  onLoad: () => void;
}

export class TopBarPanel implements HudPanel {
  readonly id = 'topBar';

  private readonly cb: TopBarCallbacks;
  private readonly moneyEl = byId<HTMLSpanElement>('money');
  private readonly dateEl = byId<HTMLSpanElement>('date');
  private readonly speedButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('#speed-controls button'),
  );
  private readonly saveBtn = byId<HTMLButtonElement>('btn-save');
  private readonly loadBtn = byId<HTMLButtonElement>('btn-load');

  constructor(callbacks: TopBarCallbacks) {
    this.cb = callbacks;

    for (const btn of this.speedButtons) {
      btn.addEventListener('click', () => {
        btn.blur();
        this.cb.onSpeed(Number(btn.dataset.speed));
      });
    }
    this.saveBtn.addEventListener('click', () => {
      this.saveBtn.blur();
      this.cb.onSave();
    });
    this.loadBtn.addEventListener('click', () => {
      this.loadBtn.blur();
      this.cb.onLoad();
    });
  }

  setSpeed(speed: number): void {
    for (const btn of this.speedButtons) {
      const active = Number(btn.dataset.speed) === speed;
      btn.classList.toggle('active', active);
      setButtonPressed(btn, active);
    }
  }

  setLoadAvailable(available: boolean): void {
    this.loadBtn.disabled = !available;
  }

  update(snapshot: HudSnapshot): void {
    this.moneyEl.textContent = formatMoney(snapshot.money);
    this.moneyEl.classList.toggle('negative', snapshot.money < 0);
    this.dateEl.textContent = formatDate(snapshot.day, SETTINGS.startYear);
  }
}
