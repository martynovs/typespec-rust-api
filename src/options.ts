/** The options of the emitter: what they are, how they are written in `tspconfig.yaml`, and the check that turns them into a `Config`. */
import type { JSONSchemaType } from "@typespec/compiler";
import type { Config, ExtensionExpr, TypeMapEntry } from "./config.js";
import { inlineSchema } from "./schema.js";
import { isCSharpKeyword } from "./csharp/names.js";
import { isKeyword } from "./rust.js";

export interface EmitterOptions {
  /**
   * Where the Rust files go (`types.rs`, and `axum.rs`, `client.rs`, `irpc.rs` as asked): setting it writes them. Without it there are no Rust files, and none of the options of the
   * Rust files are taken. At least one of this and `ts-output-dir` is needed: `emitter-output-dir` is not used. A relative path is from the project root; `{project-root}` and `{output-dir}` are filled in.
   */
  "rust-output-dir"?: string;
  /**
   * Where `schemas.ts` (the wire types as zod schemas), `client.ts` (a ky client that checks each request and response against them) and `utils.ts` go: setting it writes them.
   * A relative path is from the project root; `{project-root}` and `{output-dir}` are filled in.
   */
  "ts-output-dir"?: string;
  /**
   * Where `utils.ts` (the errors and helpers every client imports, the same for every contract) goes, when it is not `ts-output-dir`: contracts written to directories of their own
   * share one, and each `client.ts` imports it from there. Needs `ts-output-dir`; the same directory for every contract, written by one version of the emitter.
   */
  "ts-utils-dir"?: string;
  /**
   * Where the C# files go: setting it writes the types of the operations (one file for each, `<namespace>/<Name>.cs`) and, for each operation, its request, the results
   * it may answer with and the endpoint base class of FastEndpoints. A relative path is from the project root; `{project-root}` and `{output-dir}` are filled in.
   */
  "cs-output-dir"?: string;
  /** With `cs-output-dir`: the namespace a contract's own types go behind. The namespaces of types several contracts share (outside the `@service` namespace) keep their own name. */
  "cs-namespace-prefix"?: string;
  /** With `cs-output-dir`: whether the descriptions of the contract are written as documentation comments. Default `true`. */
  "cs-docs"?: boolean;
  /** Rust path of the module that holds `types.rs`. Default `crate::types`. */
  "types-path"?: string;
  /** Rust path of the type handlers refuse with (`IntoResponse`, `From<StatusCode>`). Default: one `axum.rs` defines. */
  "refusal-type"?: string;
  /** Rust path of the function that refuses a request that cannot be read: `fn(StatusCode, &'static str) -> Refused`. Default: a text answer. */
  "reject-with"?: string;
  /** Whether `axum.rs` is written: the endpoints. Default `true`; `false` needs `document: none` (the document is the server's). */
  server?: boolean;
  /** Whether `client.rs` is written: a client of the contract, over a `Transport` the application implements. Default `false`. */
  client?: boolean;
  /** The most of a response body the client reads (and of one line of an event stream); a longer one is an error. Default 16777216. */
  "client-max-body-bytes"?: number;
  /** Whether `client.rs` also has a `Reqwest` transport (needs `client`). Default `false`. */
  "client-reqwest"?: boolean;
  /** Rust path of the module that holds `client.rs`, from the crate (`crate::...`). Default `crate::client`. */
  "client-path"?: string;
  /** Whether `irpc.rs` is written: the contract as an irpc protocol over the client's `Api` (needs `client`). Default `false`. */
  irpc?: boolean;
  /** Whether a type derives `Eq` when every part of it is `Eq` (no float, and each type of the `type-map` says it is). Default `false`. */
  "derive-eq"?: boolean;
  /** The longest query string a generated handler parses. Default 4096. */
  "max-query-bytes"?: number;
  /** How deep a JSON request body may nest (`{` and `[`) before it is parsed. Default 32. */
  "max-json-depth"?: number;
  "max-upload-bytes"?: number;
  "max-form-field-bytes"?: number;
  "max-form-parts"?: number;
  /** The most `&`-separated pairs a generated handler parses. Default 64. */
  "max-query-pairs"?: number;
  /** `forbid` (default) fails the emit for a response with no named shape; `allow` types it `serde_json::Value`. */
  "untyped-responses"?: "forbid" | "allow";
  /** With `ts-output-dir` or `cs-output-dir`: leave out each operation the TypeScript or C# writers cannot carry (a warning names it and says why) instead of failing the emit. Default `false`. */
  "skip-unsupported-operations"?: boolean;
  /** `derived` (default): the document utoipa's derives write. `typespec`: schemas written by hand to match `@typespec/openapi3` exactly. `none`: no document, and the generated code does not use utoipa. */
  document?: "derived" | "typespec" | "none";
  /** With `document: typespec`, how an enum is written, as the option of `@typespec/openapi3` of this name: `default` (one `enum`), or `annotated` (a `oneOf` of `const` members, with their `@summary` and `@doc`). */
  "enum-strategy"?: "default" | "annotated";
  /** Whether a JSON body is read only from a request whose `Content-Type` is JSON. Default `true`. */
  "require-json-content-type"?: boolean;
  /**
   * Types the contract names that the application writes itself: the contract's name (`Name`, or `Namespace::Name` when types of that name are in
   * more than one namespace) to the Rust path, or `{ path, eq, partial-eq, inline, schema }`. The emitter writes no type for it; every reference names the path.
   */
  "type-map"?: Record<string, string | { path: string; eq?: boolean; "partial-eq"?: boolean; inline?: boolean; schema?: "contract" }>;
  /**
   * Extensions of an operation the application reads at compile time: an extension's name (`x-guard`) to the macro that makes a value
   * of its JSON (`macro!({"scope": "read"})`), the type of that value, the name of the constant each operation's module holds it
   * in, and the name of the method of `Operation` that returns it.
   */
  "extension-expr"?: Record<string, { macro: string; type: string; const: string; accessor: string; required?: boolean }>;
}

