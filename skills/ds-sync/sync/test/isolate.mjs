// Imported first by every test file: HOME, the work folder (DS_SYNC_HOME, where run's lock is too) and
// the token file (DS_SYNC_TOKENS_FILE) point into a temporary folder, so no test reads or writes the
// real ~/ds-sync or ~/.config/ds-sync. DS_SYNC_CONFIG, DS_SYNC_STATE_DIR and the tokens of the shell
// (GITHUB_TOKEN included) are dropped too (a test that needs them sets its own).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const testHome = fs.mkdtempSync(path.join(os.tmpdir(), "ds-home-"));
process.env.HOME = testHome;
process.env.DS_SYNC_HOME = path.join(testHome, "ds-sync");
// The real keychain is never read (tests that need one pass a fake `security`), and the token file is
// one in the temporary folder that does not exist (tests that need one write their own).
process.env.DS_SYNC_KEYCHAIN = "0";
process.env.DS_SYNC_TOKENS_FILE = path.join(testHome, ".config", "ds-sync", "tokens.env");
for (const k of ["DS_SYNC_CONFIG", "DS_SYNC_STATE_DIR", "DS_SYNC_BASELINE_REF", "DS_SYNC_BASELINE_REPO", "DS_SYNC_BASELINE_PATH", "FIGMA_TOKEN", "NOTION_TOKEN", "NOTION_DATA_SOURCE_ID", "CHECKOUT_TOKEN", "GITHUB_TOKEN", "DS_SYNC_GITHUB_TOKEN", "DS_SYNC_LOCK_MAX_HOURS"]) delete process.env[k];
// git without the user's global settings needs an identity for the commits some tests make.
for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" })) process.env[k] ??= v;
// No test talks to the network: a fetch that a test did not replace fails loudly.
globalThis.fetch = async (url) => {
  throw new Error(`テストが通信しようとした（fetch を差し替えていない）: ${url}`);
};
