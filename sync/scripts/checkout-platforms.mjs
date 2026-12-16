#!/usr/bin/env node
// platforms.json に並べたリポジトリのうち、照合役のリポジトリにあるもの（"dir" を書いたもの、GITHUB_REPOSITORY と同じもの）以外を
// .platforms/<id> に取ってくる（main の浅い clone）。取ってくるリポジトリは platforms.json にだけ書く。
//
//   node sync/scripts/checkout-platforms.mjs [--out <dir>] [--install] [--codecheck <kind>] [--pair-branch <branch>]
//
//   --out <dir>             取ってくる先（既定は照合役のルートの .platforms。ds-sync.mjs が --repo を省いたときに読む場所）
//   --pair-branch <branch>  そのリポジトリに同じ名前のブランチがあればそれを、無ければ main を取る
//                           （照合役と各リポジトリを同時に変えるときの確認用）
//   --codecheck <kind>      platforms.json の codeCheck がこの値のものだけを取る（例：swift-symbolgraph）
//   --install               取ったリポジトリに package-lock.json があれば npm ci する（TypeScript の型を読むため）
//
// 出力：標準出力の最後の行に "--repo <id>=<dir> ..."（ds-sync.mjs にそのまま渡せる。既定の場所なら省いてもよい）。
//       取ってきたリポジトリの一覧は標準エラーに出す。GitHub Actions では GITHUB_OUTPUT の repo_args にも書く。
// 認証：CHECKOUT_TOKEN（他の private リポジトリを読めるトークン）か GITHUB_TOKEN。無ければ git の設定（手元の認証）のまま。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkoutPlatforms, fetchable } from "../lib/checkout.mjs";
import { loadConfig } from "../lib/config.mjs";

let config;
try {
  config = loadConfig();
} catch (e) {
  console.error(`::error::${e.message}`);
  process.exit(2);
}
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
// 照合役のリポジトリのルートの .platforms/（ds-sync.mjs が --repo を省いたときに読む場所）
const hubRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const outDir = path.resolve(opt("out") ?? path.join(hubRoot, ".platforms"));
const done = checkoutPlatforms(fetchable(config, { onlyKind: opt("codecheck") }), {
  outDir,
  install: args.includes("--install"),
  pairBranch: opt("pair-branch") || "",
  log: (line) => console.error(line),
});
const line = done.map((d) => `--repo ${d.id}=${path.relative(process.cwd(), d.dir) || "."}`).join(" ");
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `repo_args=${line}\n`);
if (done.length) {
  const md = `### 取ってきたリポジトリ\n${done.map((d) => `- ${d.name}（${d.repo}）: ${d.ref}`).join("\n")}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.error(md);
}
console.log(line);
