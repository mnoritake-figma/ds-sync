// Code reader for SwiftUI that reads the Swift source directly with tree-sitter-swift (the parser
// that already reads the templates' output), without building anything: no Swift toolchain
// is needed. It returns the shape every reader returns (lib/code/index.mjs).
//
// What it reads for the component type (`component=`), in the template's `source=` file and in
// the files of the same module that name it after struct / class / enum / actor / protocol /
// extension / typealias (a plain text search first, then only those files are parsed; every
// parsed file is kept for the rest of the check):
//   - every init of the type at the minimum access level (`platform.minimumAccessLevel`, default
//     "public": the API other modules see), inits in
//     extensions of the type in any file of the module included; per parameter the argument label
//     (`_` = none), whether it has a default value (` = …`; a variadic parameter can be left out
//     too), whether its type is a function type (`->`, `@ViewBuilder` content included), and,
//     when the type is one enum, its cases (nested types and typealiases are looked up by name
//     the way Swift looks them up: the enclosing types first, then the module)
//   - the inits the compiler writes: the memberwise init of a struct without an init of its own
//     (stored properties in order; a `let` with a value is not a parameter, a `var` with a value
//     or an optional `var` can be left out; property wrappers by their wrapped value; computed and
//     static properties are not stored; its access level is the lowest of the stored properties',
//     at most internal), the default init of a class or actor, `init?(rawValue:)` of an enum with
//     raw values, and the inits a subclass without designated inits of its own inherits from a
//     superclass in the module (all of its designated inits, and so its convenience inits too)
//   - inits written in an extension of a protocol of the module that the type conforms to
//
// What it cannot read is not judged (status "unresolved" with a reason, a note in the report),
// never reported as drift: a type with an attached macro or a freestanding macro in its body (it
// may add inits), a class whose superclass is in another module (inherited inits), a type only
// extended here (declared in another module), a typealias to another module's type, and parts
// tree-sitter cannot parse. A parameter whose type is in another module (or is generic, an array,
// a closure …) accepts any value (null), as the TypeScript reader does. `#if` / `#elseif` / `#else`
// are read as if every branch were there: an init in any branch is a candidate, so a template that
// can call one of them is not reported; stored properties inside `#if` make the memberwise init
// unreadable (unresolved when it would count). A private / fileprivate property wrapper with an
// initial value, and a `let` with an initial value, do not take part in the memberwise init; when
// only initialized private / fileprivate vars (`= …`, optional, lazy) would lower its access level
// (that depends on the Swift version), it is unresolved.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const LEVEL = { private: 0, fileprivate: 1, internal: 2, package: 3, public: 4, open: 5 };
const TYPE_KINDS = new Set(["struct", "class", "enum", "actor"]);
// Directories that are build output or other people's code, never the module's own source.
const SKIP_DIRS = new Set([".build", ".swiftpm", "DerivedData", "Pods", "Carthage", "node_modules", "build", ".git"]);
const skipDir = (name) => SKIP_DIRS.has(name) || name.startsWith(".") || /Tests$/.test(name) || name.endsWith(".xcodeproj") || name.endsWith(".xcworkspace");
// Raw value types of an enum (`enum E: String`): the compiler adds `init?(rawValue:)`.
const RAW_TYPES = new Set(["String", "Character", "Int", "Int8", "Int16", "Int32", "Int64", "UInt", "UInt8", "UInt16", "UInt32", "UInt64", "Double", "Float", "CGFloat", "Float16", "Float80"]);
// Attributes on a type that are not macros (they add no init). Lowercase ones (@frozen,
// @available, @objc, @usableFromInline …) are the language's own.
const NOT_MACRO = new Set(["MainActor", "Observable", "Sendable", "preconcurrency"]);
// Property wrappers that are initialized without a value (init()); the memberwise init can leave them out.
const DEFAULT_WRAPPERS = new Set(["EnvironmentObject", "Namespace", "FocusState", "FocusedObject", "AccessibilityFocusState", "GestureState", "StateObject", "ObservedObject"]);
// Protocols of Apple's frameworks a class may list first (so the first entry is not a superclass).
const KNOWN_PROTOCOLS = new Set(["View", "ObservableObject", "Identifiable", "Equatable", "Hashable", "Codable", "Encodable", "Decodable", "Sendable", "CustomStringConvertible", "Comparable", "CaseIterable", "Error", "AnyObject"]);

