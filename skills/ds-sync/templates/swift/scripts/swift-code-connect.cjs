// Code Connect CLI for a SwiftUI repository whose connections are parserless templates (*.figma.ts):
// the official template-only entry point, so the CLI does not try to infer anything with the
// legacy Swift parser. Use it as `node scripts/swift-code-connect.cjs connect parse|publish|unpublish …`
// in place of `npx figma connect …`.
// Needs @figma/code-connect in the repository's devDependencies.
const { createRequire } = require('node:module');
const packageRequire = createRequire(require.resolve('@figma/code-connect'));
const { Command } = packageRequire('commander');
const { addCodeConnectCommandsToProgram } = require('@figma/code-connect/cli-commands-template');
const program = new Command();
addCodeConnectCommandsToProgram(program);
program.parseAsync(process.argv).catch(error => { console.error(error.message); process.exitCode = 1; });
