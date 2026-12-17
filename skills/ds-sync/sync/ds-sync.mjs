#!/usr/bin/env node
// ds-sync: deterministic drift check between the Figma library and the Code Connect templates
// of the repositories listed in platforms.json. See README.md.
//   node <skill folder>/sync/ds-sync.mjs <doctor|run|poll|snapshot|check|pr-check|parse-check|notion|issues|notion-setup> [options]
// The settings and the state are in the work folder (DS_SYNC_HOME, default ~/ds-sync; lib/config.mjs).
// Tokens: the environment, else the token file, else the macOS keychain (scripts/set-tokens.sh; lib/tokens.mjs).
// This file only parses the command, checks what a command cannot go without, and loads the
// command: the checker itself (lib/commands.mjs) needs the npm dependencies, doctor does not.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, relativeLocations, relativeLocationsMessage } from "./lib/config.mjs";
import { applyTokens } from "./lib/tokens.mjs";

export { baselineRef, readBaseline } from "./lib/baseline.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const COMMANDS = ["doctor", "run", "poll", "snapshot", "check", "pr-check", "parse-check", "notion", "issues", "notion-setup"];

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  if (!COMMANDS.includes(command)) {
    console.error(`usage: ds-sync <${COMMANDS.join("|")}> [options]`);
    return 2;
  }
  const { doctor, formatDoctor, installHint, missingDependencies, preflight } = await import("./lib/doctor.mjs");
  if (command === "doctor") {
    const result = await doctor({ syncDir: here, args, offline: args.includes("--offline") });
    console.log(formatDoctor(result));
    return result.failed ? 1 : 0;
  }
  // A relative DS_SYNC_HOME (…) is read from the current directory: doctor makes it 要対応, the others warn.
  const relative = relativeLocations(process.env);
  if (relative.length) console.error(`::warning::${relativeLocationsMessage(relative)}`);
  // Every command reads the tokens from the environment; fill in the ones saved in the token file or
  // the keychain (a token file that others can read is warned about, not refused).
  applyTokens(process.env);
  // What a command cannot go without: settings, dependencies (and for run, the Figma token).
  const problems = command === "run" ? preflight({ syncDir: here }) : [];
  if (command !== "run") {
    try {
      loadConfig();
    } catch (e) {
      problems.push(e.message);
    }
    const missing = missingDependencies(here);
    if (missing.length) problems.push(`依存が入っていません（${missing.join("・")}）。${installHint(here)} を実行してください。`);
  }
  if (problems.length) {
    for (const p of problems) console.error(`::error::${p}`);
    console.error(`（node ${path.join(here, "ds-sync.mjs")} doctor で、ほかの項目もまとめて確かめられます）`);
    return 2;
  }
  const config = loadConfig();
  try {
    if (command === "run") {
      const { runCommand } = await import("./lib/runner.mjs");
      return await runCommand({ config, args });
    }
    if (command === "notion-setup") {
      const { notionSetup } = await import("./lib/notion-setup.mjs");
      await notionSetup({ config, args });
      return 0;
    }
    const cmd = await import("./lib/commands.mjs");
    cmd.init({ config, args });
    await cmd.commands[command]();
    return process.exitCode ?? 0;
  } catch (e) {
    console.error(`::error::${e.message}`);
    // A person's mistake in what they asked for (notion-setup without --parent, …): the reason and the
    // fix are in the message, and it is a setup error (2), not a failure while running.
    if (e.exitCode === 2) return 2;
    console.error(e.stack);
    return 1;
  }
}

// Run as a command (not when a test imports baselineRef).
if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) process.exit(await main());
