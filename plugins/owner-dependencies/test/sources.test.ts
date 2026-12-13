import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { GraphError, type PrSource } from "../server/graph.ts";
import { isReleased, parsePrUrl, parseRelease, prState, redact, type Exec } from "../server/sources.ts";

const PAT = "s3cr3t-pat-value";

interface Call {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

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
  assert.deepEqual(parseRelease({ type: "git-tag", remote: "/tmp/r.git", tag: "v1.0.0" }), { kind: "git-tag", remote: "/tmp/r.git", tag: "v1.0.0" });
});

test("GitHub PR state comes from gh and maps MERGED, CLOSED and OPEN", async () => {
  const pr: PrSource = { kind: "github", url: "u", repo: "acme/kit", number: 7 };
  for (const [raw, expected] of [["MERGED", "merged"], ["CLOSED", "closed"], ["OPEN", "open"]] as const) {
    const { exec, calls } = recorder(() => ({ stdout: JSON.stringify({ state: raw }) }));
    assert.equal(await prState(pr, { exec, env: {} }), expected);
    assert.deepEqual(calls[0], { command: "gh", args: ["pr", "view", "7", "--repo", "acme/kit", "--json", "state"], env: { GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } });
  }
});

test("Azure DevOps PR state: the PAT goes through a short-lived header file, never argv", async () => {
  const pr: PrSource = { kind: "ado", url: "u", org: "sc-ado", project: "PDBQPR", repo: "ios-app", id: 9 };
  let headerText = "";
  let headerPath = "";
  const { exec, calls } = recorder((call) => {
    headerPath = call.args[call.args.indexOf("-H") + 1]!.slice(1);
    headerText = readFileSync(headerPath, "utf8");
    return { stdout: `${JSON.stringify({ status: "completed" })}\n200` };
  });
  const state = await prState(pr, { exec, env: { AZURE_DEVOPS_PAT: PAT, HTTPS_PROXY: "http://wrong:1" } });
  assert.equal(state, "merged");
  const call = calls[0]!;
  assert.equal(call.command, "curl");
  assert.ok(!JSON.stringify(call.args).includes(PAT), "PAT must not be in argv");
  assert.ok(!JSON.stringify(call.args).includes(Buffer.from(`:${PAT}`).toString("base64")), "encoded PAT must not be in argv");
  assert.equal(headerText, `Authorization: Basic ${Buffer.from(`:${PAT}`).toString("base64")}\n`);
  assert.equal(existsSync(headerPath), false, "header file is removed");
  assert.equal(call.args[call.args.indexOf("--proxy") + 1], "http://127.0.0.1:7890");
  assert.ok(call.args.at(-1)!.startsWith("https://dev.azure.com/sc-ado/PDBQPR/_apis/git/repositories/ios-app/pullrequests/9?"));
});

test("Azure DevOps failures are reported without the PAT and the header file is still removed", async () => {
  const pr: PrSource = { kind: "ado", url: "u", org: "o", project: "p", repo: "r", id: 1 };
  let headerPath = "";
  const { exec } = recorder((call) => {
    headerPath = call.args[call.args.indexOf("-H") + 1]!.slice(1);
    return { stdout: "\n401" };
  });
  await assert.rejects(prState(pr, { exec, env: { AZURE_DEVOPS_PAT: PAT } }), /HTTP 401/);
  assert.equal(existsSync(headerPath), false);
  await assert.rejects(prState(pr, { exec, env: {} }), /AZURE_DEVOPS_PAT is not set/);
  assert.equal(redact(`oops ${PAT} and ${Buffer.from(`:${PAT}`).toString("base64")}`, { AZURE_DEVOPS_PAT: PAT }), "oops *** and ***");
});

test("Azure DevOps statuses map to merged, closed and open", async () => {
  const pr: PrSource = { kind: "ado", url: "u", org: "o", project: "p", repo: "r", id: 1 };
  for (const [status, expected] of [["completed", "merged"], ["abandoned", "closed"], ["active", "open"]] as const) {
    const { exec } = recorder(() => ({ stdout: `${JSON.stringify({ status })}\n200` }));
    assert.equal(await prState(pr, { exec, env: { AZURE_DEVOPS_PAT: PAT } }), expected);
  }
});

test("a git tag counts as released when the remote lists it", async () => {
  const release = { kind: "git-tag", remote: "/tmp/r.git", tag: "v1.0.0" } as const;
  const found = recorder(() => ({ stdout: "abc123\trefs/tags/v1.0.0\n" }));
  assert.equal(await isReleased(release, { exec: found.exec, env: {} }), true);
  assert.deepEqual(found.calls[0]!.args, ["ls-remote", "--tags", "/tmp/r.git", "refs/tags/v1.0.0", "refs/tags/v1.0.0^{}"]);
  assert.equal(await isReleased(release, { exec: recorder(() => ({ stdout: "" })).exec, env: {} }), false);
  await assert.rejects(isReleased(release, { exec: recorder(() => new Error("fatal: unable to access")).exec, env: {} }), /unable to access/);
});

test("an npm version counts as released only when the registry returns exactly it", async () => {
  const release = { kind: "npm", package: "@sc/kit", version: "1.2.3", registry: "https://r.example/npm/" } as const;
  const found = recorder(() => ({ stdout: "1.2.3\n" }));
  assert.equal(await isReleased(release, { exec: found.exec, env: {} }), true);
  assert.deepEqual(found.calls[0]!.args, ["view", "@sc/kit@1.2.3", "version", "--registry", "https://r.example/npm/"]);
  assert.equal(await isReleased(release, { exec: recorder(() => ({ stdout: "" })).exec, env: {} }), false);
  const notFound = Object.assign(new Error("Command failed"), { stderr: "npm error code E404" });
  assert.equal(await isReleased(release, { exec: recorder(() => notFound).exec, env: {} }), false);
  const broken = Object.assign(new Error("Command failed"), { stderr: "npm error code ECONNREFUSED" });
  await assert.rejects(isReleased(release, { exec: recorder(() => broken).exec, env: {} }), /Command failed/);
});
