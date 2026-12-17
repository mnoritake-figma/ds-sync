#!/usr/bin/env node
// Run after `figma connect publish ... 2>&1 | tee publish.log` in a platform's repository.
//   node <skill folder>/sync/scripts/ui-mappings.mjs publish.log [--repo <owner/name>]
// Without --repo / GITHUB_REPOSITORY / a token it only prints what it found. With them it opens,
// updates or closes one issue in that repository (DS_SYNC_GITHUB_TOKEN or GITHUB_TOKEN, Issues: write).
// No npm install needed: only Node built-ins.
import fs from "node:fs";
import { iconNodeIds, parseUiMappingWarning, syncUiMappingIssue } from "../lib/ui-mappings.mjs";
import { applyTokens } from "../lib/tokens.mjs";

applyTokens(process.env); // DS_SYNC_GITHUB_TOKEN from the token file or the keychain when it is not in the environment

const args = process.argv.slice(2);
const logFile = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--repo");
const repo = (args.includes("--repo") ? args[args.indexOf("--repo") + 1] : undefined) ?? process.env.GITHUB_REPOSITORY;
if (!logFile || !fs.existsSync(logFile)) {
  console.log("::notice::公開のログが無いので、画面で付けた接続の確認を飛ばします。");
  process.exit(0);
}
const log = fs.readFileSync(logFile, "utf8");
if (!/Successfully uploaded to Figma/.test(log)) {
  console.log("::notice::公開が成功していないので、画面で付けた接続の確認を飛ばします。");
  process.exit(0);
}
const label = /Using label "([^"]+)"/.exec(log)?.[1] ?? "default";
const found = parseUiMappingWarning(log);
const summary = (md) => {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
  console.log(md);
};

if (found?.nodes.length) {
  const msg = `Figma の画面で付けた「${label}」の接続が ${found.nodes.length} 件あり、テンプレートで上書きされませんでした。`;
  console.log(`::warning::${msg}`);
  summary(`### 画面で付けた接続\n${msg}\n${found.nodes.map((n) => `- ${n.name} (${n.nodeId})`).join("\n")}`);
} else {
  summary("### 画面で付けた接続\n公開を阻んだ接続はありません。");
}
if (!repo || !(process.env.DS_SYNC_GITHUB_TOKEN || process.env.GITHUB_TOKEN)) {
  console.log("::notice::--repo（か GITHUB_REPOSITORY）と GitHub のトークンが無いので、Issue にはしません。");
  process.exit(0);
}
const icons = await iconNodeIds(process.cwd());
const result = await syncUiMappingIssue({ repo, label, found, icons });
console.log(`Issue: ${result}`);
