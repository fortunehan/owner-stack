import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GraphError, type PrSource } from "../server/graph.ts";
import { childEnv, parseClone, parseCommit, parsePrUrl, parseRelease, parseTagName, prObservation, redact, releaseObservation, remoteTagCommit, type Exec } from "../server/sources.ts";
import { COMMIT, CLONE, scripted, upstream, type Call } from "./support.ts";

const PAT = "s3cr3t-pat-value";

function recorder(respond: (call: Call) => { stdout?: string; stderr?: string } | Error): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = async (command, args, options) => {
    const call = { command, args, env: options?.env };
    calls.push(call);
    const result = respond(call);
    if (result instanceof Error) throw result;
    return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  return { exec, calls };
}

const NO_ENV: NodeJS.ProcessEnv = {};

test("PR addresses are parsed for GitHub and Azure DevOps and others are refused", () => {
  assert.deepEqual(parsePrUrl("https://github.com/acme/kit/pull/42"), { kind: "github", url: "https://github.com/acme/kit/pull/42", repo: "acme/kit", number: 42 });
  const ado = "https://dev.azure.com/sc-ado/PDBQPR/_git/ios-app/pullrequest/3774610";
  assert.deepEqual(parsePrUrl(ado), { kind: "ado", url: ado, org: "sc-ado", project: "PDBQPR", repo: "ios-app", id: 3774610 });
  assert.throws(() => parsePrUrl("https://gitlab.com/a/b/-/merge_requests/1"), GraphError);
  assert.throws(() => parsePrUrl("not a url"), /is not a URL/);
});

test("release sources are validated before they reach a command line", () => {
  assert.deepEqual(parseRelease({ type: "npm", package: "@sc/kit", version: "1.2.3", registry: "https://r.example/npm/" }), { kind: "npm", package: "@sc/kit", version: "1.2.3", registry: "https://r.example/npm/" });
  assert.throws(() => parseRelease({ type: "npm", package: "kit", version: "^1.2.0" }), /exact version/);
  assert.throws(() => parseRelease({ type: "npm", package: "--evil", version: "1.0.0" }), /not valid/);
  assert.throws(() => parseRelease({ type: "git-tag", remote: "--upload-pack=x", tag: "v1" }), /not usable/);
  assert.throws(() => parseRelease({ type: "git-tag", remote: "origin", tag: "-v1" }), /not usable/);
  assert.throws(() => parseRelease({ type: "git-tag", remote: "origin", tag: "vgood~0" }), /not usable/);
  assert.deepEqual(parseRelease({ type: "git-tag", remote: "/tmp/r.git", tag: "v1.0.0" }), { kind: "git-tag", remote: "/tmp/r.git", tag: "v1.0.0" });
});

test("URLs with embedded credentials are refused wherever a URL is accepted", () => {
  assert.throws(() => parsePrUrl("https://user:pw@github.com/acme/kit/pull/1"), /must not contain credentials/);
  assert.throws(() => parsePrUrl("https://token@dev.azure.com/o/p/_git/r/pullrequest/1"), /must not contain credentials/);
  assert.throws(() => parseRelease({ type: "npm", package: "kit", version: "1.0.0", registry: "https://user:pw@r.example/npm/" }), /must not contain credentials/);
  assert.throws(() => parseRelease({ type: "npm", package: "kit", version: "1.0.0", registry: "https://token@r.example/npm/" }), /must not contain credentials/);
  assert.throws(() => parseRelease({ type: "git-tag", tag: "v1", remote: "https://user:pw@git.example/kit.git" }), /must not contain credentials/);
  assert.throws(() => parseRelease({ type: "git-tag", tag: "v1", remote: "https://token@git.example/kit.git" }), /must not contain credentials/);
  assert.deepEqual(parseRelease({ type: "git-tag", tag: "v1", remote: "ssh://git@git.example/kit.git" }), { kind: "git-tag", tag: "v1", remote: "ssh://git@git.example/kit.git" });
  assert.deepEqual(parseRelease({ type: "git-tag", tag: "v1", remote: "git@git.example:kit.git" }), { kind: "git-tag", tag: "v1", remote: "git@git.example:kit.git" });
});

