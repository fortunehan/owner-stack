export interface WaitingItem {
  on: string;
  condition: string;
  level: string;
}

export interface WaitingEntry {
  batch: string;
  ticket: string;
  waiting: WaitingItem[];
}

/**
 * The entries that apply to one ticket id. With a batch hint only that batch counts; without it every
 * batch that registers the ticket does. The agent gate and the sidebar badge both use this.
 */
export function selectWaiting(entries: readonly WaitingEntry[], ticket: string, batchHint?: string): WaitingEntry[] {
  return entries.filter((entry) => entry.ticket === ticket && (batchHint === undefined || entry.batch === batchHint));
}

export function badgeText(entries: readonly WaitingEntry[], ticket: string, batchHint?: string): string | undefined {
  const parts = selectWaiting(entries, ticket, batchHint).map((entry) =>
    entry.waiting.map((item) => `${item.on} (${item.condition})`).join(", "),
  );
  return parts.length > 0 ? parts.join("; ") : undefined;
}
