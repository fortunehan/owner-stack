import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GraphError, type PrSource, type PrState, type ReleaseSource } from "./graph.ts";

export type Exec = (
  command: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv; timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

export interface SourceDeps {
  exec: Exec;
  env: NodeJS.ProcessEnv;
}

const DEFAULT_ADO_PROXY = "http://127.0.0.1:7890";

export function parsePrUrl(raw: string): PrSource {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GraphError(`PR address "${raw}" is not a URL.`);
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (url.hostname === "github.com" && parts.length >= 4 && parts[2] === "pull" && /^\d+$/.test(parts[3] ?? "")) {
    return { kind: "github", url: raw, repo: `${parts[0]}/${parts[1]}`, number: Number(parts[3]) };
  }
  if (url.hostname === "dev.azure.com" && parts.length >= 6 && parts[2] === "_git" && parts[4] === "pullrequest" && /^\d+$/.test(parts[5] ?? "")) {
    const [org, project, , repo] = parts;
    return { kind: "ado", url: raw, org: org!, project: project!, repo: repo!, id: Number(parts[5]) };
  }
  throw new GraphError(
    `PR address "${raw}" is not supported. Use https://github.com/<owner>/<repo>/pull/<n> or https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>.`,
  );
}

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const NPM_NAME = /^(@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*$/;

export type ReleaseInput =
  | { type: "git-tag"; remote: string; tag: string }
  | { type: "npm"; package: string; version: string; registry?: string };

export function parseRelease(input: ReleaseInput): ReleaseSource {
  if (input.type === "git-tag") {
    const { remote, tag } = input;
    if (!remote || remote.startsWith("-") || /\s/.test(remote)) throw new GraphError(`Git remote "${remote}" is not usable. Give a URL or a local path without spaces that does not start with "-".`);
    if (!tag || tag.startsWith("-") || /[\s\u0000-\u001f]/.test(tag) || tag.includes("..")) throw new GraphError(`Git tag "${tag}" is not usable.`);
    return { kind: "git-tag", remote, tag };
  }
  if (!NPM_NAME.test(input.package)) throw new GraphError(`npm package name "${input.package}" is not valid.`);
  if (!SEMVER.test(input.version)) throw new GraphError(`npm version "${input.version}" must be one exact version such as 1.2.3, not a range.`);
  if (input.registry !== undefined && !/^https?:\/\/\S+$/.test(input.registry)) throw new GraphError(`npm registry "${input.registry}" must be an http(s) URL.`);
  return { kind: "npm", package: input.package, version: input.version, ...(input.registry ? { registry: input.registry } : {}) };
}

function failure(error: unknown): { message: string; text: string } {
  const failed = error as { message?: string; stderr?: string; stdout?: string };
  return { message: failed.message ?? String(error), text: `${failed.stderr ?? ""}\n${failed.stdout ?? ""}\n${failed.message ?? ""}` };
}

export function redact(message: string, env: NodeJS.ProcessEnv): string {
  const pat = env.AZURE_DEVOPS_PAT;
  let text = message;
  if (pat) {
    for (const secret of [pat, Buffer.from(`:${pat}`).toString("base64")]) text = text.split(secret).join("***");
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

async function githubState(pr: Extract<PrSource, { kind: "github" }>, { exec, env }: SourceDeps): Promise<PrState> {
  const { stdout } = await exec("gh", ["pr", "view", String(pr.number), "--repo", pr.repo, "--json", "state"], {
    env: { ...env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
    timeout: 30_000,
  });
  const state = (JSON.parse(stdout) as { state?: string }).state;
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  if (state === "OPEN") return "open";
  throw new Error(`gh returned an unknown pull request state: ${String(state)}`);
}

async function adoState(pr: Extract<PrSource, { kind: "ado" }>, { exec, env }: SourceDeps): Promise<PrState> {
  const pat = env.AZURE_DEVOPS_PAT;
  if (!pat) throw new Error("AZURE_DEVOPS_PAT is not set in the daemon environment.");
  const directory = mkdtempSync(join(tmpdir(), "owner-deps-"));
  const header = join(directory, "header");
  try {
    writeFileSync(header, `Authorization: Basic ${Buffer.from(`:${pat}`).toString("base64")}\n`, { mode: 0o600 });
    const url = `https://dev.azure.com/${pr.org}/${pr.project}/_apis/git/repositories/${pr.repo}/pullrequests/${pr.id}?api-version=7.1`;
    const proxy = env.OWNER_DEPS_ADO_PROXY || DEFAULT_ADO_PROXY;
    const { stdout } = await exec(
      "curl",
      ["-sS", "--max-time", "20", "--proxy", proxy, "--noproxy", "", "-H", `@${header}`, "-w", "\n%{http_code}", url],
      { env, timeout: 30_000 },
    );
    const lines = stdout.trimEnd().split("\n");
    const code = lines.pop();
    if (code !== "200") throw new Error(`Azure DevOps returned HTTP ${code}`);
    const status = (JSON.parse(lines.join("\n")) as { status?: string }).status;
    if (status === "completed") return "merged";
    if (status === "abandoned") return "closed";
    if (status === "active") return "open";
    throw new Error(`Azure DevOps returned an unknown pull request status: ${String(status)}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function prState(pr: PrSource, deps: SourceDeps): Promise<PrState> {
  return pr.kind === "github" ? githubState(pr, deps) : adoState(pr, deps);
}

export async function isReleased(release: ReleaseSource, { exec, env }: SourceDeps): Promise<boolean> {
  if (release.kind === "git-tag") {
    const { stdout } = await exec(
      "git",
      ["ls-remote", "--tags", release.remote, `refs/tags/${release.tag}`, `refs/tags/${release.tag}^{}`],
      { env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeout: 30_000 },
    );
    return stdout.trim().length > 0;
  }
  const args = ["view", `${release.package}@${release.version}`, "version", ...(release.registry ? ["--registry", release.registry] : [])];
  try {
    const { stdout } = await exec("npm", args, { env: { ...env, NPM_CONFIG_UPDATE_NOTIFIER: "false" }, timeout: 60_000 });
    return stdout.trim() === release.version;
  } catch (error) {
    if (/E404|404 Not Found/.test(failure(error).text)) return false;
    throw error;
  }
}
