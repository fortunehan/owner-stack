import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GraphError, type PrSource, type ReleaseSource } from "./graph.ts";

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

const ENV_KEEP = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TERM", "SHELL",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
]);

/** Credentials each command may see; no other command gets them. */
const COMMAND_CREDENTIALS: Readonly<Record<string, readonly string[]>> = {
  gh: ["GH_TOKEN", "GITHUB_TOKEN", "GH_HOST", "GH_CONFIG_DIR", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"],
};

/**
 * The environment a child process gets: what the command needs to run and nothing else. `GH_TOKEN` and friends
 * go to `gh` only; the Azure DevOps PAT goes to no one, because curl reads it from a header file.
 */
export function childEnv(command: string, env: NodeJS.ProcessEnv, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const allowed = new Set([...ENV_KEEP, ...(COMMAND_CREDENTIALS[command] ?? [])]);
  const kept: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && allowed.has(key)) kept[key] = value;
  }
  return { ...kept, ...extra };
}

/**
 * Parses an address that is stored and passed to other programs. Credentials, query strings and fragments are
 * refused, and no message repeats the value, because it may be a secret.
 */
function parseUrl(raw: string, what: string): URL {
  if (raw.includes("?") || raw.includes("#")) {
    throw new GraphError(`${what} must not contain a query string or a fragment (? or #). Remove them; the value is not repeated here because it may hold a secret.`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GraphError(`${what} is not a URL.`);
  }
  if (url.password || url.username) {
    throw new GraphError(`${what} must not contain credentials (user:password@). Remove them and use the daemon's own gh login.`);
  }
  return url;
}

const GITHUB_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export function parsePrUrl(raw: string): PrSource {
  const url = parseUrl(raw, "PR address");
  const parts = url.pathname.split("/").filter(Boolean);
  const unsupported = new GraphError(
    "PR address is not supported. Use https://github.com/<owner>/<repo>/pull/<n> or https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>.",
  );
  if (url.protocol !== "https:") throw unsupported;
  if (url.hostname === "github.com" && parts.length >= 4 && parts[2] === "pull" && /^\d+$/.test(parts[3] ?? "")) {
    if (!GITHUB_NAME.test(parts[0]!) || !GITHUB_NAME.test(parts[1]!)) {
      throw new GraphError("GitHub owner and repository names must start with a letter, digit or underscore.");
    }
    return { kind: "github", url: raw, repo: `${parts[0]}/${parts[1]}`, number: Number(parts[3]) };
  }
  if (url.hostname === "dev.azure.com" && parts.length >= 6 && parts[2] === "_git" && parts[4] === "pullrequest" && /^\d+$/.test(parts[5] ?? "")) {
    const [org, project, , repo] = parts;
    return { kind: "ado", url: raw, org: org!, project: project!, repo: repo!, id: Number(parts[5]) };
  }
  throw unsupported;
}

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const NPM_NAME = /^(@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*$/;
const TAG_TEXT = /^[^\s\u0000-\u001f]{1,100}$/u;

export type ReleaseInput = { type: "git-tag"; tag: string } | { type: "npm"; package: string; version: string };

/** The expected release is only recorded; nothing queries a tag or a registry, the coordinator confirms it with deps_mark. */
export function parseRelease(input: ReleaseInput): ReleaseSource {
  if (input.type === "git-tag") {
    if (!TAG_TEXT.test(input.tag)) throw new GraphError("Git tag must be 1-100 characters without spaces.");
    return { kind: "git-tag", tag: input.tag };
  }
  if (!NPM_NAME.test(input.package)) throw new GraphError(`npm package name "${input.package}" is not valid.`);
  if (!SEMVER.test(input.version)) throw new GraphError(`npm version "${input.version}" must be one exact version such as 1.2.3, not a range.`);
  return { kind: "npm", package: input.package, version: input.version };
}

export function redact(message: string, env: NodeJS.ProcessEnv): string {
  const pat = env.AZURE_DEVOPS_PAT;
  let text = message;
  if (pat) {
    for (const secret of [pat, Buffer.from(`:${pat}`).toString("base64")]) text = text.split(secret).join("***");
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

export type PrObservation =
  | { state: "open" | "closed" }
  | { state: "merged"; target: string; defaultBranch: string; commit?: string };

function branchName(ref: string): string {
  return ref.replace(/^refs\/heads\//, "");
}

async function githubObservation(pr: Extract<PrSource, { kind: "github" }>, { exec, env }: SourceDeps): Promise<PrObservation> {
  const options = { env: childEnv("gh", env, { GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }), timeout: 30_000 };
  const { stdout } = await exec("gh", ["pr", "view", String(pr.number), "--repo", pr.repo, "--json", "state,baseRefName,mergeCommit"], options);
  const found = JSON.parse(stdout) as { state?: string; baseRefName?: string; mergeCommit?: { oid?: string } | null };
  if (found.state === "OPEN") return { state: "open" };
  if (found.state === "CLOSED") return { state: "closed" };
  if (found.state !== "MERGED") throw new Error(`gh returned an unknown pull request state: ${String(found.state)}`);
  const repo = await exec("gh", ["repo", "view", pr.repo, "--json", "defaultBranchRef"], options);
  const defaultBranch = (JSON.parse(repo.stdout) as { defaultBranchRef?: { name?: string } | null }).defaultBranchRef?.name;
  if (!defaultBranch || !found.baseRefName) throw new Error("gh did not return the target or the default branch of the pull request");
  return { state: "merged", target: found.baseRefName, defaultBranch, ...(found.mergeCommit?.oid ? { commit: found.mergeCommit.oid } : {}) };
}

async function adoGet(path: string, pr: Extract<PrSource, { kind: "ado" }>, { exec, env }: SourceDeps): Promise<unknown> {
  const pat = env.AZURE_DEVOPS_PAT;
  if (!pat) throw new Error("AZURE_DEVOPS_PAT is not set in the daemon environment.");
  const directory = mkdtempSync(join(tmpdir(), "owner-deps-"));
  try {
    const header = join(directory, "header");
    writeFileSync(header, `Authorization: Basic ${Buffer.from(`:${pat}`).toString("base64")}\n`, { mode: 0o600 });
    const url = `https://dev.azure.com/${pr.org}/${pr.project}/_apis/git/repositories/${pr.repo}${path}api-version=7.1`;
    const proxy = env.OWNER_DEPS_ADO_PROXY || DEFAULT_ADO_PROXY;
    const { stdout } = await exec(
      "curl",
      ["-sS", "--max-time", "20", "--proxy", proxy, "--noproxy", "", "-H", `@${header}`, "-w", "\n%{http_code}", url],
      { env: childEnv("curl", env), timeout: 30_000 },
    );
    const lines = stdout.trimEnd().split("\n");
    const code = lines.pop();
    if (code !== "200") throw new Error(`Azure DevOps returned HTTP ${code}`);
    return JSON.parse(lines.join("\n"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function adoObservation(pr: Extract<PrSource, { kind: "ado" }>, deps: SourceDeps): Promise<PrObservation> {
  const found = (await adoGet(`/pullrequests/${pr.id}?`, pr, deps)) as { status?: string; targetRefName?: string; lastMergeCommit?: { commitId?: string } | null };
  if (found.status === "active") return { state: "open" };
  if (found.status === "abandoned") return { state: "closed" };
  if (found.status !== "completed") throw new Error(`Azure DevOps returned an unknown pull request status: ${String(found.status)}`);
  const repository = (await adoGet("?", pr, deps)) as { defaultBranch?: string };
  if (!repository.defaultBranch || !found.targetRefName) throw new Error("Azure DevOps did not return the target or the default branch of the pull request");
  return {
    state: "merged",
    target: branchName(found.targetRefName),
    defaultBranch: branchName(repository.defaultBranch),
    ...(found.lastMergeCommit?.commitId ? { commit: found.lastMergeCommit.commitId } : {}),
  };
}

export function prObservation(pr: PrSource, deps: SourceDeps): Promise<PrObservation> {
  return pr.kind === "github" ? githubObservation(pr, deps) : adoObservation(pr, deps);
}

export function intoDefaultBranch(seen: Extract<PrObservation, { state: "merged" }>): boolean {
  return seen.target === seen.defaultBranch;
}
