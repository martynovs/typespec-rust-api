/**
 * A model with no properties whose `@extension`s state a JSON Schema (`@extension("type", "string") @extension("maxLength", 32) model Unit32 {}`) is that schema: it is how a
 * contract gives `@typespec/openapi3` a type and keywords a scalar (which would be a component of its own) or an anonymous model could not carry. The document says
 * what the extensions say, so the client reads them: otherwise the model would be an object that holds nothing, and a string would not be read as one.
 */
import type { Model, Namespace, Type } from "@typespec/compiler";
import { Refusal } from "../config.js";

/** The keywords that say what a value is; the others (`title`, `description`, `example`, ...) say nothing the client checks. */
const CHECKED = new Set([
  "type", "const", "enum", "format", "minLength", "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "uniqueItems", "items",
]);
const IGNORED = new Set(["title", "description", "example", "examples", "default", "deprecated", "readOnly", "writeOnly", "$comment"]);

export interface JsonSchema { [keyword: string]: unknown }

/** The JSON Schema a model's `@extension`s state, when they state a `type`. */
export function extensionSchema(t: Type): JsonSchema | undefined {
  if (t.kind !== "Model" || t.properties.size || t.indexer || t.baseModel) return undefined;
  const schema: JsonSchema = {};
  for (const d of t.decorators as any[]) {
    if (d.definition?.name !== "@extension" || d.args.length < 2) continue;
    const name = String(d.args[0].jsValue);
    if (!name.startsWith("x-")) schema[name] = d.args[1].jsValue;
  }
  // (Extensions with no `type` are the model's own business: it stays the object it is.)
  if (!("type" in schema)) return undefined;
  for (const name of Object.keys(schema)) {
    if (!CHECKED.has(name) && !IGNORED.has(name)) throw new Refusal(`${t.name}: the @extension ${JSON.stringify(name)} is not a JSON Schema keyword the TypeScript client reads beside a type: leave it out`);
  }
  return schema;
}

/** A named type of the contract, looked for from a namespace outwards (a `$ref` to `#/components/schemas/Name` is one). */
export function findNamed(from: Namespace | undefined, name: string): Type | undefined {
  for (let ns = from; ns; ns = ns.namespace) {
    const found = ns.enums.get(name) ?? ns.unions.get(name) ?? ns.models.get(name) ?? ns.scalars.get(name);
    if (found) return found;
  }
  return undefined;
}

/** The type a `$ref` of a schema names. */
export function refTarget(model: Model, ref: unknown): Type | undefined {
  return typeof ref === "string" ? findNamed(model.namespace, ref.split("/").pop()!) : undefined;
}

/** The element of a list a model states with `@extension("items", #{ $ref: ... })`, when it names a type of the contract. */
export function extensionItems(t: Type): Type | undefined {
  const schema = extensionSchema(t);
  if (!schema || schema.type !== "array" || typeof schema.items !== "object" || schema.items === null) return undefined;
  return refTarget(t as Model, (schema.items as JsonSchema).$ref);
}