test("clone paths must be absolute and commits hexadecimal", () => {
  assert.equal(parseClone("/work/kit"), "/work/kit");
  assert.throws(() => parseClone("kit"), /absolute path/);
  assert.equal(parseCommit(" ABCDEF1234 "), "abcdef1234");
  assert.throws(() => parseCommit("--all"), /hexadecimal/);
  assert.throws(() => parseCommit("abc"), /hexadecimal/);
});

test("GitHub PR state comes from gh and maps OPEN, CLOSED and MERGED into the default branch or elsewhere", async () => {
  const pr: PrSource = { kind: "github", url: "u", repo: "acme/kit", number: 7 };
  for (const [state, expected] of [["CLOSED", { state: "closed" }], ["OPEN", { state: "open" }]] as const) {
    const fake = upstream({ pr: { state, base: "main", defaultBranch: "main", commit: COMMIT } });
    assert.deepEqual(await prObservation(pr, { exec: scripted(fake), env: NO_ENV }), expected);
    assert.deepEqual(fake.calls.map((call) => call.args.slice(0, 2)), [["pr", "view"]], "the default branch is only read for merged PRs");
  }
  const merged = upstream({ pr: { state: "MERGED", base: "release/1.2", defaultBranch: "main", commit: COMMIT } });
  assert.deepEqual(await prObservation(pr, { exec: scripted(merged), env: NO_ENV }), { state: "merged", target: "release/1.2", defaultBranch: "main", commit: COMMIT });
  assert.deepEqual(merged.calls[0]!.args, ["pr", "view", "7", "--repo", "acme/kit", "--json", "state,baseRefName,mergeCommit"]);
  assert.deepEqual(merged.calls[1]!.args, ["repo", "view", "acme/kit", "--json", "defaultBranchRef"]);
});

const ADO: PrSource = { kind: "ado", url: "u", org: "sc-ado", project: "PDBQPR", repo: "ios-app", id: 9 };

test("Azure DevOps PR state: the PAT goes through a short-lived header file, never argv", async () => {
  const headers: { path: string; text: string }[] = [];
  const { exec, calls } = recorder((call) => {
    const path = call.args[call.args.indexOf("-H") + 1]!.slice(1);
    headers.push({ path, text: readFileSync(path, "utf8") });
    const url = call.args.at(-1)!;
    return url.includes("/pullrequests/")
      ? { stdout: `${JSON.stringify({ status: "completed", targetRefName: "refs/heads/main", lastMergeCommit: { commitId: COMMIT } })}\n200` }
      : { stdout: `${JSON.stringify({ defaultBranch: "refs/heads/main" })}\n200` };
  });
  const seen = await prObservation(ADO, { exec, env: { AZURE_DEVOPS_PAT: PAT, HTTPS_PROXY: "http://wrong:1" } });
  assert.deepEqual(seen, { state: "merged", target: "main", defaultBranch: "main", commit: COMMIT });
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.command, "curl");
    assert.ok(!JSON.stringify(call.args).includes(PAT), "PAT must not be in argv");
    assert.ok(!JSON.stringify(call.args).includes(Buffer.from(`:${PAT}`).toString("base64")), "encoded PAT must not be in argv");
    assert.equal(call.args[call.args.indexOf("--proxy") + 1], "http://127.0.0.1:7890");
    assert.equal(call.env?.AZURE_DEVOPS_PAT, undefined, "the PAT is not in the child environment either");
  }
  for (const header of headers) {
    assert.equal(header.text, `Authorization: Basic ${Buffer.from(`:${PAT}`).toString("base64")}\n`);
    assert.equal(existsSync(header.path), false, "header file is removed");
  }
  assert.ok(calls[0]!.args.at(-1)!.startsWith("https://dev.azure.com/sc-ado/PDBQPR/_apis/git/repositories/ios-app/pullrequests/9?"));
  assert.ok(calls[1]!.args.at(-1)!.startsWith("https://dev.azure.com/sc-ado/PDBQPR/_apis/git/repositories/ios-app?"));
});

