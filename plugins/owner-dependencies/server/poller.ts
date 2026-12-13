import {
  clearDeliveryFailure,
  deliveryFailure,
  fingerprint,
  formatNotification,
  markNotified,
  observe,
  pendingNotifications,
  rank,
  recordDeliveryFailure,
  watchTargets,
  type Observation,
} from "./graph.ts";
import { intoDefaultBranch, prObservation, redact, type SourceDeps } from "./sources.ts";
import type { Store } from "./store.ts";

export interface PollerDeps {
  store: Store;
  sources: SourceDeps;
  now: () => string;
  /** Sends one message to the coordinator agent; rejects when it could not be delivered. */
  deliver: (coordinator: string, message: string) => Promise<void>;
  notifyUser: (title: string, body: string, key: string) => Promise<void>;
  log: (message: string) => void;
  /** Milliseconds clock for retry backoff. */
  clock?: () => number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

export interface RunSummary {
  checked: number;
  notified: number;
}

export function createPoller(deps: PollerDeps) {
  const { store, sources, now, deliver, notifyUser, log } = deps;
  const clock = deps.clock ?? Date.now;
  const backoffBase = deps.backoffBaseMs ?? 60_000;
  const backoffMax = deps.backoffMaxMs ?? 30 * 60_000;
  let running: Promise<RunSummary> | undefined;

  /** Only a merge is checked automatically; releases are confirmed by the coordinator with deps_mark. */
  async function check(): Promise<number> {
    let checked = 0;
    for (const { batch, ticket, state } of watchTargets(store.read())) {
      if (!ticket.pr || rank(state.level) >= rank("merge")) continue;
      const seen: Observation = { at: now(), fingerprint: fingerprint(ticket) };
      try {
        const pr = await prObservation(ticket.pr, sources);
        if (pr.state !== "merged") {
          seen.prState = pr.state;
          seen.mergeNote = null;
        } else if (intoDefaultBranch(pr)) {
          seen.prState = "merged";
          seen.mergeNote = null;
          if (pr.commit) seen.deliveryCommit = pr.commit;
        } else {
          seen.prState = "merged-elsewhere";
          seen.mergeNote = `PR merged into ${pr.target}, not the default branch ${pr.defaultBranch}; it does not count as delivered.`;
        }
      } catch (error) {
        seen.error = `PR check failed: ${redact((error as Error).message, sources.env)}`;
      }
      checked += 1;
      try {
        await store.update((graph) => observe(graph, batch, ticket.id, seen));
      } catch (error) {
        log(`skipped result for ${batch}/${ticket.id}: ${(error as Error).message}`);
      }
    }
    return checked;
  }

  /** Records the failure in the graph file, so a rebuilt poller or a restart keeps the backoff and does not raise the alarm again. */
  async function unreachable(coordinator: string, batch: string, error: Error): Promise<void> {
    const failures = (deliveryFailure(store.read(), coordinator)?.failures ?? 0) + 1;
    const retryAt = clock() + Math.min(backoffBase * 2 ** (failures - 1), backoffMax);
    await store.update((graph) => recordDeliveryFailure(graph, coordinator, retryAt));
    if (failures > 1) return;
    log(`could not deliver to ${coordinator} for batch ${batch}; will retry with backoff: ${error.message}`);
    try {
      await notifyUser(
        "Dependency messages cannot be delivered",
        `Coordinator agent ${coordinator} of batch "${batch}" did not accept a message (${error.message}). Messages stay pending and are retried with backoff; hand the batch to another agent with deps_register's coordinator parameter.`,
        `unreachable:${coordinator}`,
      );
    } catch (failure) {
      log(`user notification failed: ${(failure as Error).message}`);
    }
  }

  async function notify(): Promise<number> {
    let sent = 0;
    for (const note of pendingNotifications(store.read())) {
      const message = formatNotification(note, store.read());
      if (note.coordinator) {
        const trouble = deliveryFailure(store.read(), note.coordinator);
        if (trouble && clock() < trouble.retryAt) continue;
        try {
          await deliver(note.coordinator, message);
          if (trouble) await store.update((graph) => clearDeliveryFailure(graph, note.coordinator));
        } catch (error) {
          await unreachable(note.coordinator, note.batch, error as Error);
          continue;
        }
      }
      await store.update((graph) => markNotified(graph, note.batch, note.edges, now(), note.coordinator));
      sent += 1;
      const key = note.edges.map((edge) => `${edge.ticket}<-${edge.on}:${edge.condition}`).join(",");
      try {
        await notifyUser(`Dependencies released: ${note.batch}`, message, `${note.batch}:${key}`);
      } catch (error) {
        log(`user notification failed: ${(error as Error).message}`);
      }
    }
    await store.update((graph) => clearDeliveryFailure(graph));
    return sent;
  }

  async function round(): Promise<RunSummary> {
    const checked = await check();
    const notified = await notify();
    return { checked, notified };
  }

  return {
    runOnce(): Promise<RunSummary> {
      running ??= round().finally(() => {
        running = undefined;
      });
      return running;
    },
  };
}
