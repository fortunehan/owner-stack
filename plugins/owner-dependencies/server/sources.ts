import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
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
  "SSH_AUTH_SOCK", "GIT_SSH", "GIT_SSH_COMMAND",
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

function parseUrl(raw: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GraphError(`${what} "${raw}" is not a URL.`);
  }
  if (url.password || (url.username && /^https?:$/.test(url.protocol))) {
    throw new GraphError(`${what} must not contain credentials (user:password@). Remove them and use the daemon's own git, gh or npm login.`);
  }
  return url;
}

export function parsePrUrl(raw: string): PrSource {
  const url = parseUrl(raw, "PR address");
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
const COMMIT = /^[0-9a-f]{7,64}$/;

export type ReleaseInput =
  | { type: "git-tag"; tag: string; remote?: string }
  | { type: "npm"; package: string; version: string; registry?: string };

/**
 * One exact tag name. Revision syntax (`v1~0`, `v1^{}`, `v1:path`, `a..b`, `@{u}`) and wildcards would let a name
 * mean something other than the tag it spells, so they are refused; so is anything git itself would not accept.
 */
export function parseTagName(tag: string): string {
  const bad =
    !tag ||
    /[\u0000-\u0020\u007f~^:?*[\\]/.test(tag) ||
    tag.includes("..") ||
    tag.includes("@{") ||
    tag.includes("//") ||
    tag === "@" ||
    tag.startsWith("-") ||
    tag.startsWith("/") ||
    tag.endsWith("/") ||
    tag.endsWith(".") ||
    tag.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"));
  if (bad) {
    throw new GraphError(`Git tag "${tag}" is not usable: give one exact tag name, without revision syntax (~ ^ : ..), wildcards, spaces or a leading "-".`);
  }
  return tag;
}

function checkRemote(remote: string): void {
  if (!remote || remote.startsWith("-") || /\s/.test(remote)) {
    throw new GraphError(`Git remote "${remote}" is not usable. Give a remote name, URL or local path without spaces that does not start with "-".`);
  }
  if (remote.includes("://")) parseUrl(remote, "Git remote");
}

export function parseRelease(input: ReleaseInput): ReleaseSource {
  if (input.type === "git-tag") {
    const { remote, tag } = input;
    if (remote !== undefined) checkRemote(remote);
    return { kind: "git-tag", tag: parseTagName(tag), ...(remote ? { remote } : {}) };
  }
  // An npm version is only recorded: nothing queries a registry, the coordinator confirms it with deps_mark.
  if (!NPM_NAME.test(input.package)) throw new GraphError(`npm package name "${input.package}" is not valid.`);
  if (!SEMVER.test(input.version)) throw new GraphError(`npm version "${input.version}" must be one exact version such as 1.2.3, not a range.`);
  if (input.registry !== undefined) {
    const url = parseUrl(input.registry, "npm registry");
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new GraphError(`npm registry "${input.registry}" must be an http(s) URL.`);
  }
  return { kind: "npm", package: input.package, version: input.version, ...(input.registry ? { registry: input.registry } : {}) };
}

export function parseClone(path: string): string {
  if (!isAbsolute(path)) throw new GraphError(`Clone path "${path}" must be an absolute path to a local clone of the upstream repository.`);
  return path;
}

export function parseCommit(commit: string): string {
  const value = commit.trim().toLowerCase();
  if (!COMMIT.test(value)) throw new GraphError(`Delivery commit "${commit}" must be a hexadecimal commit id (7 to 64 characters).`);
  return value;
}

function failureText(error: unknown): string {
  const failed = error as { message?: string; stderr?: string; stdout?: string };
  return `${failed.stderr ?? ""}\n${failed.stdout ?? ""}\n${failed.message ?? ""}`;
}

function exitCode(error: unknown): unknown {
  return (error as { code?: unknown }).code;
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

export type ReleaseObservation =
  | { status: "absent" }
  | { status: "contains"; version: string }
  | { status: "excludes"; version: string; commit: string }
  | { status: "unproven"; version: string; reason: string; commit?: string };

export interface ReleaseCheck {
  release: Extract<ReleaseSource, { kind: "git-tag" }>;
  clone?: string;
  /** The delivery commit the version has to contain. */
  commit?: string;
}

const gitEnv = (env: NodeJS.ProcessEnv) => childEnv("git", env, { GIT_TERMINAL_PROMPT: "0" });

async function ancestry(clone: string, commit: string, target: string, version: string, { exec, env }: SourceDeps): Promise<ReleaseObservation> {
  try {
    await exec("git", ["-C", clone, "merge-base", "--is-ancestor", commit, target], { env: gitEnv(env), timeout: 30_000 });
    return { status: "contains", version };
  } catch (error) {
    if (exitCode(error) === 1) return { status: "excludes", version, commit };
    return { status: "unproven", version, commit, reason: `the local clone cannot compare the delivery commit ${commit} with ${target} (${redact(failureText(error), env)})` };
  }
}

/** The commit the remote's tag points at: the peeled line of an annotated tag first, else the plain line. Exact ref names only. */
export function remoteTagCommit(listing: string, tag: string): string | undefined {
  const ref = `refs/tags/${tag}`;
  const found = new Map<string, string>();
  for (const line of listing.split("\n")) {
    const [sha, name] = line.trim().split(/\s+/);
    if (sha && name && /^[0-9a-f]{40,64}$/.test(sha)) found.set(name, sha);
  }
  return found.get(`${ref}^{}`) ?? found.get(ref);
}

/**
 * Whether the remote tag exists and its commit contains the delivery commit. The remote is asked for the exact
 * tag; a tag that exists only in the clone does not count. The tag's commit is then fetched into the clone and the
 * delivery commit is tested to be its ancestor.
 */
export async function releaseObservation(check: ReleaseCheck, deps: SourceDeps): Promise<ReleaseObservation> {
  const { release, clone, commit } = check;
  const { exec, env } = deps;
  const tag = parseTagName(release.tag);
  const remote = release.remote ?? "origin";
  const ref = `refs/tags/${tag}`;
  const version = `tag ${tag}`;
  const listing = await exec("git", [...(clone ? ["-C", clone] : []), "ls-remote", "--tags", remote, ref, `${ref}^{}`], { env: gitEnv(env), timeout: 30_000 });
  const tagCommit = remoteTagCommit(listing.stdout, tag);
  if (!tagCommit) return { status: "absent" };
  if (!clone) return { status: "unproven", version, ...(commit ? { commit } : {}), reason: "no local clone is registered to check that it contains the delivery commit" };
  if (!commit) return { status: "unproven", version, reason: "no delivery commit is recorded for this ticket" };
  await exec("git", ["-C", clone, "fetch", "--quiet", "--no-tags", remote, ref], { env: gitEnv(env), timeout: 120_000 });
  try {
    await exec("git", ["-C", clone, "cat-file", "-e", `${tagCommit}^{commit}`], { env: gitEnv(env), timeout: 30_000 });
  } catch (error) {
    return { status: "unproven", version, commit, reason: `the tag commit ${tagCommit} is not in the local clone after fetching (${redact(failureText(error), env)})` };
  }
  return ancestry(clone, commit, tagCommit, version, deps);
}
