/** Runs the C# writers over the services of a contract: the types of its operations and an endpoint skeleton for each operation. */
import type { Program } from "@typespec/compiler";
import type { HttpService } from "@typespec/http";
import { getService } from "@typespec/compiler";
import { type Config, Refusal } from "../config.js";
import { writeEndpoints } from "./endpoint.js";
import { CSharpWriter } from "./types.js";

/** The files of the C# output by path from the output directory: `<namespace>/<Name>.cs`. */
export function generateCSharp(program: Program, config: Config, services: HttpService[]): Record<string, string> {
  for (const svc of services) {
    if (!getService(program, svc.namespace)) throw new Refusal("the contract has no @service: put its operations in a namespace marked @service");
  }
  const writer = new CSharpWriter(program, { generator: config.generator, namespacePrefix: config.csNamespacePrefix ?? "", docs: config.csDocs }, services.map((s) => s.namespace));
  writeEndpoints(program, writer, services);
  return Object.fromEntries([...writer.files.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}
