import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { adoptStored, emptyGraph, type Graph } from "./graph.ts";

export interface Store {
  read(): Graph;
  update(change: (graph: Graph) => Graph): Promise<Graph>;
}

function parse(text: string, file: string): Graph {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`Dependency graph ${file} is not valid JSON (${(error as Error).message}). Fix or move the file; it was not overwritten.`);
  }
  const graph = data as Partial<Graph> | null;
  if (!graph || graph.version !== 1 || typeof graph.batches !== "object" || graph.batches === null) {
    throw new Error(`Dependency graph ${file} has an unknown format. Fix or move the file; it was not overwritten.`);
  }
  return adoptStored(graph as Graph);
}

export function graphFile(home: string): string {
  return join(home, "plugin-data", "owner-dependencies", "graph.json");
}

export function createStore(file: string): Store {
  mkdirSync(dirname(file), { recursive: true });
  let graph: Graph;
  try {
    graph = parse(readFileSync(file, "utf8"), file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    graph = emptyGraph();
  }
  let queue: Promise<unknown> = Promise.resolve();
  let counter = 0;

  const persist = (next: Graph) => {
    const temporary = `${file}.${process.pid}.${(counter += 1)}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
  };

  return {
    read: () => graph,
    update(change) {
      const run = async () => {
        const next = change(graph);
        if (next !== graph) {
          persist(next);
          graph = next;
        }
        return graph;
      };
      const result = queue.then(run, run);
      queue = result.catch(() => undefined);
      return result;
    },
  };
}
