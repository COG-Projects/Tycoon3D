import {
  TOWN_NEWS_KINDS,
  TOWN_NEWS_KIND_LABELS,
  type TownNewsFeed,
  type TownNewsItem,
  type TownNewsKind,
} from '../../sim/towns/news';

// TWN-007 town news panel. Shows the feed from src/sim/towns/news.ts with a summary
// line and one readable row per item (day, kind, title and message). Plain TypeScript
// and DOM APIs only, no Three.js. The panel only reads the feed and calls an optional
// select-town callback; it never changes simulation state.

export interface TownNewsCallbacks {
  onSelectTown?: (townId: number) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

/** Human-readable label for a news kind. */
export function townNewsKindLabel(kind: TownNewsKind): string {
  return TOWN_NEWS_KIND_LABELS[kind] ?? kind;
}

/** One-line readable text for a news item. */
export function formatTownNewsLine(item: TownNewsItem): string {
  return `Day ${item.day} · ${townNewsKindLabel(item.kind)} · ${item.title} — ${item.message}`;
}

/** Short summary of the feed counts. */
export function formatTownNewsSummary(feed: TownNewsFeed): string {
  if (feed.total === 0) return 'No town news yet.';
  const word = feed.total === 1 ? 'item' : 'items';
  return `${feed.total} town news ${word} · Growth ${feed.counts.growth} · Shortage ${feed.counts.shortage} · Rating ${feed.counts.rating}`;
}

function feedSignature(feed: TownNewsFeed): string {
  return JSON.stringify({
    total: feed.total,
    counts: feed.counts,
    items: feed.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      severity: item.severity,
      day: item.day,
      title: item.title,
      message: item.message,
    })),
  });
}

export class TownNewsPanel {
  readonly id = 'townNews';

  private readonly callbacks: TownNewsCallbacks;
  private root: HTMLElement | null = null;
  private feed: TownNewsFeed | null = null;
  private lastSignature = '';
  private renderCount = 0;

  constructor(callbacks: TownNewsCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.replaceChildren !== 'function') {
      throw new TypeError('Town news panel needs a root element.');
    }
    if (this.root === root) {
      this.render(true);
      return;
    }
    if (this.root) this.detach();
    this.root = root;
    if (typeof root.addEventListener === 'function') root.addEventListener('click', this.onClick);
    this.lastSignature = '';
    this.render(true);
  }

  unmount(): void {
    if (this.root) this.detach();
    this.root = null;
  }

  private detach(): void {
    if (!this.root) return;
    if (typeof this.root.removeEventListener === 'function') {
      this.root.removeEventListener('click', this.onClick);
    }
    this.root.replaceChildren();
  }

  private readonly onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const row = target?.closest?.<HTMLElement>('.town-news-item');
    if (!row) return;
    const townId = Number(row.dataset.townId);
    if (!Number.isInteger(townId) || townId < 1) return;
    this.callbacks.onSelectTown?.(townId);
  };

  update(feed: TownNewsFeed): void {
    if (
      !feed ||
      typeof feed !== 'object' ||
      !Array.isArray(feed.items) ||
      !feed.counts ||
      typeof feed.total !== 'number'
    ) {
      throw new TypeError('Town news panel needs a town news feed.');
    }
    for (const kind of TOWN_NEWS_KINDS) {
      if (typeof feed.counts[kind] !== 'number') {
        throw new TypeError('Town news panel feed counts are incomplete.');
      }
    }
    this.feed = feed;
    this.render(false);
  }

  getView(): TownNewsFeed | null {
    return this.feed;
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  private render(force: boolean): void {
    this.renderCount += 1;
    const root = this.root;
    if (!root || !this.feed) return;
    const signature = feedSignature(this.feed);
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;

    root.replaceChildren();
    const header = el('div', 'town-news-heading');
    header.textContent = 'Town news';
    const summary = el('div', 'town-news-summary');
    summary.textContent = formatTownNewsSummary(this.feed);
    const list = el('div', 'town-news-list');
    if (this.feed.items.length === 0) {
      const empty = el('div', 'town-news-empty');
      empty.textContent = 'No town news yet.';
      list.append(empty);
    } else {
      for (const item of this.feed.items) {
        const row = el('div', `town-news-item severity-${item.severity} kind-${item.kind}`);
        row.dataset.newsId = String(item.id);
        row.dataset.townId = String(item.townId);
        row.dataset.kind = item.kind;
        row.dataset.severity = item.severity;
        const title = el('div', 'town-news-title');
        title.textContent = `${item.title} (${townNewsKindLabel(item.kind)})`;
        const message = el('div', 'town-news-message');
        message.textContent = formatTownNewsLine(item);
        row.append(title, message);
        list.append(row);
      }
    }
    root.append(header, summary, list);
  }
}
