/** The emitter's entry point: its library (name and options) and `$onEmit`, which writes `types.rs`, and `axum.rs`, `client.rs` and `irpc.rs` when asked, and `schemas.ts` and `client.ts` for TypeScript. */
import { relative, sep } from "node:path";
import { createTypeSpecLibrary, emitFile, interpolatePath, NoTarget, paramMessage, resolvePath, type EmitContext } from "@typespec/compiler";
import { getAllHttpServices } from "@typespec/http";
import pkg from "../package.json" with { type: "json" };
import { Refusal } from "./config.js";
import { generate } from "./generate.js";
import { options, resolveConfig, type EmitterOptions } from "./options.js";
import { generatedNotice } from "./rust.js";
import { typesHeader } from "./types/templates.js";
import { TypeWriter } from "./types/writer.js";
import { generateCSharp } from "./csharp/index.js";
import { generateTypeScript } from "./typescript/index.js";

export type { EmitterOptions } from "./options.js";

/** The emitter is named by its package, which is also what the generated files say wrote them. */
export const $lib = createTypeSpecLibrary({
  name: pkg.name,
  diagnostics: {
    unsupported: { severity: "error", messages: { default: paramMessage`${"message"}` } },
    skipped: { severity: "warning", messages: { default: paramMessage`${"message"}` } },
  },
  emitter: { options },
});

export async function $onEmit(context: EmitContext<EmitterOptions>) {
  const program = context.program;
  const refuse = (message: string) => $lib.reportDiagnostic(program, { code: "unsupported", format: { message }, target: NoTarget });
  const resolved = resolveConfig(context.options, $lib.name);
  if ("error" in resolved) return refuse(resolved.error);
  const { config } = resolved;
  const [services] = getAllHttpServices(program);
  // A directory is written as `tspconfig.yaml`'s own are (`{project-root}`, `{output-dir}`), and a relative one is from the project root (`emitter-output-dir` is not used).
  const dirOf = (dir: string | undefined): string => {
    if (dir === undefined) return "";
    const filled = interpolatePath(dir, { "project-root": program.projectRoot, "output-dir": program.compilerOptions.outputDir, "emitter-name": $lib.name });
    if (/[{}]/.test(filled)) throw new Error(`${filled} has a variable that is not one of {project-root}, {output-dir}`);
    return resolvePath(program.projectRoot, filled);
  };
  let rustDir: string, tsDir: string, utilsDir: string, csDir: string;
  try {
    rustDir = dirOf(config.rustOutputDir);
    tsDir = dirOf(config.tsOutputDir);
    utilsDir = config.tsUtilsDir === undefined ? tsDir : dirOf(config.tsUtilsDir);
    csDir = dirOf(config.csOutputDir);
  } catch (error) {
    return refuse(`the output directories: ${error instanceof Error ? error.message : String(error)}`);
  }
  const write = (dir: string, name: string, content: string) => emitFile(program, { path: resolvePath(dir, name), content });
  // The module `client.ts` imports the errors and helpers from: beside it, or the shared one, by a path relative to it.
  const toUtils = relative(tsDir, utilsDir).split(sep).join("/");
  const utilsModule = !toUtils ? "./utils.js" : `${toUtils.startsWith(".") ? toUtils : `./${toUtils}`}/utils.js`;
  // Both languages are read before either is written: a contract one cannot carry writes nothing.
  let rust: Record<string, string> = {};
  let typescript: Record<string, string> = {};
  let csharp: Record<string, string> = {};
  let skipped: string[] = [];
  try {
    if (config.rust) rust = await rustFiles();
    if (config.typescript) ({ files: typescript, skipped } = generateTypeScript(program, config, services, utilsModule));
    if (config.csharp) {
      const written = generateCSharp(program, config, services);
      csharp = written.files;
      skipped = [...skipped, ...written.skipped];
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return refuse(error.message);
  }
  for (const message of skipped) $lib.reportDiagnostic(program, { code: "skipped", format: { message }, target: NoTarget });
  for (const [name, content] of Object.entries(rust)) await write(rustDir, name, content);
  for (const [name, content] of Object.entries(typescript)) await write(name === "utils.ts" ? utilsDir : tsDir, name, content);
  for (const [name, content] of Object.entries(csharp)) await write(csDir, name, content);

  /** The Rust files: `types.rs`, and the others the options ask for. */
  async function rustFiles(): Promise<Record<string, string>> {
    const types = new TypeWriter(program, config);
    const files = generate(program, config, { rust: (t) => types.rust(t), untyped: (ty) => types.untyped(ty), known: (name) => types.defs.has(name), displayable: (ty) => types.displayable(ty), hidden: () => types.hidden, closure: (roots) => types.closure(roots), mappedHeld: (names) => types.mappedHeld(names), generic: (name) => types.genericStructs.has(name), uploadFile: () => types.uploadFile(), contractScalars: () => types.contractScalarStructs(), contractScalarNames: () => types.contractScalarNames() }, services);
    const unused = [...config.typeMap.keys()].filter((name) => !types.mappedKeys.has(name));
    if (unused.length) throw new Refusal(`type-map: ${unused.join(", ")} name no model, enum or scalar of the contract (a template is not mapped; a union cannot be)`);
    return {
      "types.rs": `${generatedNotice(config.generator)}\n${typesHeader}\n${types.resolveEq([...types.defs.values()].join("\n\n"))}\n`,
      ...(config.server ? { "axum.rs": files.axum } : {}),
      ...(files.client !== undefined ? { "client.rs": files.client } : {}),
      ...(files.irpc !== undefined ? { "irpc.rs": files.irpc } : {}),
    };
  }
}
