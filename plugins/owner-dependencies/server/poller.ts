import { formatNotification, markNotified, observe, pendingNotifications, rank, watchTargets, type Observation } from "./graph.ts";
import { isReleased, prState, redact, type SourceDeps } from "./sources.ts";
import type { Store } from "./store.ts";

export interface PollerDeps {
  store: Store;
  sources: SourceDeps;
  now: () => string;
  /** Sends one message to the coordinator agent; rejects when it could not be delivered. */
  deliver: (coordinator: string, message: string) => Promise<void>;
  notifyUser: (title: string, body: string, key: string) => Promise<void>;
  log: (message: string) => void;
}

export interface RunSummary {
  checked: number;
  notified: number;
}

export function createPoller(deps: PollerDeps) {
  const { store, sources, now, deliver, notifyUser, log } = deps;
  let running: Promise<RunSummary> | undefined;

  async function check(): Promise<number> {
    let checked = 0;
    for (const { batch, ticket } of watchTargets(store.read())) {
      const seen: Observation = { at: now() };
      const errors: string[] = [];
      if (ticket.pr && rank(ticket.level) < rank("merge")) {
        try {
          seen.prState = await prState(ticket.pr, sources);
        } catch (error) {
          errors.push(`PR check failed: ${redact((error as Error).message, sources.env)}`);
        }
      }
      const mergedNow = seen.prState === "merged" || rank(ticket.level) >= rank("merge");
      if (ticket.release && rank(ticket.level) < rank("release") && (mergedNow || !ticket.pr)) {
        try {
          seen.released = await isReleased(ticket.release, sources);
        } catch (error) {
          errors.push(`Release check failed: ${redact((error as Error).message, sources.env)}`);
        }
      }
      if (errors.length > 0) seen.error = errors.join(" | ");
      checked += 1;
      try {
        await store.update((graph) => observe(graph, batch, ticket.id, seen));
      } catch (error) {
        log(`skipped result for ${batch}/${ticket.id}: ${(error as Error).message}`);
      }
    }
    return checked;
  }

  async function notify(): Promise<number> {
    let sent = 0;
    for (const note of pendingNotifications(store.read())) {
      const message = formatNotification(note, store.read());
      if (note.coordinator) {
        try {
          await deliver(note.coordinator, message);
        } catch (error) {
          log(`could not deliver to ${note.coordinator} for batch ${note.batch}; will retry: ${(error as Error).message}`);
          continue;
        }
      }
      await store.update((graph) => markNotified(graph, note.batch, note.edges, now()));
      sent += 1;
      const key = note.edges.map((edge) => `${edge.ticket}<-${edge.on}:${edge.condition}`).join(",");
      try {
        await notifyUser(`Dependencies released: ${note.batch}`, message, `${note.batch}:${key}`);
      } catch (error) {
        log(`user notification failed: ${(error as Error).message}`);
      }
    }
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