const extensionExprSchema = {
  type: "object",
  nullable: true,
  description: "Extensions of an operation the application reads at compile time: the extension's name to { macro, type, const, accessor, required }.",
  additionalProperties: {
    type: "object",
    properties: {
      macro: { type: "string" },
      type: { type: "string" },
      const: { type: "string" },
      accessor: { type: "string" },
      required: { type: "boolean", nullable: true },
    },
    required: ["macro", "type", "const", "accessor"],
    additionalProperties: false,
  },
};

const typeMapSchema = {
  type: "object",
  nullable: true,
  description: "Types the application writes itself: the contract's name to a Rust path, or to { path, eq, partial-eq, inline, schema }.",
  additionalProperties: {
    anyOf: [
      { type: "string" },
      { type: "object", properties: { path: { type: "string" }, eq: { type: "boolean", nullable: true }, "partial-eq": { type: "boolean", nullable: true }, inline: { type: "boolean", nullable: true }, schema: { type: "string", enum: ["contract", null as never], nullable: true } }, required: ["path"], additionalProperties: false },
    ],
  },
};

export const options: JSONSchemaType<EmitterOptions> = {
  type: "object",
  additionalProperties: false,
  properties: {
    "rust-output-dir": { type: "string", nullable: true, description: "Where the Rust files go; setting it writes them. emitter-output-dir is not used: set this and/or ts-output-dir." },
    "ts-utils-dir": { type: "string", nullable: true, description: "Where utils.ts goes when it is shared by contracts written to directories of their own; each client.ts imports it from there." },
    "ts-output-dir": { type: "string", nullable: true, description: "Where schemas.ts (zod), client.ts (ky) and utils.ts go; setting it writes them." },
    "cs-output-dir": { type: "string", nullable: true, description: "Where the C# files go; setting it writes them." },
    "cs-namespace-prefix": { type: "string", nullable: true, description: "With cs-output-dir: the namespace a contract's own types go behind." },
    "cs-docs": { type: "boolean", nullable: true, description: "With cs-output-dir: whether the descriptions of the contract are written as documentation comments.", default: true },
    "types-path": { type: "string", nullable: true, description: "Rust path of the module that holds `types.rs`.", default: "crate::types" },
    "refusal-type": { type: "string", nullable: true, description: "Rust path of the type handlers refuse with." },
    "reject-with": { type: "string", nullable: true, description: "Rust path of the function that makes the refusal of a request that cannot be read." },
    server: { type: "boolean", nullable: true, description: "Whether axum.rs is written.", default: true },
    client: { type: "boolean", nullable: true, description: "Whether client.rs is written.", default: false },
    "client-max-body-bytes": { type: "integer", nullable: true, minimum: 1, maximum: 4294967295, description: "The most of a response body the client reads.", default: 16777216 },
    "client-reqwest": { type: "boolean", nullable: true, description: "Whether client.rs also has a transport over reqwest.", default: false },
    "client-path": { type: "string", nullable: true, description: "Rust path of the module that holds client.rs.", default: "crate::client" },
    irpc: { type: "boolean", nullable: true, description: "Whether irpc.rs is written.", default: false },
    "derive-eq": { type: "boolean", nullable: true, description: "Whether a type derives Eq when every part of it is Eq.", default: false },
    "max-query-bytes": { type: "integer", nullable: true, minimum: 1, maximum: 4294967295, description: "The longest query string a generated handler parses (at most what a 32-bit `usize` holds).", default: 4096 },
    "max-upload-bytes": { type: "integer", nullable: true, minimum: 1, maximum: 4294967295, description: "The most a request body may hold on an operation that takes a file or a form: set on its route as axum's `DefaultBodyLimit`, in place of the 2 MiB axum (or the application's layer) allows. Unset, axum's own limit applies." },
    "max-form-field-bytes": { type: "integer", nullable: true, minimum: 1, maximum: 4294967295, description: "The most one part of a form that is text or JSON may hold (a file part is bounded by the body's limit).", default: 65536 },
    "max-form-parts": { type: "integer", nullable: true, minimum: 1, maximum: 65535, description: "The most parts a form may have.", default: 128 },
    "max-json-depth": { type: "integer", nullable: true, minimum: 1, maximum: 128, description: "How deep a JSON request body may nest before it is parsed (serde_json itself stops at 128).", default: 32 },
    "max-query-pairs": { type: "integer", nullable: true, minimum: 1, maximum: 4294967295, description: "The most pairs a generated handler parses (at most what a 32-bit `usize` holds).", default: 64 },
    "enum-strategy": { type: "string", enum: ["default", "annotated"], nullable: true, description: "With `document: typespec`, how an enum is written, as `@typespec/openapi3`'s option of this name.", default: "default" },
    document: { type: "string", enum: ["derived", "typespec", "none"], nullable: true, description: "How exact to `@typespec/openapi3` the document is, or `none` for no document and no utoipa. With a `type-map`, each mapped type must implement `utoipa::ToSchema` (a type that has only a `PartialSchema`, such as `uuid::Uuid`: `inline: true` in its entry), which rustc checks, not the emitter.", default: "derived" },
    "require-json-content-type": { type: "boolean", nullable: true, description: "Whether a JSON body needs a JSON Content-Type.", default: true },
    "type-map": typeMapSchema as never,
    "extension-expr": extensionExprSchema as never,
    "untyped-responses": { type: "string", enum: ["forbid", "allow"], nullable: true, description: "Whether a response may carry an untyped value.", default: "forbid" },
    "skip-unsupported-operations": { type: "boolean", nullable: true, description: "With ts-output-dir or cs-output-dir: leave out each operation the TypeScript or C# writers cannot carry (a warning names it) instead of failing the emit.", default: false },
  },
  required: [],
};

