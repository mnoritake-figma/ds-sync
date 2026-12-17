// One entry point for the code side of every platform. Each reader reads a component's API (the
// TypeScript checker; for Swift the source with tree-sitter-swift, or a committed symbol graph)
// and returns the same shape, so the rules in check.mjs do not depend on the language:
//   { [templateId]: { status: "ok" | "missing" | "no-export" | "not-component" | "unresolved",
//                     props: { [argument]: Set<value> | null }, indexed, reason? } }
import path from "node:path";
import { readTypeScript } from "./typescript.mjs";
import { readSwiftSymbolGraph } from "./swift-symbolgraph.mjs";
import { readSwiftSource } from "./swift-source.mjs";
import { checkSwiftImports, checkTypeScriptImports } from "./imports.mjs";

const READERS = {
  typescript: (repoDir, targets) => readTypeScript(repoDir, targets),
  "swift-source": (repoDir, targets, platform) => readSwiftSource(repoDir, targets, platform),
  "swift-symbolgraph": (repoDir, targets, platform) => readSwiftSymbolGraph(repoDir, targets, platform),
};

export const codeCheckKinds = Object.keys(READERS);

/** Map a template's `source=` GitHub URL to a file in the repository checkout. */
export function sourcePath(repoDir, sourceUrl) {
  const m = /\/blob\/[^/]+\/(.+)$/.exec(sourceUrl ?? "");
  return m ? path.join(repoDir, m[1]) : null;
}

/** targets: [{ id, file, name }] where name is the component the template's example calls. */
export function readCodeApi(platform, repoDir, targets) {
  const reader = READERS[platform.codeCheck];
  if (!reader) throw new Error(`unknown codeCheck "${platform.codeCheck}" (known: ${codeCheckKinds.join(", ")})`);
  return reader(repoDir, targets, platform);
}

const IMPORT_READERS = {
  typescript: (repoDir, templates) => checkTypeScriptImports(repoDir, templates),
  "swift-source": (repoDir, templates, platform) => checkSwiftImports(repoDir, templates, platform),
  "swift-symbolgraph": (repoDir, templates, platform) => checkSwiftImports(repoDir, templates, platform),
};

/** templates: [{ nodeId, run }] → { [nodeId]: { problems: [{ statement, module, name? }], unresolved: [module] } } */
export function checkImports(platform, repoDir, templates) {
  const reader = IMPORT_READERS[platform.codeCheck];
  return reader ? reader(repoDir, templates, platform) : {};
}
