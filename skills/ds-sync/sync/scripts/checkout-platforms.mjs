#!/usr/bin/env node
// platforms.json に並べたリポジトリのうち、"dir" を書いていないものを、作業フォルダの .platforms/<id>
// （$DS_SYNC_HOME/.platforms/<id>）に取ってくる（main の浅い clone）。取ってくるリポジトリは platforms.json にだけ書く。
// run も中で同じことをするので、ふだんは使わない（取ってくるところだけを動かしたいとき用）。
//
//   node <スキルのフォルダ>/sync/scripts/checkout-platforms.mjs [--out <dir>] [--install] [--codecheck <kind>] [--pair-branch <branch>]
//
//   --out <dir>             取ってくる先（既定は $DS_SYNC_HOME/.platforms。ds-sync.mjs が --repo・dir を省いたときに読む場所）
//   --pair-branch <branch>  そのリポジトリに同じ名前のブランチがあればそれを、無ければ main を取る
//                           （ds-sync と各リポジトリを同時に変えるときの確認用）
//   --codecheck <kind>      platforms.json の codeCheck がこの値のものだけを取る（例：swift-symbolgraph）
//   --install               取ったリポジトリに package-lock.json があれば npm ci する（TypeScript の型を読むため）
//
// 出力：標準出力の最後の行に "--repo <id>=<dir> ..."（ds-sync.mjs にそのまま渡せる。既定の場所なら省いてもよい）。
//       取ってきたリポジトリの一覧は標準エラーに出す（CI の補足は配布元の README の 15）。
// 認証：CHECKOUT_TOKEN（他の private リポジトリを読めるトークン。環境変数か、set-tokens.sh で保存したファイル・キーチェーン）か
//       GITHUB_TOKEN。無ければ git の設定（手元の認証）のまま。
import fs from "node:fs";
import path from "node:path";
import { checkoutPlatforms, fetchable } from "../lib/checkout.mjs";
import { expandHome, loadConfig, platformsDirOf } from "../lib/config.mjs";
import { applyTokens } from "../lib/tokens.mjs";

applyTokens(process.env); // CHECKOUT_TOKEN from the token file or the keychain when it is not in the environment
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
const outDir = path.resolve(opt("out") ? expandHome(opt("out")) : platformsDirOf());
let done;
try {
  done = checkoutPlatforms(fetchable(config, { onlyKind: opt("codecheck") }), {
    outDir,
    install: args.includes("--install"),
    pairBranch: opt("pair-branch") || "",
    log: (line) => console.error(line),
  });
} catch (e) {
  // The message of a git failure holds no command line and no token (lib/checkout.mjs gitError).
  console.error(`::error::${e.message}`);
  process.exit(1);
}
const line = done.map((d) => `--repo ${d.id}=${path.relative(process.cwd(), d.dir) || "."}`).join(" ");
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `repo_args=${line}\n`);
if (done.length) {
  const md = `### 取ってきたリポジトリ\n${done.map((d) => `- ${d.name}（${d.repo}）: ${d.ref}`).join("\n")}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.error(md);
}
console.log(line);