const RUST_IDENT = /^[A-Za-z_]\w*$/;
const RUST_PATH = /^(::)?[A-Za-z_]\w*(::[A-Za-z_]\w*)*$/;
/** A function or a macro is named by a path of a module: a bare name would be the generated function itself. */
const IN_A_MODULE = /::/;

/** The `extension-expr` option as the emitter reads it, or the message of the entry that cannot be. */
function readExtensionExpr(raw: EmitterOptions["extension-expr"]): { map: Map<string, ExtensionExpr>; error?: string } {
  const map = new Map<string, ExtensionExpr>();
  const taken = new Set<string>();
  for (const [name, v] of Object.entries(raw ?? {})) {
    const where = `extension-expr: ${name}`;
    if (!/^x-[\w.-]+$/.test(name)) return { map, error: `${where} is not the name of an extension (it starts with x-)` };
    for (const [what, path] of [["macro", v.macro], ["type", v.type]]) {
      if (!RUST_PATH.test(path) || (what === "macro" && !IN_A_MODULE.test(path)) || /^(super|self)\b/.test(path)) return { map, error: `${where}: ${what} ${JSON.stringify(path)} is not a Rust path from the crate (\`crate::...\`): \`super::\` and \`self::\` are refused` };
    }
    if (!/^[A-Z][A-Z0-9_]*$/.test(v.const)) return { map, error: `${where}: const ${JSON.stringify(v.const)} is not an UPPER_CASE name (a constant of an operation's module: a lower-case one could be a function of it)` };
    for (const [what, ident] of [["const", v.const], ["accessor", v.accessor]]) {
      if (!RUST_IDENT.test(ident) || isKeyword(ident)) return { map, error: `${where}: ${what} ${JSON.stringify(ident)} is not a name Rust accepts` };
      if (taken.has(ident)) return { map, error: `${where}: ${ident} is the name of another extension's ${what} or constant` };
      taken.add(ident);
    }
    if (v.accessor === "all" || v.accessor === "as_ref") return { map, error: `${where}: accessor ${v.accessor} is a method \`Operation\` has already` };
    map.set(name, { name, macro: v.macro, type: v.type, const: v.const, accessor: v.accessor, required: v.required ?? false });
  }
  return { map };
}