let swiftParser;
function parser() {
  if (!swiftParser) {
    const require = createRequire(import.meta.url);
    const Parser = require("tree-sitter");
    swiftParser = new Parser();
    swiftParser.setLanguage(require("tree-sitter-swift"));
  }
  return swiftParser;
}

const strip = (s) => s.replace(/`/g, "");
const named = (n) => n?.namedChildren ?? [];
/** The text of a written type without generic arguments and whitespace: `Foo.Kind`. */
const typeName = (text) => strip(text.replace(/<[^>]*>/g, "").replace(/\s+/g, ""));

/**
 * `#if` / `#elseif` / `#else` / `#endif` (and `#warning`, `#error`) lines are blanked out before
 * parsing (tree-sitter-swift loses the enclosing type when they are inside it), so every branch is
 * parsed as if it were there. Returns the text and the rows that are inside a conditional block.
 */
function blankDirectives(text) {
  const lines = text.split("\n");
  const conditional = new Set();
  let depth = 0;
  lines.forEach((line, row) => {
    const m = /^\s*#(if|elseif|else|endif|warning|error|sourceLocation)\b/.exec(line);
    if (m) {
      if (m[1] === "if") depth++;
      else if (m[1] === "endif") depth = Math.max(0, depth - 1);
      lines[row] = line.replace(/[^\r]/g, " ");
      return;
    }
    if (depth > 0) conditional.add(row);
  });
  return { text: lines.join("\n"), conditional };
}

/** Access level written in the modifiers (`public`, `private(set)` is the setter's only). */
function accessOf(node) {
  for (const c of named(node)) {
    if (c.type !== "modifiers") continue;
    for (const m of named(c)) {
      if (m.type !== "visibility_modifier") continue;
      const v = /^(private|fileprivate|internal|package|public|open)\s*(\(\s*set\s*\))?$/.exec(m.text.trim());
      if (v && !v[2]) return LEVEL[v[1]];
    }
  }
  return null;
}

function modifiersOf(node) {
  const out = { attributes: [], unavailable: false, statics: false, convenience: false, lazy: false };
  for (const c of named(node)) {
    if (c.type !== "modifiers") continue;
    for (const m of named(c)) {
      if (m.type === "attribute") {
        const name = strip(named(m).find((x) => x.type === "user_type")?.text ?? m.text.replace(/^@/, "")).split("(")[0];
        const args = m.text.includes("(");
        out.attributes.push({ name, args });
        if (name === "available" && /\bunavailable\b/.test(m.text)) out.unavailable = true;
      } else if (m.type === "property_modifier" && /^(static|class)$/.test(m.text.trim())) out.statics = true;
      else if (m.type === "member_modifier" && m.text.trim() === "convenience") out.convenience = true;
      else if (m.type === "property_behavior_modifier" && m.text.trim() === "lazy") out.lazy = true;
    }
  }
  return out;
}

/** ERROR nodes outside function bodies and closures, where tree-sitter could not read a declaration. */
function errorsIn(node, out = []) {
  for (const c of named(node)) {
    if (c.type === "function_body" || c.type === "computed_property" || c.type === "lambda_literal" || c.type === "statements") continue;
    if (c.type === "ERROR") out.push(c.text);
    else errorsIn(c, out);
  }
  return out;
}

/** One parameter of an init: label, default, the written type. */
function readInit(node, conditional) {
  const labels = [];
  const defaults = [];
  const types = [];
  const children = node.children;
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (c.type !== "parameter") continue;
    const ext = c.childForFieldName("external_name");
    const names = c.childrenForFieldName("name");
    const internal = names.find((n) => n.type === "simple_identifier");
    const type = names.filter((n) => n.type !== "simple_identifier").at(-1);
    const label = strip((ext ?? internal)?.text ?? "_");
    labels.push(label === "_" ? null : label);
    const variadic = c.children.some((x) => x.type === "...");
    let j = i + 1;
    while (j < children.length && children[j].type === "comment") j++;
    defaults.push(variadic || children[j]?.type === "=");
    types.push(type?.text ?? "");
  }
  const broken = children.some((c) => c.type !== "function_body" && (c.type === "ERROR" || c.hasError));
  const mods = modifiersOf(node);
  return { labels, defaults, types, access: accessOf(node), unavailable: mods.unavailable, convenience: mods.convenience, broken, conditional };
}