test("Azure DevOps failures are reported without the PAT and the header file is still removed, also when curl itself fails", async () => {
  let headerPath = "";
  const http = recorder((call) => {
    headerPath = call.args[call.args.indexOf("-H") + 1]!.slice(1);
    return { stdout: "\n401" };
  });
  await assert.rejects(prObservation(ADO, { exec: http.exec, env: { AZURE_DEVOPS_PAT: PAT } }), /HTTP 401/);
  assert.equal(existsSync(headerPath), false);
  const crash = recorder((call) => {
    headerPath = call.args[call.args.indexOf("-H") + 1]!.slice(1);
    assert.ok(existsSync(headerPath), "the header file exists while curl runs");
    return Object.assign(new Error(`curl: (7) failed, header ${PAT}`), { code: 7 });
  });
  await assert.rejects(prObservation(ADO, { exec: crash.exec, env: { AZURE_DEVOPS_PAT: PAT } }), /curl: \(7\)/);
  assert.equal(existsSync(headerPath), false, "removed on the exception path");
  await assert.rejects(prObservation(ADO, { exec: http.exec, env: {} }), /AZURE_DEVOPS_PAT is not set/);
  assert.equal(redact(`oops ${PAT} and ${Buffer.from(`:${PAT}`).toString("base64")}`, { AZURE_DEVOPS_PAT: PAT }), "oops *** and ***");
});

test("Azure DevOps statuses map to merged (into the default branch or elsewhere), closed and open", async () => {
  const answer = (status: string, target = "refs/heads/main") =>
    recorder((call) =>
      call.args.at(-1)!.includes("/pullrequests/")
        ? { stdout: `${JSON.stringify({ status, targetRefName: target })}\n200` }
        : { stdout: `${JSON.stringify({ defaultBranch: "refs/heads/main" })}\n200` },
    );
  const env = { AZURE_DEVOPS_PAT: PAT };
  assert.deepEqual(await prObservation(ADO, { exec: answer("abandoned").exec, env }), { state: "closed" });
  assert.deepEqual(await prObservation(ADO, { exec: answer("active").exec, env }), { state: "open" });
  assert.deepEqual(await prObservation(ADO, { exec: answer("completed", "refs/heads/release/2").exec, env }), { state: "merged", target: "release/2", defaultBranch: "main" });
});

const TAG_COMMIT = "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222";
const PEELED = "cccc3333cccc3333cccc3333cccc3333cccc3333";
const TAG_RELEASE = { kind: "git-tag", tag: "v1.0.0" } as const;

test("a git tag counts as released only when the remote has it and it contains the delivery commit", async () => {
  const fake = upstream({ tagCommit: TAG_COMMIT });
  const found = await releaseObservation({ release: TAG_RELEASE, clone: CLONE, commit: COMMIT }, { exec: scripted(fake), env: NO_ENV });
  assert.deepEqual(found, { status: "contains", version: "tag v1.0.0" });
  assert.deepEqual(fake.calls.map((call) => call.args.join(" ")), [
    `-C ${CLONE} ls-remote --tags origin refs/tags/v1.0.0 refs/tags/v1.0.0^{}`,
    `-C ${CLONE} fetch --quiet --no-tags origin refs/tags/v1.0.0`,
    `-C ${CLONE} cat-file -e ${TAG_COMMIT}^{commit}`,
    `-C ${CLONE} merge-base --is-ancestor ${COMMIT} ${TAG_COMMIT}`,
  ]);
  assert.deepEqual(await releaseObservation({ release: TAG_RELEASE, clone: CLONE, commit: COMMIT }, { exec: scripted(upstream({ tagCommit: TAG_COMMIT, contains: false })), env: NO_ENV }), { status: "excludes", version: "tag v1.0.0", commit: COMMIT });
  const unproven = await releaseObservation({ release: TAG_RELEASE, clone: CLONE }, { exec: scripted(upstream({ tagCommit: TAG_COMMIT })), env: NO_ENV });
  assert.equal(unproven.status, "unproven");
  const fetchFails = recorder((call) => (call.args.includes("fetch") ? new Error("fatal: unable to access") : { stdout: `${TAG_COMMIT}\trefs/tags/v1.0.0\n` }));
  await assert.rejects(releaseObservation({ release: TAG_RELEASE, clone: CLONE, commit: COMMIT }, { exec: fetchFails.exec, env: NO_ENV }), /unable to access/);
});