/** The `type-map` option as the emitter reads it, or the message of the entry that cannot be. */
function readTypeMap(raw: EmitterOptions["type-map"]): { map: Map<string, TypeMapEntry>; error?: string } {
  const map = new Map<string, TypeMapEntry>();
  for (const [name, value] of Object.entries(raw ?? {})) {
    const path = typeof value === "string" ? value : value.path;
    // A type of the standard library that is `Eq` needs no word of the entry.
    const eq = (typeof value === "object" ? value.eq : undefined) ?? /^(std::string::)?(String|bool|char|[iu](8|16|32|64|128|size))$/.test(path);
    // With a document, a path that names no schema (a primitive, `String`, a `std` or generic type) is written in place; `inline` says so of any other (`uuid::Uuid`).
    const said = typeof value === "object" ? value.inline : undefined;
    if (said === false && inlineSchema(path)) return { map, error: `type-map: ${name} is mapped to ${JSON.stringify(path)}, which names no schema of the document (a primitive, String, a std or generic type): it is written in place, so it takes no inline: false` };
    const inline = said ?? inlineSchema(path);
    const contract = (typeof value === "object" ? value.schema : undefined) === "contract";
    // `schema: contract` on a primitive (`Instant: String`) keeps the primitive as the type and gives the document the scalar's own component.
    const scalar = contract && inlineSchema(path);
    if (contract && said !== undefined) return { map, error: `type-map: ${name} says both schema: contract and inline: the schema is the contract's, or the type's own PartialSchema, not both` };
    const entry = { path, eq, inline: scalar ? true : contract ? false : inline, contract: contract && !scalar, scalar, partialEq: (typeof value === "object" ? value["partial-eq"] : undefined) ?? true };
    if (!RUST_PATH.test(entry.path) || /^(super|self)\b/.test(entry.path)) {
      return { map, error: `type-map: ${name} is mapped to ${JSON.stringify(entry.path)}, which is not a Rust path from the crate (\`crate::...\`, \`std::...\` or a dependency's); \`super::\` and \`self::\` are refused, the modules sit at different depths` };
    }
    map.set(name, entry);
  }
  return { map };
}