function readProperty(node, conditional) {
  const mods = modifiersOf(node);
  const binding = named(node).find((c) => c.type === "value_binding_pattern")?.text.trim();
  const patterns = node.childrenForFieldName("name").filter((n) => n.type === "pattern");
  const typeNode = named(node.childForFieldName("type_annotation") ?? named(node).find((c) => c.type === "type_annotation")).at(-1);
  const computed = !!(node.childForFieldName("computed_value") ?? named(node).find((c) => c.type === "computed_property"));
  const hasValue = !!node.childForFieldName("value");
  const wrapper = mods.attributes.find((a) => /^[A-Z]/.test(a.name) && a.name !== "MainActor");
  return patterns.map((p) => ({
    name: strip(p.text.trim()),
    isLet: binding === "let",
    hasValue,
    optional: !!typeNode && (typeNode.type === "optional_type" || /^Optional</.test(typeNode.text) || /!$/.test(typeNode.text)),
    wrapper: wrapper ? { name: wrapper.name, args: wrapper.args } : null,
    lazy: mods.lazy,
    access: accessOf(node),
    type: typeNode?.text ?? "",
    computed,
    statics: mods.statics,
    conditional,
  }));
}

/** A struct / class / enum / actor / protocol / extension declaration and what it declares. */
function readDecl(node, parent, file, conditionalRows) {
  const kind = node.type === "protocol_declaration" ? "protocol" : node.childForFieldName("declaration_kind")?.text ?? "struct";
  const nameNode = node.childForFieldName("name");
  const name = typeName(nameNode?.text ?? "");
  const mods = modifiersOf(node);
  const decl = {
    kind,
    name,
    parent,
    file,
    access: accessOf(node),
    attributes: mods.attributes.map((a) => a.name),
    inherits: named(node).filter((c) => c.type === "inheritance_specifier").map((c) => typeName(c.text)),
    conditional: conditionalRows.has(node.startPosition.row),
    inits: [],
    stored: [],
    cases: [],
    rawValues: false,
    aliases: [],
    nested: [],
    macros: [],
    errors: [],
  };
  const body = node.childForFieldName("body") ?? named(node).find((c) => /_body$/.test(c.type));
  for (const m of named(body)) {
    const cond = conditionalRows.has(m.startPosition.row);
    if (m.type === "class_declaration" || m.type === "protocol_declaration") decl.nested.push(readDecl(m, decl, file, conditionalRows));
    else if (m.type === "init_declaration") {
      if (kind !== "protocol") decl.inits.push(readInit(m, cond));
    } else if (m.type === "property_declaration") decl.stored.push(...readProperty(m, cond));
    else if (m.type === "typealias_declaration") decl.aliases.push(readAlias(m, cond));
    else if (m.type === "enum_entry") {
      for (const n of m.childrenForFieldName("name")) if (n.type === "simple_identifier") decl.cases.push(strip(n.text));
      if (m.childForFieldName("raw_value")) decl.rawValues = true;
    } else if (m.type === "macro_invocation") decl.macros.push(`#${named(m)[0]?.text ?? ""}`);
    else if (m.type === "ERROR") decl.errors.push(m.text);
  }
  if (kind !== "protocol") decl.errors.push(...named(body).filter((m) => m.type !== "ERROR" && m.type !== "class_declaration").flatMap((m) => (m.type === "init_declaration" ? [] : errorsIn(m))));
  return decl;
}

function readAlias(node, conditional) {
  const target = named(node).filter((c) => !["modifiers", "type_identifier", "type_parameters", "comment"].includes(c.type)).at(-1);
  return { name: strip(node.childForFieldName("name")?.text ?? named(node).find((c) => c.type === "type_identifier")?.text ?? ""), access: accessOf(node), target: target?.text ?? "", conditional };
}

/**
 * The module the reader works in: files of one SwiftPM target (Sources/<Target>/…) when the
 * component's file is in one, else the whole repository. Holds the text index and the parsed files.
 */