test("only the remote counts: a tag that exists only in the clone is absent and nothing local is consulted", async () => {
  const fake = upstream({ tagCommit: null });
  assert.deepEqual(await releaseObservation({ release: { kind: "git-tag", tag: "vlocal" }, clone: CLONE, commit: COMMIT }, { exec: scripted(fake), env: NO_ENV }), { status: "absent" });
  assert.deepEqual(fake.calls.map((call) => call.args[2]), ["ls-remote"], "no fetch, rev-parse or ancestry test happens for a tag the remote does not have");
});

test("the remote listing is read for the exact ref name; refs that merely end like it are ignored and a peeled line wins", async () => {
  const decoy = `${"dddd4444".repeat(5)}\trefs/heads/x/refs/tags/v1.0.0`;
  const only = upstream({ decoys: [decoy] });
  assert.deepEqual(await releaseObservation({ release: TAG_RELEASE, clone: CLONE, commit: COMMIT }, { exec: scripted(only), env: NO_ENV }), { status: "absent" });
  assert.equal(remoteTagCommit(`${TAG_COMMIT}\trefs/tags/v1.0.0\n${PEELED}\trefs/tags/v1.0.0^{}\n${decoy}`, "v1.0.0"), PEELED, "an annotated tag is judged by the commit it points at");
  assert.equal(remoteTagCommit(`${TAG_COMMIT}\trefs/tags/v1.0.0`, "v1.0.0"), TAG_COMMIT);
  assert.equal(remoteTagCommit(`${TAG_COMMIT}\trefs/tags/v1.0.0.1`, "v1.0.0"), undefined);
  assert.equal(remoteTagCommit("garbage\trefs/tags/v1.0.0", "v1.0.0"), undefined);
});

test("tag names are exact: revision syntax, wildcards and anything git refuses are not accepted", () => {
  for (const bad of ["vgood~0", "vgood^", "v1^{}", "v1:x", "a..b", "@{u}", "@", "v*", "v?", "v[1]", "-v1", "v 1", "v1\n", "v1.lock", "v1.", "/v1", "v1/", "a//b", ".hidden", "a/.b", "back\\slash", ""]) {
    assert.throws(() => parseTagName(bad), /not usable/, JSON.stringify(bad));
    assert.throws(() => parseRelease({ type: "git-tag", tag: bad, remote: "origin" }), /not usable/, JSON.stringify(bad));
  }
  for (const good of ["v1.0.0", "release/2026.12", "kit-1.2.3-rc.1", "v1@2"]) assert.equal(parseTagName(good), good);
});

test("a tag commit that cannot be fetched, or a delivery commit the clone does not have, is unproven rather than released", async () => {
  const missing = recorder((call) => {
    if (call.args.includes("ls-remote")) return { stdout: `${TAG_COMMIT}\trefs/tags/v1.0.0\n` };
    if (call.args.includes("cat-file")) return Object.assign(new Error("fatal: Not a valid object name"), { code: 128 });
    return { stdout: "" };
  });
  const found = await releaseObservation({ release: TAG_RELEASE, clone: CLONE, commit: COMMIT }, { exec: missing.exec, env: NO_ENV });
  assert.equal(found.status, "unproven");
  const noCommitInClone = recorder((call) => {
    if (call.args.includes("ls-remote")) return { stdout: `${TAG_COMMIT}\trefs/tags/v1.0.0\n` };
    if (call.args.includes("merge-base")) return Object.assign(new Error("fatal: Not a valid commit name"), { code: 128 });
    return { stdout: "" };
  });
  assert.equal((await releaseObservation({ release: TAG_RELEASE, clone: CLONE, commit: COMMIT }, { exec: noCommitInClone.exec, env: NO_ENV })).status, "unproven");
});