/** The settings the writers read, from what the user wrote in `tspconfig.yaml`, or the message of the first thing that cannot be. */
export function resolveConfig(o: EmitterOptions, generator: string): { config: Config } | { error: string } {
  if (o["ts-utils-dir"] !== undefined && o["ts-output-dir"] === undefined) return { error: "ts-utils-dir is where the TypeScript files share utils.ts: it needs ts-output-dir" };
  for (const dir of ["rust-output-dir", "ts-output-dir", "ts-utils-dir", "cs-output-dir"] as const) {
    if (o[dir] !== undefined && !o[dir]!.trim()) return { error: `${dir} is empty: give the directory the files go to` };
  }
  // A directory asked for is a language asked for: `emitter-output-dir` is not used.
  const typescript = o["ts-output-dir"] !== undefined;
  const rust = o["rust-output-dir"] !== undefined;
  const csharp = o["cs-output-dir"] !== undefined;
  if (!rust && !typescript && !csharp) return { error: "nothing is written: set rust-output-dir (the Rust files), ts-output-dir (schemas.ts, client.ts and utils.ts) and/or cs-output-dir (the C# files); emitter-output-dir is not used" };
  if (!csharp && (o["cs-namespace-prefix"] !== undefined || o["cs-docs"] !== undefined)) return { error: "cs-namespace-prefix and cs-docs are for the C# files: set cs-output-dir to write them" };
  // The prefix is C# written before the namespaces of the contract: dot-separated names that C# takes (a keyword is not one).
  const prefix = o["cs-namespace-prefix"];
  if (prefix !== undefined && !(/^[\p{L}_][\p{L}\p{N}_]*(\.[\p{L}_][\p{L}\p{N}_]*)*$/u.test(prefix) && prefix.split(".").every((part) => !isCSharpKeyword(part))))
    return { error: `cs-namespace-prefix ${JSON.stringify(prefix)} is not a C# namespace: names of letters, digits and _, separated by dots, none of them a keyword (\`Acme.Api\`)` };
  if (!rust) {
    // What is left of the options is what the Rust files are for.
    const rustOnly = (Object.keys(o) as (keyof EmitterOptions)[]).filter((name) => name !== "ts-output-dir" && name !== "ts-utils-dir" && name !== "cs-output-dir" && name !== "cs-namespace-prefix" && name !== "cs-docs" && name !== "client-max-body-bytes" && name !== "untyped-responses" && name !== "skip-unsupported-operations" && o[name] !== undefined);
    if (rustOnly.length) return { error: `no rust-output-dir leaves the Rust files out, which ${rustOnly.join(", ")} ${rustOnly.length > 1 ? "are" : "is"} for: set rust-output-dir to write them too` };
  }
  const typesPath = o["types-path"] ?? "crate::types";
  const fromTheCrate = (name: string, path: string, inAModule = false) =>
    !RUST_PATH.test(path) || (inAModule && !IN_A_MODULE.test(path)) || /^(super|self)\b/.test(path)
      ? `${name} ${JSON.stringify(path)} is not a Rust path from the crate (\`crate::...\`): the generated modules sit at different depths, so \`super::\` and \`self::\` are refused`
      : undefined;
  const bad = fromTheCrate("types-path", typesPath)
    ?? (o["reject-with"] !== undefined ? fromTheCrate("reject-with", o["reject-with"], true) : undefined)
    ?? (o["client-path"] !== undefined ? fromTheCrate("client-path", o["client-path"], true) : undefined);
  if (bad) return { error: bad };
  if (o["client-reqwest"] && !o.client) return { error: "client-reqwest needs client: the transport is part of client.rs" };
  if (o.server === false) {
    const needs = [o.document !== undefined && o.document !== "none" ? "document" : "", o["reject-with"] !== undefined ? "reject-with" : "", o["refusal-type"] !== undefined ? "refusal-type" : "", Object.keys(o["extension-expr"] ?? {}).length ? "extension-expr" : ""].filter(Boolean);
    if (needs.length) return { error: `server: false leaves axum.rs out, which ${needs.join(", ")} ${needs.length > 1 ? "are" : "is"} for` };
  }
  if (o.irpc && !o.client) return { error: "irpc needs client: the protocol is served from and called through the client's Api" };
  const document = o.document ?? (o.server === false ? "none" : "derived");
  if (o["enum-strategy"] === "annotated" && document !== "typespec") return { error: "enum-strategy: annotated is for document: typespec, which writes the enums of the document by hand" };
  const typeMap = readTypeMap(o["type-map"]);
  if (typeMap.error) return { error: typeMap.error };
  const expr = readExtensionExpr(o["extension-expr"]);
  if (expr.error) return { error: expr.error };
  return {
    config: {
      generator,
      typesPath,
      refusalType: o["refusal-type"],
      rejectWith: o["reject-with"],
      deriveEq: o["derive-eq"] ?? false,
      rust,
      typescript,
      csharp,
      csOutputDir: o["cs-output-dir"],
      csNamespacePrefix: o["cs-namespace-prefix"],
      csDocs: o["cs-docs"] ?? true,
      rustOutputDir: o["rust-output-dir"],
      tsOutputDir: o["ts-output-dir"],
      tsUtilsDir: o["ts-utils-dir"],
      server: o.server ?? true,
      client: o.client ?? false,
      clientReqwest: o["client-reqwest"] ?? false,
      clientMaxBodyBytes: o["client-max-body-bytes"] ?? 16777216,
      clientPath: o["client-path"] ?? "crate::client",
      irpc: o.irpc ?? false,
      maxQueryBytes: o["max-query-bytes"] ?? 4096,
      maxQueryPairs: o["max-query-pairs"] ?? 64,
      maxJsonDepth: o["max-json-depth"] ?? 32,
      maxUploadBytes: o["max-upload-bytes"] ?? undefined,
      maxFormFieldBytes: o["max-form-field-bytes"] ?? 65536,
      maxFormParts: o["max-form-parts"] ?? 128,
      allowUntyped: o["untyped-responses"] === "allow",
      skipUnsupported: o["skip-unsupported-operations"] ?? false,
      document,
      enumStrategy: o["enum-strategy"] ?? "default",
      requireJson: o["require-json-content-type"] ?? true,
      typeMap: typeMap.map,
      extensionExpr: expr.map,
      inlined: new Set(),
      exact: new Map(),
      exactProperties: [],
    },
  };
}
