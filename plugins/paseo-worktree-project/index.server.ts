import type { PluginServerContext } from "@getpaseo/plugin/server";
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);

async function mainCheckout(path: string, signal: AbortSignal) {
  const options = { cwd: path, signal, timeout: 10000, env: { ...process.env, LC_ALL: "C" } };
  try {
    const { stdout } = await execute("git", ["worktree", "list", "--porcelain", "-z"], options);
    const first = stdout.split("\0", 1)[0];
    if (!first.startsWith("worktree ")) throw new Error("Cannot identify main worktree");
    const main = await realpath(first.slice("worktree ".length));
    const current = await execute("git", ["rev-parse", "--show-toplevel"], options);
    return main === await realpath(current.stdout.replace(/\n$/, "")) ? null : main;
  } catch (error) {
    if (/^fatal: (not a git repository|this operation must be run in a work tree)/.test((error as { stderr?: string }).stderr ?? "")) return null;
    throw error;
  }
}

export default function contribute(server: PluginServerContext) {
  return server.addHook("workspace.create.before", async ({ request }, { paseo, signal }) => {
    const { source } = request;
    if (source.kind !== "directory" || source.projectId !== undefined) return request;
    const main = await mainCheckout(source.path, signal);
    if (!main) return request;

    const { projects } = await paseo.projects.list();
    const matches = [];
    for (const project of projects) {
      try {
        if (await realpath(project.projectRootPath) === main) matches.push(project.projectId);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (matches.length !== 1) {
      throw new Error(`Expected one Project for ${main}, got ${matches.length}. Register the main checkout or specify projectId.`);
    }
    return { ...request, source: { ...source, projectId: matches[0] } };
  });
}