test("without a clone a tag that the remote has is only reported as unproven", async () => {
  const release = { kind: "git-tag", tag: "v1.0.0", remote: "/tmp/r.git" } as const;
  const seen = upstream({ tagCommit: TAG_COMMIT });
  const found = await releaseObservation({ release, commit: COMMIT }, { exec: scripted(seen), env: NO_ENV });
  assert.equal(found.status, "unproven");
  assert.deepEqual(seen.calls[0]!.args, ["ls-remote", "--tags", "/tmp/r.git", "refs/tags/v1.0.0", "refs/tags/v1.0.0^{}"]);
  assert.deepEqual(await releaseObservation({ release }, { exec: scripted(upstream()), env: NO_ENV }), { status: "absent" });
});

test("an npm version is only recorded: it is validated but nothing ever queries it", () => {
  assert.deepEqual(parseRelease({ type: "npm", package: "@sc/kit", version: "1.2.3" }), { kind: "npm", package: "@sc/kit", version: "1.2.3" });
  const source = readFileSync(join(import.meta.dirname, "..", "server", "sources.ts"), "utf8");
  assert.ok(!/exec\(\s*["']npm["']/.test(source), "no npm command is run");
  assert.ok(!/gitHead/.test(source), "no gitHead lookup remains");
});

test("each child process gets the environment it needs; GH_TOKEN reaches gh only and nothing gets the Azure DevOps PAT", async () => {
  const secrets = { AZURE_DEVOPS_PAT: PAT, SOME_API_KEY: "k", AWS_SECRET_ACCESS_KEY: "a", PASEO_AGENT_ID: "x", NPM_TOKEN: "n", npm_config__authToken: "t" };
  const base = { PATH: "/usr/bin", HOME: "/home/me", GH_TOKEN: "gh", GITHUB_TOKEN: "gh2", npm_config_registry: "https://r.example/", SSH_AUTH_SOCK: "/s", ...secrets };
  assert.deepEqual(Object.keys(childEnv("git", base)).sort(), ["HOME", "PATH", "SSH_AUTH_SOCK"]);
  assert.deepEqual(Object.keys(childEnv("curl", base)).sort(), ["HOME", "PATH", "SSH_AUTH_SOCK"]);
  assert.deepEqual(Object.keys(childEnv("paseo", base, { PASEO_HOME: "/h" })).sort(), ["HOME", "PASEO_HOME", "PATH", "SSH_AUTH_SOCK"]);
  assert.deepEqual(Object.keys(childEnv("gh", base)).sort(), ["GITHUB_TOKEN", "GH_TOKEN", "HOME", "PATH", "SSH_AUTH_SOCK"].sort());

  const gh = upstream({ pr: { state: "MERGED", base: "main", defaultBranch: "main", commit: COMMIT } });
  await prObservation({ kind: "github", url: "u", repo: "a/b", number: 1 }, { exec: scripted(gh), env: base });
  const git = upstream({ tagCommit: TAG_COMMIT });
  await releaseObservation({ release: TAG_RELEASE, clone: CLONE, commit: COMMIT }, { exec: scripted(git), env: base });
  const calls = [...gh.calls, ...git.calls];
  assert.ok(calls.length >= 6);
  for (const call of calls) {
    for (const secret of Object.keys(secrets)) assert.equal(call.env?.[secret], undefined, `${call.command} must not see ${secret}`);
    assert.equal(call.env?.PATH, "/usr/bin", `${call.command} keeps PATH`);
    assert.equal(call.env?.GH_TOKEN, call.command === "gh" ? "gh" : undefined, `${call.command} and GH_TOKEN`);
  }
});

test("the Azure DevOps curl call gets no GH_TOKEN and no PAT in its environment", async () => {
  const { exec, calls } = recorder((call) => ({ stdout: call.args.at(-1)!.includes("/pullrequests/") ? `${JSON.stringify({ status: "active" })}\n200` : "" }));
  await prObservation(ADO, { exec, env: { AZURE_DEVOPS_PAT: PAT, GH_TOKEN: "gh", PATH: "/usr/bin" } });
  assert.deepEqual(Object.keys(calls[0]!.env ?? {}), ["PATH"]);
});