class Module {
  constructor(root) {
    this.root = root;
    this.files = null;
    this.index = null; // declared or extended name → Set of files
    this.parsed = new Map(); // file → { decls, aliases, errors }
    this.registry = new Map(); // canonical name → { types: [], exts: [], aliases: [] }
  }

  list() {
    if (this.files) return this.files;
    const out = [];
    const walk = (dir) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (!skipDir(e.name)) walk(full);
        } else if (e.isFile() && e.name.endsWith(".swift") && e.name !== "Package.swift") out.push(full);
      }
    };
    walk(this.root);
    this.files = out;
    return out;
  }

  /** Text search, once per module: the names after struct / class / enum / actor / protocol / extension / typealias. */
  filesNaming(name) {
    if (!this.index) {
      this.index = new Map();
      for (const f of this.list()) {
        const text = fs.readFileSync(f, "utf8");
        for (const m of text.matchAll(/\b(?:struct|class|enum|actor|protocol|extension|typealias)\s+(`[^`]+`|[A-Za-z_][\w.]*)/g)) {
          for (const part of strip(m[1]).split(".")) {
            if (!this.index.has(part)) this.index.set(part, new Set());
            this.index.get(part).add(f);
          }
        }
      }
    }
    return [...(this.index.get(name) ?? [])];
  }

  parse(file) {
    if (this.parsed.has(file)) return this.parsed.get(file);
    const { text, conditional } = blankDirectives(fs.readFileSync(file, "utf8"));
    const tree = parser().parse(text);
    const out = { decls: [], errors: [] };
    const register = (canonical, slot, value) => {
      if (!this.registry.has(canonical)) this.registry.set(canonical, { types: [], exts: [], aliases: [] });
      this.registry.get(canonical)[slot].push(value);
    };
    const visit = (decl, prefix) => {
      const canonical = decl.kind === "extension" ? decl.name : prefix ? `${prefix}.${decl.name}` : decl.name;
      decl.canonical = canonical;
      register(canonical, decl.kind === "extension" ? "exts" : "types", decl);
      for (const a of decl.aliases) register(`${canonical}.${a.name}`, "aliases", { ...a, scope: canonical, owner: decl });
      for (const n of decl.nested) visit(n, canonical);
    };
    for (const n of named(tree.rootNode)) {
      if (n.type === "class_declaration" || n.type === "protocol_declaration") {
        const d = readDecl(n, null, file, conditional);
        out.decls.push(d);
        visit(d, "");
      } else if (n.type === "typealias_declaration") {
        const a = readAlias(n, conditional.has(n.startPosition.row));
        register(a.name, "aliases", { ...a, scope: "", owner: null });
      } else if (n.type === "ERROR") out.errors.push(n.text);
    }
    this.parsed.set(file, out);
    return out;
  }

  /** Parse every file that names one of the parts of `canonical` (Foo.Kind → files naming Foo or Kind). */
  ensure(canonical) {
    for (const part of canonical.split(".")) for (const f of this.filesNaming(part)) this.parse(f);
  }

  entry(canonical) {
    this.ensure(canonical);
    return this.registry.get(canonical) ?? null;
  }

  /** Errors tree-sitter reported near a name: in a file's top level or the type's own body. */
  errorsAbout(name) {
    const re = new RegExp(`\\b(?:init|${name.split(".").at(-1).replace(/[^\w]/g, "")})\\b`);
    const out = [];
    for (const f of this.filesNaming(name.split(".").at(-1))) for (const e of this.parse(f).errors) if (re.test(e)) out.push(e);
    return out;
  }
}

/**
 * Look a written type up the way Swift does from inside `scope` (a canonical type name, "" for the
 * module): the enclosing types from the innermost out, then the module. Typealiases are followed.
 * Returns { canonical, types, exts } of a declared type, { external: true } when the name is not
 * declared in the module, or null when it is not one plain type (generic, array, closure …).
 */
function lookup(mod, written, scope, hops = 0) {
  const text = written.trim().replace(/^(?:inout|some|any)\s+/, "").replace(/\s+/g, "");
  if (!/^`?[A-Za-z_][\w`]*`?(?:\.`?[A-Za-z_][\w`]*`?)*[?!]?$/.test(text) || hops > 8) return null;
  const parts = strip(text.replace(/[?!]$/, "")).split(".");
  const scopes = scope ? scope.split(".") : [];
  if (parts[0] === "Self" && scope) parts.splice(0, 1, ...scopes);
  let base = null;
  for (let i = scopes.length; i >= 0 && !base; i--) base = canonicalType(mod, [...scopes.slice(0, i), parts[0]].join("."), hops);
  if (!base) return { external: true, name: parts.join(".") };
  for (const p of parts.slice(1)) {
    if (base.external) return base;
    base = canonicalType(mod, `${base.canonical}.${p}`, hops) ?? { external: true, name: `${base.canonical}.${p}` };
  }
  return base;
}

function canonicalType(mod, canonical, hops) {
  const e = mod.entry(canonical);
  if (!e) return null;
  if (e.types.length) return { canonical, types: e.types, exts: e.exts };
  if (e.aliases.length) {
    const a = e.aliases[0];
    const r = lookup(mod, a.target, a.scope, hops + 1);
    return r ? { ...r, alias: a } : { external: true, name: canonical, alias: a, notSingle: true };
  }
  if (e.exts.length) return { external: true, name: canonical, extendedOnly: e.exts };
  return null;
}

/** Effective access level of a declared type: its own (or its context's default), capped by every enclosing type. */
function typeAccess(mod, t, seen = new Set()) {
  if (seen.has(t.canonical)) return LEVEL.internal;
  seen.add(t.canonical);
  let best = -1;
  for (const d of t.types) {
    let level = d.access;
    let cap = LEVEL.open;
    if (d.parent) {
      const p = d.parent;
      if (p.kind === "extension") {
        if (level === null) level = p.access ?? LEVEL.internal;
        const target = lookup(mod, p.name, "");
        cap = target && !target.external ? typeAccess(mod, target, seen) : LEVEL.open;
      } else {
        if (level === null) level = LEVEL.internal;
        cap = typeAccess(mod, { canonical: p.canonical, types: [p] }, seen);
      }
    } else if (level === null) level = LEVEL.internal;
    best = Math.max(best, Math.min(level, cap));
  }
  return best;
}

function memberDefault(decl) {
  return decl.kind === "extension" ? decl.access ?? LEVEL.internal : LEVEL.internal;
}

/** The enum cases a parameter type accepts, or null when any value of it is accepted. */
function casesOf(mod, written, scope, minimum) {
  const t = lookup(mod, written, scope);
  if (!t || t.external || !t.types.every((d) => d.kind === "enum")) return null;
  if (typeAccess(mod, t) < minimum) return null;
  const cases = t.types.flatMap((d) => d.cases);
  return cases.length ? new Set(cases) : null;
}

/** An unknown attribute on the type or an extension of it: an attached macro may add inits. */
function macrosOf(mod, decls) {
  const out = [];
  for (const d of decls) {
    out.push(...d.macros);
    for (const a of d.attributes) {
      if (!/^[A-Z]/.test(a) || NOT_MACRO.has(a)) continue;
      const t = lookup(mod, a, "");
      if (t && !t.external && t.types.some((x) => x.attributes.includes("globalActor"))) continue; // a global actor
      out.push(`@${a}`);
    }
  }
  return out;
}

/**
 * Inits of a type: [{ labels, defaults, types, scope, access, conditional, broken, implicit? }],
 * or { unresolved: reason }.
 */
function initsOf(mod, t, minimum, depth = 0) {
  const decls = t.types;
  const kind = decls[0].kind;
  const access = typeAccess(mod, t);
  const out = [];
  const add = (init, owner, level) => {
    if (init.unavailable) return;
    const effective = Math.min(init.access ?? memberDefault(owner), level);
    if (effective >= minimum) out.push({ ...init, scope: owner.kind === "extension" ? t.canonical : owner.canonical });
  };
  for (const d of decls) for (const i of d.inits) add(i, d, access);
  for (const e of t.exts) for (const i of e.inits) add(i, e, access);

  const own = decls.flatMap((d) => d.inits);
  const stored = decls.flatMap((d) => d.stored).filter((p) => !p.computed && !p.statics);
  if (kind === "struct" && !own.length) {
    // Memberwise init: private if a stored property is private, fileprivate if one is, else internal.
    // A private / fileprivate property wrapper with an initial value (`@State private var on = false`)
    // is left out of the memberwise init and does not lower its access level.
    // A `let` with an initial value is never a parameter and does not lower the access level either.
    const hiddenWrapper = (p) => p.wrapper && p.hasValue && (p.access ?? LEVEL.internal) < LEVEL.internal;
    const counted = stored.filter((p) => !hiddenWrapper(p) && !(p.isLet && p.hasValue));
    // "Initialized" as Swift counts it: `= …`, an optional `var` (nil by default), or `lazy`.
    const initialized = (p) => p.hasValue || (!p.isLet && p.optional) || p.lazy;
    const levelOf = (props) => Math.min(LEVEL.internal, ...props.map((p) => p.access ?? LEVEL.internal));
    const lowest = levelOf(counted);
    // Whether an initialized private / fileprivate var (`private var x = 0`, `private var y: Int?`)
    // lowers the access level depends on the Swift version, so when only such properties lower it,
    // the init is not judged (it would be a false "no init" otherwise).
    const certain = levelOf(counted.filter((p) => !initialized(p)));
    if (Math.min(certain, access) >= minimum && Math.min(lowest, access) < minimum) {
      return { unresolved: "初期値のある private / fileprivate の保存プロパティがあり、memberwise init の公開範囲が Swift の版によって変わる" };
    }
    const level = Math.min(lowest, access);
    if (level >= minimum) {
      if (stored.some((p) => p.conditional)) return { unresolved: "保存プロパティが #if の中にあり、memberwise init の引数を決められない" };
      const params = counted.filter((p) => !(p.isLet && p.hasValue) && !(p.wrapper && !p.hasValue && p.wrapper.args));
      out.push({
        labels: params.map((p) => p.name),
        defaults: params.map((p) => p.hasValue || p.lazy || (!p.isLet && p.optional) || (p.wrapper && DEFAULT_WRAPPERS.has(p.wrapper.name))),
        types: params.map((p) => p.type),
        scope: t.canonical,
        implicit: "memberwise",
      });
    }
  }
  if ((kind === "class" || kind === "actor") && !own.some((i) => !i.convenience)) {
    const first = decls.flatMap((d) => d.inherits)[0];
    const superclass = kind === "class" && first ? lookup(mod, first, "") : null;
    if (superclass && !superclass.external && superclass.types.every((d) => d.kind === "class")) {
      // A subclass with no designated init of its own inherits all of its superclass's designated
      // inits, and so implements them all and inherits its convenience inits too.
      if (depth > 5) return { unresolved: "継承の段が深すぎる" };
      const inherited = initsOf(mod, superclass, minimum, depth + 1);
      if (inherited.unresolved) return inherited;
      out.push(...inherited);
    } else if (superclass?.external && !KNOWN_PROTOCOLS.has(first) && !(superclass.types ?? []).length) {
      return { unresolved: `別のモジュールのクラス（${first}）から継承した init を読めない` };
    } else if (!own.length && stored.every((p) => p.hasValue || (!p.isLet && p.optional))) {
      // Default init: the type's access level, but internal for a public type.
      const level = access >= LEVEL.public ? LEVEL.internal : access;
      if (level >= minimum) out.push({ labels: [], defaults: [], types: [], scope: t.canonical, implicit: "default" });
    }
  }
  if (kind === "enum" && decls.some((d) => d.rawValues || RAW_TYPES.has(d.inherits[0]))) {
    if (access >= minimum) out.push({ labels: ["rawValue"], defaults: [false], types: [decls.find((d) => RAW_TYPES.has(d.inherits[0]))?.inherits[0] ?? ""], scope: t.canonical, implicit: "rawValue" });
  }
  // Inits written in an extension of a protocol of the module that the type conforms to.
  const seen = new Set();
  const protocols = [...decls, ...t.exts].flatMap((d) => d.inherits);
  while (protocols.length) {
    const name = protocols.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const p = lookup(mod, name, "");
    if (!p || p.external || !p.types.every((d) => d.kind === "protocol")) continue;
    const level = typeAccess(mod, p);
    for (const e of p.exts) for (const i of e.inits) if (!i.unavailable && Math.min(i.access ?? memberDefault(e), level) >= minimum) out.push({ ...i, scope: t.canonical, protocol: name });
    protocols.push(...p.types.flatMap((d) => d.inherits));
  }
  return out;
}

/** The module root of a file: Sources/<Target> when the file is under one, else the repository. */
function moduleRoot(repoDir, file) {
  const rel = path.relative(repoDir, file).split(path.sep);
  const i = rel.indexOf("Sources");
  return i >= 0 && rel.length > i + 2 ? path.join(repoDir, ...rel.slice(0, i + 2)) : repoDir;
}

/**
 * For each { id, file, name }, return { status, props, info, signatures } in the shape every reader
 * returns (lib/code/index.mjs). Options from the platform: minimumAccessLevel ("public" by default).
 */
export function readSwiftSource(repoDir, targets, platform = {}) {
  const minimum = LEVEL[platform.minimumAccessLevel ?? "public"];
  if (minimum === undefined) throw new Error(`minimumAccessLevel "${platform.minimumAccessLevel}" は Swift のアクセスレベルではない（${Object.keys(LEVEL).join("・")}）`);
  const modules = new Map();
  const out = {};
  for (const t of targets) {
    if (!t.file || !fs.existsSync(t.file)) {
      out[t.id] = { status: "missing" };
      continue;
    }
    const root = moduleRoot(repoDir, t.file);
    if (!modules.has(root)) modules.set(root, new Module(root));
    const mod = modules.get(root);
    mod.parse(t.file);
    out[t.id] = readType(mod, t.name, minimum);
  }
  return out;
}

function readType(mod, name, minimum) {
  const type = lookup(mod, name, "");
  if (!type) return { status: "unresolved", reason: `部品の名前（${name}）を型として読めない` };
  if (type.external) {
    if (type.extendedOnly) return { status: "unresolved", reason: `${name} は extension だけがあり、型の宣言が別のモジュールにある` };
    if (type.alias) return { status: "unresolved", reason: `typealias ${name} が別のモジュールの型（${type.alias.target}）を指している` };
    const errors = mod.errorsAbout(name);
    if (errors.length) return { status: "unresolved", reason: `${name} の宣言のあたりを tree-sitter-swift で読めない` };
    return { status: "no-export" };
  }
  if (!type.types.some((d) => TYPE_KINDS.has(d.kind))) return { status: "no-export" };
  if (typeAccess(mod, type) < minimum) return { status: "no-export" };
  const macros = macrosOf(mod, [...type.types, ...type.exts]);
  if (macros.length) return { status: "unresolved", reason: `マクロ（${[...new Set(macros)].join("・")}）が init を足すかもしれない` };
  const errors = [...type.types, ...type.exts].flatMap((d) => d.errors).filter((e) => /\binit\b/.test(e));
  if (errors.length || mod.errorsAbout(type.canonical).length) return { status: "unresolved", reason: `${name} の init のあたりを tree-sitter-swift で読めない` };
  const inits = initsOf(mod, type, minimum);
  if (inits.unresolved) return { status: "unresolved", reason: inits.unresolved };

  const props = {};
  const info = {};
  let signatures = [];
  for (const init of inits) {
    const { labels, defaults, types } = init;
    if (init.broken) signatures = null;
    else if (signatures) {
      signatures.push({
        params: labels.filter(Boolean),
        required: labels.filter((l, i) => l && !defaults[i]),
        requiredPositional: labels.filter((l, i) => !l && !defaults[i]).length,
        own: labels.filter(Boolean),
      });
    }
    labels.forEach((label, i) => {
      if (!label) return;
      const fn = types[i].includes("->");
      info[label] = info[label] ? { own: true, function: info[label].function && fn } : { own: true, function: fn };
      const values = casesOf(mod, types[i], init.scope, minimum);
      if (!(label in props)) props[label] = values;
      else if (props[label] && values) props[label] = new Set([...props[label], ...values]);
      else props[label] = null;
    });
  }
  return { status: "ok", props, info, indexed: false, ...(signatures ? { signatures } : {}) };
}
