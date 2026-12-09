/** Runs the TypeScript writers over the services of a contract and returns `schemas.ts` (zod) and `client.ts` (ky). */
import { getDoc, getNamespaceFullName, getService, type Model, type Namespace, type Program, type Type } from "@typespec/compiler";
import { isEvents } from "@typespec/events";
import { isMetadata, type HttpService } from "@typespec/http";
import { type Config, Refusal } from "../config.js";
import { clientFile, type Service } from "./client.js";
import { readOp } from "./contract.js";
import { ident, pascal } from "./names.js";
import { SchemaWriter } from "./zod.js";

/** Defines the schemas of the types a namespace declares: templates are written out where they are used, and a model that holds a status code or a header is the shape of a response, not of a body. */
function declared(program: Program, ns: Namespace, writer: SchemaWriter) {
  if (getNamespaceFullName(ns).split(".")[0] === "TypeSpec") return; // the compiler's own, and its libraries'
  const plain = (t: any) => t.name && !t.templateMapper && !t.node?.templateParameters?.length;
  const add = (t: Type) => writer.declare(t);
  // A file is bytes on the wire, which the client takes as a Blob: the model that says its media type is no schema.
  // A model of parts (`name: HttpPart<string>`) is the shape of a form, which the client takes apart: its parts have no schema as one body.
  const isPart = (t: Type): boolean => t.kind === "Model" && ((t.name === "HttpPart" && t.namespace?.name === "Http") || (!!t.indexer && isPart(t.indexer.value)));
  const isFile = (m: Model) => { for (let b: Model | undefined = m; b; b = b.baseModel) if (b.name === "File" && b.namespace?.name === "Http") return true; return false; };
  for (const e of ns.enums.values()) add(e);
  // The unions come before the models: a model that holds a union that holds it (a tree of leaves and branches) says so with a getter, which a union
  // cannot, so the cycle is written from the union.
  // (A union of events is the shape of a stream, which the client writes with its stream.)
  for (const u of ns.unions.values()) if (plain(u) && !isEvents(program, u)) add(u);
  for (const s of ns.scalars.values()) if (plain(s)) add(s);
  for (const m of ns.models.values()) if (plain(m) && !isFile(m) && ![...m.properties.values()].some((p) => isMetadata(program, p) || isPart(p.type) || p.decorators.some((d: any) => ["@body", "@bodyRoot", "@multipartBody"].includes(d.definition?.name)))) add(m);
  for (const c of ns.namespaces.values()) declared(program, c, writer);
}

/** The files of the TypeScript client, by name: `schemas.ts` always, and `client.ts` with the `utils.ts` it imports when the contract has a service. */
export function generateTypeScript(program: Program, config: Config, services: HttpService[], utilsModule = "./utils.js"): { files: Record<string, string>; skipped: string[] } {
  const writer = new SchemaWriter(program);
  const problems: string[] = [];
  /** The operations left out (with `skip-unsupported-operations`), and why. */
  const skipped: string[] = [];
  const written: Service[] = [];
  // The operations are functions of one file: two (of one service or of two) cannot both be `listPets`.
  const functions = new Set<string>();
  const names = new Set<string>();
  for (const svc of services) {
    if (!getService(program, svc.namespace)) throw new Refusal("the contract has no @service: put its operations in a namespace marked @service");
    // The class of a service is named by the whole name of its namespace (`Pets.V1` is `PetsV1Client`).
    const name = ident(pascal(getNamespaceFullName(svc.namespace) || "Api"));
    if (names.has(name)) throw new Refusal(`${name}: two services are both the client ${name}Client: rename one in the contract`);
    names.add(name);
    declared(program, svc.namespace, writer);
    const ops: ReturnType<typeof readOp>[] = [];
    for (const op of svc.operations) {
      const before = problems.length;
      try {
        const o = readOp(program, config.allowUntyped, (t) => writer.untyped(t), problems, svc.namespace, op);
        // An operation is tried on its own, with schemas of its own, before it is part of the client: one that cannot be written is left out whole.
        if (config.skipUnsupported) clientFile(config, new SchemaWriter(program), [{ name, doc: undefined, ops: [o] }], utilsModule);
        ops.push(o);
      } catch (error) {
        if (!config.skipUnsupported || !(error instanceof Refusal)) throw error;
        problems.length = before;
        const route = `${op.verb.toUpperCase()} ${op.path}`;
        skipped.push(`${route} is left out of the TypeScript client: ${error.message.startsWith(route) ? error.message.slice(route.length).replace(/^:?\s*/, "") : error.message}`);
      }
    }
    for (const o of ops) {
      if (functions.has(o.method)) throw new Refusal(`${getNamespaceFullName(svc.namespace)}: two operations are both the function ${o.method}: rename one in the contract`);
      functions.add(o.method);
    }
    written.push({ name, doc: getDoc(program, svc.namespace), ops });
  }
  if (problems.length) throw new Refusal(`untyped responses are not generated; name their shape in the contract:\n  ${problems.join("\n  ")}`);
  const client = written.length ? clientFile(config, writer, written, utilsModule) : undefined;
  return { files: { "schemas.ts": writer.file(config.generator), ...(client ? { "client.ts": client.client, "utils.ts": client.utils } : {}) }, skipped };
}
