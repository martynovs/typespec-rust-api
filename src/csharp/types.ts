/** Reads TypeSpec types and writes the C# type each one is: a class for a model, an enum for a union of strings. */
import { createHash } from "node:crypto";
import {
  getDoc, getFormat, getMaxItemsAsNumeric, getMaxLengthAsNumeric, getMaxValue, getMaxValueAsNumeric, getMaxValueExclusive, getMaxValueExclusiveAsNumeric,
  getMinItemsAsNumeric, getMinLengthAsNumeric, getMinValue, getMinValueAsNumeric, getMinValueExclusive, getMinValueExclusiveAsNumeric,
  $maxValue, $maxValueExclusive, $minValue, $minValueExclusive,
  getLifecycleVisibilityEnum, getNamespaceFullName, getPattern, getVisibilityForClass, getSummary, getEncode, getTypeName, resolveEncodedName, type Enum, type Model, type ModelProperty, type Namespace, type Program, type Type, type Union, type UnionVariant,
} from "@typespec/compiler";
import { SyntaxKind } from "@typespec/compiler/ast";
import { createMetadataInfo, getVisibilitySuffix, Visibility } from "@typespec/http";
import { getExtensions } from "@typespec/openapi";
import { Refusal } from "../config.js";
import { elementOf, isNever, isNull, onlyLiterals, ownAndInherited } from "../types/writer.js";
import { extensionSchema, findNamed } from "../typescript/extension.js";
import { standardScalar } from "../typescript/zod.js";
import { generatedNotice, ident, isCSharpKeyword, member, q, xmlDoc } from "./names.js";
import { defaultOf, numberToken } from "./defaults.js";
import { isTaggedUnion, readTaggedUnion, type SumTag } from "./discriminator.js";

/** What a C# type can be refined with: its constraints are the ones of its kind. */
type Kind = "string" | "number" | "array" | "other";

/** A C# type of a TypeSpec type: its code, whether it is a value type (`T?` is then `Nullable<T>`) and what it can be refined with. */
export interface Ref {
  code: string;
  value: boolean;
  kind: Kind;
  /** A generated converter on the declared base record determines the wire representation, not the derived case type. */
  sum?: true;
  /** The JSON Schema type and format of a value of it, when it is a primitive (a parameter is written as one). */
  json?: { type: "string" | "integer" | "number" | "boolean"; format?: string; values?: string[] };
  /** The type of an item, when it is a list. */
  item?: Ref;
  collection?: { kind: "array" | "dictionary"; item: Ref; nullable: boolean };
  /** The one text the type allows (a literal, or a model that states a `const`), when it allows only one. */
  constant?: string;
  literal?: number | boolean | null;
}

/** The list model of a type that is a list or a list or null (`X[] | null`). */
export function listModelOf(type: Type): Model | undefined {
  if (type.kind === "Model") return type.indexer ? type : undefined;
  if (type.kind !== "Union") return undefined;
  // (Two branches that resolve to the same list are one list.)
  const lists = [...new Set([...type.variants.values()].map((v) => listModelOf(v.type)).filter((l): l is Model => l !== undefined))];
  return lists.length === 1 ? lists[0] : undefined;
}

/** The CLR reader type, ignoring reference annotations but retaining Nullable<T> for value-type items. */
function readerTypeKey(ref: Ref): string {
  const child = ref.collection;
  if (!child) return ref.code;
  return `${child.kind}<${readerTypeKey(child.item)}${child.nullable && child.item.value ? "?" : ""}>`;
}

/** Collection path to a generated union: A/D denote nullable array items/dictionary values. */
export function unionItems(ref: Ref): string | undefined {
  const child = ref.collection;
  if (!child) return ref.sum ? "" : undefined;
  const tail = unionItems(child.item);
  if (tail === undefined) return undefined;
  const kind = child.kind === "array" ? "a" : "d";
  return (child.nullable ? kind.toUpperCase() : kind) + tail;
}

/** Track all collection edges of a presence wrapper, including erased nullable references. */
function optionalItemShape(ref: Ref, forReader = false): string {
  const child = ref.collection;
  if (!child) return "";
  const edge = child.kind === "array" ? "a" : "d";
  // Value types already reject null when deserialized, and C# cannot compare a non-nullable value to null.
  return (child.nullable || (forReader && child.item.value) ? edge.toUpperCase() : edge) + optionalItemShape(child.item, forReader);
}

/** An expression that detects a null forbidden along a collection path, without changing its CLR type. */
export function invalidUnionItems(shape: string | undefined, value: string, depth = 0): string | undefined {
  if (!shape?.length) return undefined;
  const edge = shape[0];
  const child = `item${depth}`;
  const nested = invalidUnionItems(shape.slice(1), child, depth + 1);
  const nullable = edge === edge.toUpperCase();
  if (!nested && nullable) return undefined;
  const values = /d/i.test(edge) ? `${value}.Values` : value;
  const test = nested ? (nullable ? `${child} is not null && ${nested}` : `${child} is null || ${nested}`) : `${child} is null`;
  return `global::System.Linq.Enumerable.Any(${values}, ${child} => ${test})`;
}

export const literalOf = (ref: Ref): string | number | boolean | null | undefined => ref.literal !== undefined ? ref.literal : ref.constant;

function constantRef(value: string | number | boolean | null): Ref {
  if (typeof value === "string") return { code: "string", value: false, kind: "string", json: { type: "string", values: [value] }, constant: value };
  if (typeof value === "number") return { code: "double", value: true, kind: "number", json: { type: Number.isInteger(value) ? "integer" : "number" }, literal: value };
  if (typeof value === "boolean") return { code: "bool", value: true, kind: "other", json: { type: "boolean" }, literal: value };
  return { code: "object", value: false, kind: "other", literal: null };
}

/** A CLR value comparison (the numeric representation for a TypeSpec literal is double). */
export const literalMismatch = (expr: string, value: NonNullable<ReturnType<typeof literalOf>> | null): string =>
  value === null ? `${expr} is not null` : `${expr} != ${typeof value === "string" ? q(value) : typeof value === "number" ? `${value}d` : value}`;

/** The standard scalars that are written as a string on the wire, though they are not `string`. */
const STRING_LIKE = new Set(["utcDateTime", "offsetDateTime", "plainDate", "plainTime", "duration", "url", "bytes"]);

/** The standard scalars that are numbers on the wire. */
const NUMBERS = new Set(["int8", "int16", "int32", "int64", "uint8", "uint16", "uint32", "uint64", "safeint", "integer", "float", "float32", "float64", "numeric", "decimal", "decimal128"]);

/** Standard CLR mappings and JSON Schema types/formats, following TypeSpec OpenAPI's standard scalar schemas. */
type Json = NonNullable<Ref["json"]>;
const STD: Record<string, [string, boolean, Kind, Json?]> = {
  string: ["string", false, "string", { type: "string" }],
  boolean: ["bool", true, "other", { type: "boolean" }],
  int8: ["sbyte", true, "number", { type: "integer", format: "int8" }],
  int16: ["short", true, "number", { type: "integer", format: "int16" }],
  int32: ["int", true, "number", { type: "integer", format: "int32" }],
  int64: ["long", true, "number", { type: "integer", format: "int64" }],
  integer: ["long", true, "number", { type: "integer" }],
  safeint: ["long", true, "number", { type: "integer", format: "int64" }],
  uint8: ["byte", true, "number", { type: "integer", format: "uint8" }],
  uint16: ["ushort", true, "number", { type: "integer", format: "uint16" }],
  uint32: ["uint", true, "number", { type: "integer", format: "uint32" }],
  uint64: ["ulong", true, "number", { type: "integer", format: "uint64" }],
  float32: ["float", true, "number", { type: "number", format: "float" }],
  float64: ["double", true, "number", { type: "number", format: "double" }],
  float: ["double", true, "number", { type: "number" }],
  numeric: ["decimal", true, "number", { type: "number" }],
  decimal: ["decimal", true, "number", { type: "number", format: "decimal" }],
  decimal128: ["decimal", true, "number", { type: "number", format: "decimal128" }],
  bytes: ["byte[]", false, "other"],
  url: ["string", false, "string", { type: "string", format: "uri" }],
  utcDateTime: ["global::System.DateTimeOffset", true, "other", { type: "string", format: "date-time" }],
  offsetDateTime: ["global::System.DateTimeOffset", true, "other", { type: "string", format: "date-time" }],
  plainDate: ["global::System.DateOnly", true, "other", { type: "string", format: "date" }],
  plainTime: ["global::System.TimeOnly", true, "other", { type: "string", format: "time" }],
};

/** The ASP.NET Core numeric formats we can leave implicit. Other CLR numeric types use explicit schema metadata. */
const CLR_FORMATS: Record<string, string> = { int: "int32", long: "int64", float: "float", double: "double" };

/** Test the CLR integer domain exactly, including the endpoints not representable by a JS double. */
const SIGNED_BITS = new Map<string, number>([["sbyte", 8], ["short", 16], ["int", 32], ["long", 64]]);
const UNSIGNED_BITS = new Map<string, number>([["byte", 8], ["ushort", 16], ["uint", 32], ["ulong", 64]]);

function integerDomain(code: string): [bigint, bigint] | undefined {
  const signed = SIGNED_BITS.get(code);
  if (signed !== undefined) {
    const half = 1n << BigInt(signed - 1);
    return [-half, half - 1n];
  }
  const unsigned = UNSIGNED_BITS.get(code);
  return unsigned === undefined ? undefined : [0n, (1n << BigInt(unsigned)) - 1n];
}

/** A whole-number bound as it will be printed, before any implicit CLR conversion of the literal. */
function integerBound(n: number): bigint {
  const text = String(n);
  // Use the decimal token, not the binary expansion of a double written in exponent notation.
  return text.includes("e") ? literalInteger(text)! : BigInt(text);
}

/** Parse a JSON number token as an integer, without passing it through double precision. */
function literalInteger(token: string): bigint | undefined {
  const [mantissa, exponent = "0"] = token.split(/[eE]/);
  const [whole, fraction = ""] = mantissa.split(".");
  const coefficient = BigInt(whole + fraction);
  const shift = Number(exponent) - fraction.length;
  if (coefficient === 0n) return 0n;
  if (!Number.isSafeInteger(shift) || Math.abs(shift) > 10_000) return undefined;
  const scale = 10n ** BigInt(Math.abs(shift));
  return shift >= 0 ? coefficient * scale : coefficient % scale === 0n ? coefficient / scale : undefined;
}

type BoundValue = number | bigint;
interface Bound { value: BoundValue; exclusive: boolean }
interface NumericRange { lower?: Bound; upper?: Bound }
const SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);

/** The nearest integer satisfying a bound. */
function integerEdge(bound: Bound, lower: boolean): bigint {
  const { value, exclusive } = bound;
  if (typeof value === "bigint") return value + (exclusive ? lower ? 1n : -1n : 0n);
  const rounded = lower === exclusive ? Math.floor(value) : Math.ceil(value);
  return integerBound(rounded) + (exclusive ? lower ? 1n : -1n : 0n);
}

/** Resolve competing inclusive and exclusive bounds before schema or validation code can use them. */
function numericRange({ min, max, minX, maxX }: { min?: BoundValue; max?: BoundValue; minX?: BoundValue; maxX?: BoundValue }, ref: Ref, where: string): NumericRange {
  if ([min, max, minX, maxX].some((n) => n !== undefined && typeof n !== "bigint" && !Number.isFinite(n))) {
    throw new Refusal(`${where}: a numeric bound is outside the C# Range representation`);
  }
  const domain = integerDomain(ref.code);
  const exact = (n: BoundValue | undefined) => domain && typeof n === "number" && Number.isInteger(n) ? integerBound(n) : n;
  [min, max, minX, maxX] = [exact(min), exact(max), exact(minX), exact(maxX)];
  const lower = minX !== undefined && (min === undefined || minX >= min)
    ? { value: minX, exclusive: true } : min === undefined ? undefined : { value: min, exclusive: false };
  const upper = maxX !== undefined && (max === undefined || maxX <= max)
    ? { value: maxX, exclusive: true } : max === undefined ? undefined : { value: max, exclusive: false };
  if (!lower && !upper) return {};
  const empty = () => new Refusal(`${where}: numeric bounds leave no values in the C# ${ref.code} range`);
  if (domain) {
    const start = lower === undefined ? domain[0] : integerEdge(lower, true);
    const end = upper === undefined ? domain[1] : integerEdge(upper, false);
    if (start > end || start > domain[1] || end < domain[0]) throw empty();
  } else if (lower && upper && (lower.value > upper.value || (lower.value === upper.value && (lower.exclusive || upper.exclusive)))) throw empty();
  return { lower, upper };
}

/** Both DataAnnotations and Microsoft.OpenApi take Int32 counts. Validate before either emitter sees them. */
function countLimit(name: string, value: number | bigint | null | undefined, where: string): number | undefined {
  if (value === undefined) return undefined;
  const count = typeof value === "bigint" ? Number(value) : value;
  if (count === null || !Number.isInteger(count) || count < 0 || count > 2147483647) {
    throw new Refusal(`${where}: ${name} is outside the C# Int32 count range (0 to 2147483647)`);
  }
  return count;
}

const DA = "global::System.ComponentModel.DataAnnotations";
const JS = "global::System.Text.Json.Serialization";

export interface WriterOptions {
  generator: string;
  /** The prepended name of the C# namespace of a contract's own types. */
  namespacePrefix: string;
  /** Whether the contract's descriptions are written as documentation comments. */
  docs: boolean;
}

/**
 * A table whose changes can be held apart (`begin`) until they are kept (`commit`) or dropped (`discard`). A read sees the held changes first, and then the table.
 * Outside a `begin` it is a plain map.
 */
class Staged<K, V> {
  private readonly base = new Map<K, V>();
  private added: Map<K, V> | undefined;
  private removed: Set<K> | undefined;

  begin(): void {
    this.added = new Map();
    this.removed = new Set();
  }

  commit(): void {
    for (const key of this.removed ?? []) this.base.delete(key);
    for (const [key, value] of this.added ?? []) this.base.set(key, value);
    this.discard();
  }

  discard(): void {
    this.added = undefined;
    this.removed = undefined;
  }

  get(key: K): V | undefined {
    if (this.added) {
      if (this.added.has(key)) return this.added.get(key);
      if (this.removed!.has(key)) return undefined;
    }
    return this.base.get(key);
  }

  has(key: K): boolean {
    return this.get(key) !== undefined;
  }

  set(key: K, value: V): this {
    if (this.added) {
      this.removed!.delete(key);
      this.added.set(key, value);
    } else {
      this.base.set(key, value);
    }
    return this;
  }

  delete(key: K): boolean {
    if (!this.added) return this.base.delete(key);
    const had = this.has(key);
    this.added.delete(key);
    if (this.base.has(key)) this.removed!.add(key);
    return had;
  }

  get size(): number {
    if (!this.added) return this.base.size;
    let size = this.base.size;
    for (const key of this.removed!) if (this.base.has(key)) size--;
    for (const key of this.added.keys()) if (!this.base.has(key)) size++;
    return size;
  }

  *entries(): IterableIterator<[K, V]> {
    for (const [key, value] of this.base) {
      if (this.added) {
        if (this.removed!.has(key)) continue;
        if (this.added.has(key)) {
          yield [key, this.added.get(key)!];
          continue;
        }
      }
      yield [key, value];
    }
    if (this.added) for (const [key, value] of this.added) if (!this.base.has(key)) yield [key, value];
  }
}

/** Writes the C# type of each TypeSpec type, one file for each type that has a name. */
export class CSharpWriter {
  /** The files by path (`<namespace>/<Name>.cs`). */
  readonly files = new Staged<string, string>();
  private readonly byIdentity = new Staged<string, string>();
  private readonly owners = new Staged<string, string>();
  private readonly numbered = new Staged<Type, string>();
  /** Whether a type refers to the schema transformer, which is then written. */
  registryUsed = false;
  /** The visibility the classes are written for: what a response holds (`Read`), or what a request of the operation sends. */
  private visibility: Visibility = Visibility.Read;
  private explicitBody = false;
  private readonly metadata;

  constructor(readonly program: Program, private readonly options: WriterOptions, private readonly serviceRoots: Namespace[]) {
    this.metadata = createMetadataInfo(program);
  }

  get docs(): boolean { return this.options.docs; }

  payload<T>(visibility: Visibility, explicit: boolean, fn: () => T): T {
    const before = this.explicitBody;
    this.explicitBody = explicit;
    try { return this.under(visibility, fn); } finally { this.explicitBody = before; }
  }

  private includes(p: ModelProperty, visibility = this.visibility): boolean {
    return this.metadata.isPayloadProperty(p, visibility, this.explicitBody);
  }

  private optional(p: ModelProperty, visibility = this.visibility): boolean {
    return this.metadata.isOptional(p, visibility);
  }

  schemaDefault(target: Type): string | undefined {
    return defaultOf(this.program, target, this.visibility, {
      includes: (p, visibility) => this.includes(p, visibility),
      optional: (p, visibility) => this.optional(p, visibility),
      wireName: (p) => this.wireName(p),
      declaresTag: (type, property, visibility) => this.declaresProperty(type, property, visibility),
    });
  }

  private refItem(type: Type, hint: string): Ref {
    return this.under(this.visibility | Visibility.Item, () => this.ref(type, type, hint));
  }

  /** The classes written inside `fn` are the ones of `visibility`: a property that is not visible to it is left out, and a model that has one is a class of its own (`PetCreate`). */
  under<T>(visibility: Visibility, fn: () => T): T {
    const before = this.visibility;
    this.visibility = visibility;
    try {
      return fn();
    } finally {
      this.visibility = before;
    }
  }

  /** Compare the emitted shape with Read, following only visible properties and stopping at recursive edges. */
  private visibilitySuffix(type?: Type, schema?: Record<string, any>, ns?: Namespace): string {
    if (this.visibility === Visibility.Read && !this.explicitBody) return "";
    const seen = new Map<string, Set<Type>>();
    let baselineExplicit = false;
    const differs = (t: Type, visibility: Visibility, baseline: Visibility): boolean => {
      const key = `${visibility}:${baseline}`;
      const visited = seen.get(key) ?? new Set<Type>();
      seen.set(key, visited);
      if (visited.has(t)) return false;
      visited.add(t);
      if (t.kind === "Model" && !extensionSchema(t)) {
        return ownAndInherited(t).some((p) => {
          const read = this.metadata.isPayloadProperty(p, baseline, baselineExplicit);
          const current = this.metadata.isPayloadProperty(p, visibility, this.explicitBody);
          return read !== current || (read && (this.metadata.isOptional(p, visibility) !== this.metadata.isOptional(p, baseline) || differs(p.type, visibility, baseline)));
        }) || !!(elementOf(t) && differs(elementOf(t)!, visibility | Visibility.Item, baseline | Visibility.Item));
      }
      if (t.kind === "Union") return [...t.variants.values()].some((v) => differs(v.type, visibility, baseline));
      return t.kind === "Scalar" && !t.baseScalar && schemaDiffers(Object.fromEntries(getExtensions(this.program, t)), t.namespace, visibility, baseline);
    };
    const schemaDiffers = (s: Record<string, any>, scope: Namespace | undefined, visibility: Visibility, baseline: Visibility): boolean => {
      const refDiffers = (ref: string) => {
        const found = findNamed(scope, ref.split("/").pop()!);
        return !!found && differs(found, visibility, baseline);
      };
      if (typeof s.$ref === "string") return refDiffers(s.$ref);
      return Object.values<string>(s.discriminator?.mapping ?? {}).some(refDiffers)
        || [s.oneOf, s.anyOf, s.allOf].some((parts) => Array.isArray(parts) && parts.some((p) => schemaDiffers(p, scope, visibility, baseline)))
        || Object.values<Record<string, any>>(s.properties ?? {}).some((p) => schemaDiffers(p, scope, visibility, baseline))
        || (!!s.items && schemaDiffers(s.items, scope, visibility | Visibility.Item, baseline | Visibility.Item));
    };
    const changed = (baseline: Visibility) => type ? differs(type, this.visibility, baseline) : !!schema && schemaDiffers(schema, ns, this.visibility, baseline);
    if (!changed(Visibility.Read)) return "";
    let visibility = this.visibility;
    if (visibility & Visibility.Item) {
      seen.clear();
      baselineExplicit = this.explicitBody;
      if (!changed(visibility & ~Visibility.Item)) visibility &= ~Visibility.Item;
    }
    const patch = (visibility & Visibility.Patch) && !(visibility & Visibility.Item) ? "Patch" : "";
    return `${getVisibilitySuffix(visibility, Visibility.Read)}${patch}${this.explicitBody ? "Body" : ""}` || "Restricted";
  }

  /** What is held while an operation is written: the writer's state before it, which is put back if the operation cannot be carried. */
  private saved: { registryUsed: boolean; hintNamespace: Namespace | undefined } | undefined;

  /**
   * Starts an operation. What it writes (its files, the types it begins, the names it takes) is held apart from what is written already: `commit` keeps it, `discard` drops it,
   * so an operation that cannot be carried leaves none of the types it had begun. Nothing is copied: the cost is what the operation adds.
   */
  begin(): void {
    this.saved = { registryUsed: this.registryUsed, hintNamespace: this.hintNamespace };
    for (const table of [this.files, this.byIdentity, this.owners, this.numbered]) table.begin();
  }

  /** Keeps what the operation wrote. */
  commit(): void {
    for (const table of [this.files, this.byIdentity, this.owners, this.numbered]) table.commit();
    this.saved = undefined;
  }

  /** Drops what the operation wrote, and puts the rest back as it was. */
  discard(): void {
    for (const table of [this.files, this.byIdentity, this.owners, this.numbered]) table.discard();
    if (this.saved) {
      this.registryUsed = this.saved.registryUsed;
      this.hintNamespace = this.saved.hintNamespace;
      this.saved = undefined;
    }
  }

  /** The namespace of the schema transformer (`ContractsOpenApi`): the prefix of the contracts' own types, or `Contracts` when there is none. The same for every contract. */
  get registryNamespace(): string {
    return this.options.namespacePrefix || "Contracts";
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Names
  // -------------------------------------------------------------------------------------------------------------------

  /** The C# namespace of a TypeSpec namespace: a contract's own, behind the prefix; one it shares with others keeps its own name. */
  csNamespace(ns: Namespace | undefined): string {
    const full = ns ? getNamespaceFullName(ns) : "";
    if (full.split(".")[0] === "TypeSpec") throw new Refusal(`the namespace ${full} is the compiler's own: a type of it is not generated`);
    const own = !!ns && this.serviceRoots.some((root) => { for (let n: Namespace | undefined = ns; n; n = n.namespace) if (n === root) return true; return false; });
    // (A segment is a namespace and a directory: a keyword in its place would be written as it is, and not build.)
    const keyword = full.split(".").find(isCSharpKeyword);
    if (keyword) throw new Refusal(`the namespace ${full} has the segment ${keyword}, which is a C# keyword: rename it in the contract`);
    const parts = [...(own || !full ? [this.options.namespacePrefix] : []), full].filter(Boolean);
    if (!parts.length) throw new Refusal("a type of the global namespace needs the cs-namespace-prefix option: C# has no namespace to put it in");
    return parts.join(".");
  }

  private number(t: Type): string {
    if (!this.numbered.has(t)) this.numbered.set(t, `Anon${this.numbered.size + 1}`);
    return this.numbered.get(t)!;
  }

  private identity(t: any): string {
    if (t.kind === "EnumMember") return `member:${this.identity(t.enum)}.${t.name}`;
    const args = (t.templateMapper?.args ?? []).map((a: any) => this.argumentIdentity(a));
    return `${t.namespace ? getNamespaceFullName(t.namespace) : ""}.${t.name || this.number(t)}${args.length ? `<${args.join(",")}>` : ""}`;
  }

  /**
   * The name of a model, an instance of a template (`EnvelopeOfPet`) included. It is made of the instance and nothing else, so two compiles into one directory name
   * one instance alike. An argument that is not in the namespace of the template says its own (`BoxOfAloneACommonItem`), so the same name from two namespaces is two names.
   */
  private nameOf(t: { name?: string; templateMapper?: any; namespace?: Namespace }, context?: Namespace): string {
    const args = t.templateMapper?.args ?? [];
    // (An argument is said to be elsewhere against the template that is the contract's: `Record<Foo>` in `Box<Record<Foo>>` is read from where `Box` is.)
    const std = !!t.namespace && getNamespaceFullName(t.namespace).split(".")[0] === "TypeSpec";
    const name = member(t.name || "Anon") + args.map((a: any) => "Of" + this.argName(a, std ? context : t.namespace)).join("");
    // (A file name has a limit: a name past it is cut, and told apart by a hash of what it is the instance of.)
    return name.length > 120 ? `${name.slice(0, 100)}_${createHash("sha256").update(this.identity(t)).digest("hex").slice(0, 8)}` : name;
  }

  /** What a type is, by what it is made of: the same in every compile, for a named type and for an unnamed one (`Foo | null`, a model written in place). */
  private structure(a: any, depth = 0): string {
    if (a.entityKind === "Indeterminate") a = a.type;
    if (a.entityKind !== "Type") throw new Refusal("a C# template argument must be a type to have a stable generated name");
    if (["String", "Number", "Boolean", "EnumMember", "Intrinsic"].includes(a.kind)) return `${a.kind}:${getTypeName(a)}`;
    if (a.name) return this.identity(a);
    if (depth > 8) return "…";
    if (a.kind === "Union") return `union(${[...a.variants.values()].map((v: any) => this.structure(v.type, depth + 1)).join("|")})`;
    if (a.kind === "Tuple") return `tuple(${a.values.map((v: any) => this.structure(v, depth + 1)).join(",")})`;
    if (a.kind === "Model") {
      const props = [...a.properties.values()].map((p: any) => `${p.name}${p.optional ? "?" : ""}:${this.structure(p.type, depth + 1)}`);
      return `model{${props.join(",")}${a.indexer ? `;[${this.structure(a.indexer.value, depth + 1)}]` : ""}}`;
    }
    return `${a.kind}:${getTypeName(a)}`;
  }

  private argumentIdentity(a: any): string {
    return this.structure(a);
  }

  private anonymousIdentity(kind: string, hint: string, type: string | string[]): string {
    const namespace = this.hintNamespace ? getNamespaceFullName(this.hintNamespace) : "";
    return JSON.stringify([kind, namespace, hint, type]);
  }

  private argName(a: any, from?: Namespace): string {
    if (a.entityKind === "Indeterminate") a = a.type;
    if (a.entityKind !== "Type") return "X";
    if (a.kind === "Intrinsic") return member(a.name[0].toUpperCase() + a.name.slice(1));
    if (a.kind === "String" || a.kind === "Number" || a.kind === "Boolean") return `${a.kind === "String" ? "Str" : a.kind === "Number" ? "Num" : "Bool"}${member(String(a.value).replace(/-/g, "Minus").replace(/\./g, "Dot"))}`;
    if (a.kind === "Model" && a.name === "Array" && a.templateMapper) return `Array${this.argName(a.templateMapper.args[0], from)}`;
    if (a.name) {
      const full = a.namespace ? getNamespaceFullName(a.namespace) : "";
      const own = !a.namespace || a.namespace === from || full.split(".")[0] === "TypeSpec";
      return (own ? "" : full.split(".").map((part) => member(part)).join("")) + this.nameOf(a, from);
    }
    // An unnamed type is named by what it is made of: `Foo | null` is `FooOrNull`, and the same in every compile.
    if (a.kind === "Union") return [...a.variants.values()].map((v: any) => this.argName(v.type, from)).join("Or");
    if (a.kind === "Tuple") return "Tuple" + a.values.map((v: any) => this.argName(v, from)).join("And");
    return "Anon" + createHash("sha256").update(this.structure(a)).digest("hex").slice(0, 8);
  }

  /** Adds the file of a named type once, and returns the name it is referred to by. */
  private declare(identity: string, ns: Namespace | undefined, name: string, make: (csNamespace: string) => string): string {
    const known = this.byIdentity.get(identity);
    if (known) return known;
    const csNs = this.csNamespace(ns);
    const path = `${csNs}/${name}.cs`;
    const owner = this.owners.get(path);
    if (owner !== undefined && owner !== identity) throw new Refusal(`${identity} and ${owner} are both the C# type ${csNs}.${name}: rename one in the contract`);
    const fq = `global::${csNs}.${name}`;
    this.owners.set(path, identity);
    this.byIdentity.set(identity, fq);
    try {
      this.files.set(path, `${generatedNotice(this.options.generator)}\n\n${make(csNs)}`);
    } catch (error) {
      this.byIdentity.delete(identity);
      this.owners.delete(path);
      throw error;
    }
    return fq;
  }

  /** Whether a type or a file of that name is already written in the namespace. */
  isTaken(csNs: string, name: string): boolean {
    return this.owners.has(`${csNs}/${name}.cs`);
  }

  /** Check even declarations that have not yet been reached through an operation or a visibility projection. */
  hasContractName(namespace: Namespace, name: string): boolean {
    const declarations = [namespace.models, namespace.unions, namespace.enums, namespace.scalars];
    return declarations.some((types) => [...types.keys()].some((n) => /[\p{L}\p{N}]/u.test(n) && member(n) === name));
  }

  /** Adds a file that holds code that is not a type of the contract (an endpoint, a request, a result). */
  addFile(csNs: string, name: string, body: string): void {
    const path = `${csNs}/${name}.cs`;
    if (this.owners.has(path)) throw new Refusal(`${csNs}.${name} is written twice: rename one in the contract`);
    this.owners.set(path, `file:${path}`);
    this.files.set(path, `${generatedNotice(this.options.generator)}\n\n${body}`);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Types
  // -------------------------------------------------------------------------------------------------------------------

  /** The C# type of `t`; `target` is the property, parameter or body that states it, whose limits are for this use only, and `hint` names a type with no name of its own. */
  ref(t: Type, target: Type, hint: string): Ref {
    switch (t.kind) {
      case "Scalar": return this.scalar(t, hint);
      case "Intrinsic":
        if (t.name === "unknown") return { code: "global::System.Text.Json.JsonElement", value: true, kind: "other" };
        // A property that is only ever null (`provider: null`): written as null, read as nothing.
        if (t.name === "null") return constantRef(null);
        throw new Refusal(`${hint}: the type ${t.name} is not generated to C#`);
      case "String": case "Boolean": return constantRef(t.value);
      case "Number": {
        const value = t.numericValue.asNumber();
        if (value === null || !Number.isFinite(value)) throw new Refusal(`${hint}: the numeric literal is not representable as a C# double`);
        return constantRef(value);
      }
      case "Enum": return this.enumeration(t);
      case "Union": return this.union(t, target, hint);
      case "Model": return this.model(t, hint);
      default: throw new Refusal(`${hint}: a ${t.kind} is not generated to C#`);
    }
  }

  private scalar(t: Type & { kind: "Scalar" }, hint: string): Ref {
    const std = standardScalar(t);
    const known = std ? STD[std] : undefined;
    // A scalar that extends nothing is how a contract carries a schema TypeSpec cannot say (`oneOf`, `allOf` over its own types): the @extensions are the JSON Schema.
    if (!known && !t.baseScalar && !std) {
      const js: Record<string, any> = {};
      for (const [key, value] of getExtensions(this.program, t) as ReadonlyMap<string, unknown>) if (!String(key).startsWith("x-")) js[String(key)] = value;
      if (Object.keys(js).length) return this.fromSchema(js, t.name, { id: this.identity(t), ns: t.namespace });
    }
    if (!known) {
      throw new Refusal(std === "duration"
        ? `the scalar ${std} is not generated to C#: a duration has no JSON form System.Text.Json writes as ISO 8601`
        : `the scalar ${std ?? t.name} has no C# type in this writer: give it a standard scalar to extend`);
    }
    if (getEncode(this.program, t)) throw new Refusal(`${t.name}: @encode is not generated to C#: the wire type would differ from the type of the property`);
    return { code: known[0], value: known[1], kind: known[2], json: known[3] };
  }

  /** A string enum: the members, by the values on the wire. */
  private stringEnum(identity: string, ns: Namespace | undefined, name: string, values: string[], doc: string | undefined): Ref {
    const fq = this.declare(identity, ns, name, (csNs) => {
      const used = new Set<string>();
      const lines = values.map((value) => {
        let n = member(value);
        for (let i = 2; used.has(n); i++) n = `${member(value)}${i}`;
        used.add(n);
        return `    [${JS}.JsonStringEnumMemberName(${q(value)})]\n    ${n},`;
      });
      return [
        `namespace ${csNs};`, "",
        `${xmlDoc(this.options.docs && doc ? [doc] : [])}[${JS}.JsonConverter(typeof(${name}JsonConverter))]`,
        `public enum ${name}`, "{", ...lines, "}", "",
        `/// <summary>Reads and writes the values of <see cref="${name}"/> as text, and refuses a number or a value the contract does not list.</summary>`,
        `public sealed class ${name}JsonConverter : ${JS}.JsonStringEnumConverter<${name}>`, "{",
        `    public ${name}JsonConverter()`,
        "        : base(namingPolicy: null, allowIntegerValues: false)", "    {", "    }", "}", "",
      ].join("\n");
    });
    return { code: fq, value: true, kind: "other", json: { type: "string", values } };
  }

  private enumeration(t: Enum): Ref {
    const values = [...t.members.values()].map((m) => {
      if (typeof m.value === "number") throw new Refusal(`${t.name}: the member ${m.name} is a number: only enums of text are generated to C#`);
      return typeof m.value === "string" ? m.value : m.name;
    });
    return this.stringEnum(this.identity(t), t.namespace, member(t.name), [...new Set(values)], getDoc(this.program, t));
  }

  private union(t: Union, target: Type, hint: string): Ref {
    if (isTaggedUnion(t)) return this.sumType(t, [], hint, true);
    // A nullable use of a named union or enum is that type, which keeps its own name and converter: it is not spread into cases (and written again under another name).
    const variants = [...t.variants.values()];
    const present = variants.filter((v) => !isNull(v.type));
    if (present.length === 1 && variants.length > 1 && (present[0].type.kind === "Union" || present[0].type.kind === "Enum") && present[0].type.name && present[0].type !== t) {
      return this.ref(present[0].type, target, hint);
    }
    const flat = flattenUnion(t);
    const nonNull = flat.filter(([, v]) => !isNull(v.type));
    // (Named unions of literals inside this one are spread: their values are this one's too.)
    const leaves = deep(flat).filter((v) => !isNull(v));
    if (leaves.length > 0) {
      const values = stringValues(leaves);
      if (values) {
        const name = t.name ? member(t.name) : member(hint);
        const identity = t.name ? this.identity(t) : this.anonymousIdentity("enum", hint, values);
        return this.stringEnum(identity, t.name ? t.namespace : this.hintNamespace, name, values, t.name ? getDoc(this.program, t) : undefined);
      }
    }
    if (nonNull.length === 1) return this.ref(nonNull[0][1].type, target, hint);
    if (!nonNull.length) {
      if (!flat.length) throw new Refusal(`${t.name ?? hint}: a union without variants is not generated to C#`);
      return this.ref(flat[0][1].type, target, hint);
    }
    // Variants that are all the same kind of text (two address scalars) are that text.
    if (nonNull.every(([, v]) => v.type.kind === "Scalar")) {
      const refs = nonNull.map(([, v]) => this.ref(v.type, v.type, hint));
      const first = refs[0];
      if (refs.every((r) => r.code === first.code && literalOf(r) === undefined)) {
        if (!first.json) return first;
        const formats = refs.map((r, i) => this.limits(nonNull[i][1].type, r).format ?? r.json?.format);
        return { ...first, json: { ...first.json, format: formats.every((f) => f === formats[0]) ? formats[0] : undefined } };
      }
    }
    const taken = this.withoutOverlap(t.name ?? hint, nonNull.map(([key, v]) => [key, v.type] as [string | symbol, Type]));
    if (taken.length === 1) return this.ref(taken[0][1], target, hint);
    return this.sumType(t, taken, hint, false);
  }

  /**
   * The variants of a union that is read as the one variant a value fits, with the ones another variant already takes left out: a plain `string` takes every literal and enum of
   * text (`"a" | "b" | string` is a string), a plain number every number literal, `boolean` `true` and `false`. Two plain scalars of one kind (`int32 | int64`) take the same values, so
   * a value would be both of them and none could be read: that is refused.
   */
  private withoutOverlap(where: string, variants: [string | symbol, Type][]): [string | symbol, Type][] {
    const kindOf = (t: Type): "string" | "number" | "boolean" | undefined => {
      if (t.kind === "String") return "string";
      if (t.kind === "Number") return "number";
      if (t.kind === "Boolean") return "boolean";
      // (A union that is only literals, or enums, of one kind, named or not, is that kind: `Known | string` is a string.)
      if (t.kind === "Union") {
        if (isTaggedUnion(t)) return undefined;
        const kinds = new Set(deep(flattenUnion(t)).filter((v) => !isNull(v)).map((v) => kindOf(v)));
        return kinds.size === 1 && !kinds.has(undefined) ? [...kinds][0] : undefined;
      }
      if (t.kind === "EnumMember") return typeof t.value === "number" ? "number" : "string";
      if (t.kind === "Enum") { const values = [...t.members.values()].map((m) => m.value ?? m.name); return values.every((v) => typeof v === "number") ? "number" : "string"; }
      if (t.kind !== "Scalar") return undefined;
      const std = standardScalar(t);
      // (A date, a duration, a url, bytes are a string on the wire: a plain string takes them.)
      if (std === "string" || (std && STRING_LIKE.has(std))) return "string";
      if (std === "boolean") return "boolean";
      return std && NUMBERS.has(std) ? "number" : undefined;
    };
    // (Only the standard scalar itself is wide: a scalar of the contract that extends it states something more.)
    const wide = (t: Type) => t.kind === "Scalar" && t.namespace?.name === "TypeSpec" && !STRING_LIKE.has(t.name);
    const absorbed = new Set<number>();
    for (const kind of ["string", "number", "boolean"] as const) {
      const of = variants.map(([, t], i) => [t, i] as const).filter(([t]) => kindOf(t) === kind);
      const wides = of.filter(([t]) => wide(t));
      if (wides.length > 1) throw new Refusal(`${where}: the variants ${getTypeName(wides[0][0])} and ${getTypeName(wides[1][0])} of the union take the same ${kind} values, so a value would be both and none could be read: write one type`);
      if (wides.length === 1) for (const [t, i] of of) if (!wide(t)) absorbed.add(i);
    }
    return variants.filter((_, i) => !absorbed.has(i));
  }

  /**
   * A union of types that are not literals: a class that holds one case for each variant, with a converter that reads a value as the variant it is. A union marked
   * `@discriminated` is read by the value of its tag (the variant itself, with envelope `none`, or `{ tag, value }`); another is read as the one variant that takes it (each
   * is tried, and a value that none or more than one takes is refused; a model closed with `additionalProperties: false` refuses a member it does not list, an open one accepts and ignores it, so the variants of an open union must tell apart by their required members or literals).
   */
  private sumType(t: Union, variants: [string | symbol, Type][], hint: string, discriminated: boolean): Ref {
    const suffix = this.visibilitySuffix(t);
    const name = (t.name ? this.nameOf(t) : member(hint)) + suffix;
    const identity = (t.name ? this.identity(t) : this.anonymousIdentity("union", hint, this.number(t))) + (suffix ? `#${suffix}` : "");
    const where = t.name ?? hint;
    let tag: SumTag | undefined;
    if (discriminated) {
      const union = readTaggedUnion(this.program, t);
      if (!union) throw new Refusal(`${where}: @discriminated is not valid here: the compiler could not read its variants`);
      if (union.defaultVariant) throw new Refusal(`${where}: @discriminated with a default variant is not generated to C# yet`);
      tag = union.tag;
      variants = [...union.variants.entries()].map(([key, variant]) => [key, variant] as [string | symbol, Type]);
    }
    return this.sumTypeOf(identity, t.name ? t.namespace : this.hintNamespace, name, t.name ? getDoc(this.program, t) ?? "" : "", tag, (allocate) => {
      const cases = variants.map(([key, type], index) => {
        const caseName = allocate(typeof key === "string" ? member(key) : type.kind === "Model" && type.name ? member(type.name) : `Variant${index + 1}`);
        const hint = `${name}${caseName}`;
        const empty = !tag && type.kind === "Model" && !type.name && !type.baseModel && !type.indexer && !type.properties.size;
        const ref = empty ? this.model(type, hint, true) : this.ref(type, type, hint);
        const declaresTag = !!tag && tag.envelope === "none" && this.declaresProperty(type, tag.property);
        const list = listModelOf(type);
        const itemType = list?.indexer?.key.name === "integer" ? list.indexer.value : undefined;
        const itemFormat = ref.kind === "array" && ref.item?.kind === "string" && itemType ? this.formatOf(itemType) ?? ref.item.json?.format : undefined;
        return { ref, caseName, key: typeof key === "string" ? key : undefined, declaresTag, nullable: isNullable(type), nullOnly: ref.literal === null, itemFormat };
      });
      if (!tag) {
        // Untagged variants with identical readers would match the same values and make every match ambiguous.
        const seen = new Map<string, string>();
        const types = new Map<Type, string>();
        cases.forEach((c, index) => {
          const type = variants[index][1];
          // The converter ignores OpenAPI formats, but applies explicit null guards along paths to generated unions.
          const identity = c.ref.collection ? JSON.stringify([readerTypeKey(c.ref), unionItems(c.ref)]) : undefined;
          const earlier = types.get(type) ?? (identity === undefined ? undefined : seen.get(identity));
          if (earlier !== undefined) throw new Refusal(`${name}: the variants ${earlier} and ${c.caseName} of the union take the same values (${c.ref.code}), so a value would be both and none could be read: write one type, or tag the union with @discriminated`);
          types.set(type, c.caseName);
          if (identity !== undefined) seen.set(identity, c.caseName);
        });
      }
      return cases;
    });
  }

  /** A sum type of cases built by `makeCases` once the type is known to be new (a case may refer to the type itself). */
  private sumTypeOf(identity: string, ns: Namespace | undefined, name: string, docText: string, tag: SumTag | undefined, makeCases: (allocate: (name: string) => string) => SumCase[]): Ref {
    const fq = this.declare(identity, ns, name, (csNs) => {
      const reg = `global::${this.registryNamespace}.ContractsOpenApi`;
      this.registryUsed = true;
      const used = new Set([name, "Value", "EqualityContract", "PrintMembers", "Deconstruct", "Clone", "ToString", "Equals", "GetHashCode", "GetType", "MemberwiseClone", "Finalize", "ReferenceEquals"]);
      const converter = uniqueName("WireConverter", used);
      const previousNamespace = this.hintNamespace;
      this.hintNamespace = ns;
      let cases: SumCase[];
      try {
        cases = makeCases((candidate) => uniqueName(candidate, used));
      } finally {
        this.hintNamespace = previousNamespace;
      }
      const caseType = (c: SumCase) => c.ref.code + (c.nullable ? "?" : "");
      const jsonLiteral = (c: SumCase) => literalOf(c.ref) === undefined ? "null" : q(JSON.stringify(literalOf(c.ref)));
      const schemaItems = (c: SumCase) => {
        const shape = unionItems(c.ref);
        return (shape && /[AD]/.test(shape) ? `, items: ${q(shape)}` : "") + (c.itemFormat ? `, itemFormat: ${q(c.itemFormat)}` : "");
      };
      const checkedItems = (c: SumCase, value: string) => {
        const invalid = invalidUnionItems(unionItems(c.ref), "items!");
        return invalid ? `${reg}.CheckedCollectionItems(${value}, items => ${invalid})` : value;
      };
      const doc = this.options.docs ? xmlDoc([docText]) : "";
      const J = "global::System.Text.Json";
      const read: string[] = [];
      if (tag) {
        const t0 = tag;
        read.push(
          `        if (element.ValueKind != ${J}.JsonValueKind.Object || !element.TryGetProperty(${q(t0.property)}, out var tag) || tag.ValueKind != ${J}.JsonValueKind.String)`, "        {",
          `            throw new ${J}.JsonException(${q(`${name} needs the property ${t0.property}, which says which variant it is.`)});`, "        }", "",
          ...(t0.envelope === "object" ? [
            `        if (!element.TryGetProperty(${q(t0.boxed)}, out var payload))`, "        {",
            `            throw new ${J}.JsonException(${q(`${name} needs the payload property ${t0.boxed}.`)});`, "        }", "",
          ] : []),
          "        return tag.GetString() switch", "        {",
          ...cases.map((c) => {
            if (t0.envelope === "object") {
              const value = `ReadPayload<${caseType(c)}>(payload, options, ${c.nullable ?? false}, ${c.nullOnly ?? false}, ${jsonLiteral(c)})`;
              return `            ${q(c.key!)} => new ${name}.${c.caseName}(${checkedItems(c, value)}),`;
            }
            const value = c.declaresTag
              ? `${J}.JsonSerializer.Deserialize<${c.ref.code}>(element, options)!`
              : `WithoutTag<${c.ref.code}>(element, options)`;
            return `            ${q(c.key!)} => new ${name}.${c.caseName}(${checkedItems(c, value)}),`;
          }),
          `            _ => throw new ${J}.JsonException("${name} has no variant told \\"" + tag.GetString() + "\\"."),`, "        };",
        );
      } else {
        read.push(`        ${name}? found = null;`);
        for (const c of cases) {
          const literal = literalOf(c.ref) === undefined ? "" : `${reg}.MatchesLiteral(element, ${jsonLiteral(c)}) && `;
          const value = `value${c.caseName}`;
          const invalid = invalidUnionItems(unionItems(c.ref), `${value}!`);
          read.push(`        if (${literal}TryRead<${c.ref.code}>(element, options, out var ${value})${invalid ? ` && !(${invalid})` : ""})`, "        {",
            `            found = found is null ? new ${name}.${c.caseName}(value${c.caseName}!) : throw new ${J}.JsonException("A value of ${name} is taken by more than one variant.");`, "        }", "");
        }
        read.push(`        return found ?? throw new ${J}.JsonException("A value of ${name} is taken by no variant.");`);
      }
      const write = cases.map((c) => {
        const value = checkedItems(c, "c.Value");
        const body = tag?.envelope === "object"
          ? `WriteTagged(writer, ${q(tag.property)}, ${q(c.key!)}, ${q(tag.boxed)}, ${value}, options);`
          : tag && !c.declaresTag
          ? `WriteTagged(writer, ${q(tag.property)}, ${q(c.key!)}, null, ${value}, options);`
          : `${J}.JsonSerializer.Serialize(writer, ${value}, ${tag ? "options" : `${reg}.StrictNumbers(options)`});`;
        const literal = literalOf(c.ref);
        const invalid = literal === undefined ? undefined : `${c.nullable && literal !== null ? "c.Value is not null && " : ""}${literalMismatch("c.Value", literal)}`;
        const guard = invalid ? `\n                if (${invalid}) throw new ${J}.JsonException("The value does not match the union case literal.");` : "";
        return `            case ${name}.${c.caseName} c:${guard}\n                ${body}\n                break;`;
      });
      const helpers = tag
        ? [
          "", "    private static void WriteTagged<T>(" + J + ".Utf8JsonWriter writer, string tag, string value, string? boxed, T inner, " + J + ".JsonSerializerOptions options)", "    {",
          "        if (boxed is null)", "        {",
          `            var node = ${J}.JsonSerializer.SerializeToNode(inner, options)!.AsObject();`,
          "            node[tag] = value;", "            node.WriteTo(writer);", "            return;", "        }", "",
          "        writer.WriteStartObject();", "        writer.WriteString(tag, value);", "        writer.WritePropertyName(boxed);",
          `        ${J}.JsonSerializer.Serialize(writer, inner, options);`, "        writer.WriteEndObject();", "    }",
          ...(tag.envelope === "object" ? [
            "", `    private static T ReadPayload<T>(${J}.JsonElement payload, ${J}.JsonSerializerOptions options, bool nullable, bool nullOnly, string? literal)`, "    {",
            `        if (payload.ValueKind == ${J}.JsonValueKind.Null && nullable) return default!;`,
            `        if (nullOnly || (literal is not null && !${reg}.MatchesLiteral(payload, literal)))`, "        {",
            `            throw new ${J}.JsonException("The payload does not match the union case literal.");`, "        }", "",
            `        var value = ${J}.JsonSerializer.Deserialize<T>(payload, options);`,
            `        return value is null ? throw new ${J}.JsonException("The union case needs a non-null payload.") : value;`, "    }",
          ] : []),
          "", "    private static T WithoutTag<T>(" + J + ".JsonElement element, " + J + ".JsonSerializerOptions options)", "    {",
          `        var node = ${J}.Nodes.JsonNode.Parse(element.GetRawText())!.AsObject();`,
          `        node.Remove(${q(tag.property)});`, `        return ${J}.JsonSerializer.Deserialize<T>(node, options)!;`, "    }",
        ]
        : [
          "", "    private static bool TryRead<T>(" + J + ".JsonElement element, " + J + ".JsonSerializerOptions options, out T? value)", "    {",
          "        try", "        {",
          "            // A closed model refuses an unknown member here, as it does on its own; an open one accepts and ignores it.",
          "            var type = options.GetTypeInfo(typeof(T));",
          `            if (element.ValueKind == ${J}.JsonValueKind.Object && type.Kind == ${J}.Serialization.Metadata.JsonTypeInfoKind.Object)`,
          "            {",
          "                var comparison = options.PropertyNameCaseInsensitive ? global::System.StringComparison.OrdinalIgnoreCase : global::System.StringComparison.Ordinal;",
          "                foreach (var property in element.EnumerateObject())", "                {",
          "                    var member = global::System.Linq.Enumerable.FirstOrDefault(type.Properties, p => string.Equals(p.Name, property.Name, comparison));",
          "                    if (member is null)", "                    {",
          "                        // A member the model does not list refuses the case only when the model is closed; an open model accepts and ignores it, as the schema says.",
          `                        if (type.UnmappedMemberHandling == ${J}.Serialization.JsonUnmappedMemberHandling.Disallow)`, "                        {",
          "                            value = default;", "                            return false;", "                        }", "",
          "                        continue;", "                    }", "",
          `                    if (property.Value.ValueKind == ${J}.JsonValueKind.Null && ((!member.IsSetNullable && !${reg}.IsOptional(member.PropertyType)) ||`,
          `                        global::System.Linq.Enumerable.Any(global::System.Attribute.GetCustomAttributes(type.Type, typeof(${reg}.WithoutNullAttribute)),`,
          `                            a => ((${reg}.WithoutNullAttribute)a).Property == member.Name)))`, "                    {",
          "                        value = default;", "                        return false;", "                    }", "                }", "            }", "",
          `            value = ${J}.JsonSerializer.Deserialize<T>(element, ${reg}.StrictNumbers(options));`, "            return value is not null;", "        }",
          `        catch (${J}.JsonException)`, "        {", "            value = default;", "            return false;", "        }", "    }",
        ];
      const converterLines = [
        `/// <summary>Reads a value of <see cref="${name}"/> as the variant it is, and writes the variant.</summary>`,
        `internal sealed class ${converter} : ${JS}.JsonConverter<${name}>`, "{",
        `    public ${converter}() { }`, "",
        `    public override ${name}? Read(ref ${J}.Utf8JsonReader reader, global::System.Type typeToConvert, ${J}.JsonSerializerOptions options)`, "    {",
        `        using var document = ${J}.JsonDocument.ParseValue(ref reader);`, "        var element = document.RootElement;",
        ...read, "    }", "",
        `    public override void Write(${J}.Utf8JsonWriter writer, ${name} value, ${J}.JsonSerializerOptions options)`, "    {",
        "        switch (value)", "        {", ...write, `            default:\n                throw new ${J}.JsonException("The value is not a variant of ${name}.");`, "        }", "    }",
        ...helpers, "}",
      ];
      return [
        `namespace ${csNs};`, "",
        `${doc}[${JS}.JsonConverter(typeof(${name}.${converter}))]`,
        ...(tag ? [`[${reg}.UnionTag(${q(tag.property)}, ${tag.envelope === "object" ? q(tag.boxed) : "null"})]`] : []),
        ...cases.map((c) => `[${reg}.UnionCase(typeof(${c.ref.code}), ${c.key === undefined ? "null" : q(c.key)}, ${jsonLiteral(c)}${c.nullOnly ? ", true, true" : c.nullable ? ", true" : ""}${schemaItems(c)})]`),
        `public abstract record ${name}`, "{", `    private ${name}()`, "    {", "    }", "",
        cases.map((c) => `    public sealed record ${c.caseName}(${caseType(c)} Value) : ${name};`).join("\n\n"), "",
        ...converterLines.flatMap((line) => line.split("\n").map((part) => part ? `    ${part}` : "")), "}", "",
      ].join("\n");
    });
    return { code: fq, value: false, kind: "other", sum: true };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // JSON Schema stated by @extension
  // -------------------------------------------------------------------------------------------------------------------

  /**
   * The C# type of a JSON Schema that a contract states with `@extension`s on a scalar of its own (a scalar that extends nothing): TypeSpec cannot say a `oneOf` over types
   * of the contract with a discriminator mapping, an `allOf`, or an object written in place, so the contract carries them as the schema they are. `scope` names where the
   * schema is (the identity of its types, and the namespace its `$ref`s are looked for from).
   */
  private fromSchema(js: Record<string, any>, name: string, scope: SchemaScope): Ref {
    const named = (ref: unknown): Type => {
      const found = typeof ref === "string" ? findNamed(scope.ns, ref.split("/").pop()!) : undefined;
      if (!found) throw new Refusal(`${name}: the $ref ${JSON.stringify(ref)} names no type of the contract`);
      return found;
    };
    if (typeof js.$ref === "string") {
      const target = named(js.$ref);
      return this.ref(target, target, member(name));
    }
    const alternatives = js.oneOf ?? js.anyOf;
    if (Array.isArray(alternatives)) return this.alternatives(js, alternatives, name, scope, named);
    if (Array.isArray(js.allOf)) return this.merged(js.allOf, name, scope, named);
    return this.primitive(js, name, scope);
  }

  /** A schema of one primitive, a list, or a value that is one text. */
  private primitive(js: Record<string, any>, name: string, scope: SchemaScope): Ref {
    const types = (Array.isArray(js.type) ? js.type : [js.type]).filter((x: unknown) => x !== "null");
    if (typeof js.const === "string") {
      const ref = constantRef(js.const);
      if (typeof js.format === "string") ref.json!.format = js.format;
      return ref;
    }
    if (js.const === null || typeof js.const === "number" || typeof js.const === "boolean") return constantRef(js.const);
    if (Array.isArray(js.enum) && js.enum.length && js.enum.every((v: unknown) => typeof v === "string")) {
      return this.stringEnum(`schema-enum:${scope.id}/${name}`, scope.ns, member(name), [...new Set<string>(js.enum)], undefined);
    }
    if (types.length === 0 && (js.type === "null" || (Array.isArray(js.type) && js.type.length > 0))) return constantRef(null);
    if (types.length !== 1) throw new Refusal(`${name}: a schema of ${types.length ? types.join(" or ") : "no type"} is not generated to C#`);
    switch (types[0]) {
      case "string":
        if (js.format === "date-time") return { code: "global::System.DateTimeOffset", value: true, kind: "other", json: { type: "string", format: "date-time" } };
        if (js.format === "date") return { code: "global::System.DateOnly", value: true, kind: "other", json: { type: "string", format: "date" } };
        return { code: "string", value: false, kind: "string", json: { type: "string", format: typeof js.format === "string" ? js.format : undefined } };
      case "integer": return js.format === "int32" ? { code: "int", value: true, kind: "number", json: { type: "integer", format: "int32" } } : { code: "long", value: true, kind: "number", json: { type: "integer", format: "int64" } };
      case "number": return { code: "double", value: true, kind: "number", json: { type: "number", format: "double" } };
      case "boolean": return { code: "bool", value: true, kind: "other", json: { type: "boolean" } };
      case "array": {
        if (typeof js.items !== "object" || js.items === null) throw new Refusal(`${name}: a list states no items`);
        const item = this.under(this.visibility | Visibility.Item, () => this.fromSchema(js.items, `${name}Item`, scope));
        return this.collection("array", item, schemaNullable(js.items, scope.ns));
      }
      default: throw new Refusal(`${name}: a schema of ${String(types[0])} written in place is not generated to C#`);
    }
  }

  /** A `oneOf` or `anyOf`: a text, a type of the contract, or the variants it is read as. */
  private alternatives(js: Record<string, any>, alternatives: Record<string, any>[], name: string, scope: SchemaScope, named: (ref: unknown) => Type): Ref {
    const rest = alternatives.filter((a) => a.type !== "null");
    if (rest.length === 1) return this.fromSchema(rest[0], name, scope);
    if (rest.length > 0 && rest.every((a) => a.type === "string" && a.enum === undefined && a.const === undefined)) {
      const format = typeof rest[0].format === "string" && rest.every((a) => a.format === rest[0].format) ? rest[0].format : undefined;
      return { code: "string", value: false, kind: "string", json: { type: "string", format } };
    }
    const suffix = this.visibilitySuffix(undefined, js, scope.ns);
    const nm = member(name) + suffix;
    const identity = `schema-union:${scope.id}/${name}${suffix ? `#${suffix}` : ""}`;
    if (rest.length > 0 && rest.every((a) => typeof a.$ref === "string")) {
      const discriminator = js.discriminator as { propertyName?: string; mapping?: Record<string, string> } | undefined;
      const entries: [string, Type][] = discriminator?.mapping
        ? Object.entries(discriminator.mapping).map(([key, ref]) => [key, named(ref)] as [string, Type])
        : rest.map((a) => [String(a.$ref).split("/").pop()!, named(a.$ref)] as [string, Type]);
      const tag = discriminator?.propertyName ? { property: discriminator.propertyName, envelope: "none" as const, boxed: "value" } : undefined;
      return this.sumTypeOf(identity, scope.ns, nm, "", tag, (allocate) => {
        return entries.map(([key, target]) => {
          const caseName = allocate(member(key));
          const ref = this.ref(target, target, `${nm}${caseName}`);
          return { ref, caseName, key: tag ? key : undefined, declaresTag: !!tag && this.declaresProperty(target, tag.property) };
        });
      });
    }
    if (rest.length > 0 && rest.every((a) => a.type === "object" && typeof a.properties === "object")) {
      // Objects written in place are told apart by the property that is a different `const` text in each (`action`).
      const first = Object.keys(rest[0].properties as object).find((p) => rest.every((a) => typeof a.properties[p]?.const === "string" && (a.required ?? []).includes(p)));
      const keys = first ? rest.map((a) => a.properties[first].const as string) : [];
      if (!first || new Set(keys).size !== keys.length) throw new Refusal(`${name}: the objects of the schema have no property that is a different constant in each, to tell them apart`);
      const tag = { property: first, envelope: "none" as const, boxed: "value" };
      return this.sumTypeOf(identity, scope.ns, nm, "", tag, (allocate) => {
        return rest.map((a, index) => {
          const caseName = allocate(member(keys[index]));
          const className = `${nm}${caseName}`;
          const fq = this.declare(`${identity}/object/${keys[index]}`, scope.ns, className, (csNs) => this.objectClass(a, className, csNs, scope));
          return { ref: { code: fq, value: false, kind: "other" }, caseName, key: keys[index], declaresTag: true };
        });
      });
    }
    throw new Refusal(`${name}: a ${js.oneOf ? "oneOf" : "anyOf"} of ${rest.length} schemas that are neither all text, nor all types of the contract, nor all objects is not generated to C#`);
  }

  /** An `allOf`: a class that holds the properties of every type of the contract and every object written in place in it; a property stated twice is the later one. */
  private merged(parts: Record<string, any>[], name: string, scope: SchemaScope, named: (ref: unknown) => Type): Ref {
    const models = parts.map((part) => (typeof part.$ref === "string" ? named(part.$ref) : undefined));
    for (const m of models) if (m && m.kind !== "Model") throw new Refusal(`${name}: an allOf over ${m.kind === "Union" ? "a union" : "a type that is not a model"} is not generated to C#`);
    const suffix = this.visibilitySuffix(undefined, { allOf: parts }, scope.ns);
    const className = member(name) + suffix;
    const fq = this.declare(`schema-merged:${scope.id}/${name}${suffix ? `#${suffix}` : ""}`, scope.ns, className, (csNs) => {
      const members = new Map<string, ClassMember>();
      parts.forEach((part, index) => {
        const model = models[index] as Model | undefined;
        if (model) {
          for (const p of this.modelMembers(model, className)) members.set(p.name, p);
        } else if (part.type === "object" && typeof part.properties === "object") {
          for (const p of this.schemaMembers(part, className, scope)) members.set(p.name, p);
        } else throw new Refusal(`${name}: a part of the allOf is neither a type of the contract nor an object written in place`);
      });
      return this.classFrom(name, className, csNs, [...members.values()], false, "");
    });
    return { code: fq, value: false, kind: "other" };
  }

  /** A closed class for an object written in place. */
  private objectClass(js: Record<string, any>, className: string, csNs: string, scope: SchemaScope): string {
    const before = this.hintNamespace;
    this.hintNamespace = scope.ns;
    try {
      return this.classFrom(className, className, csNs, this.schemaMembers(js, className, scope), js.additionalProperties === false, typeof js.description === "string" ? js.description : "");
    } finally {
      this.hintNamespace = before;
    }
  }

  private schemaMembers(js: Record<string, any>, owner: string, scope: SchemaScope): ClassMember[] {
    const required = new Set<string>(js.required ?? []);
    return Object.entries(js.properties as Record<string, Record<string, any>>).map(([propertyName, schema]) => {
      const optional = !required.has(propertyName);
      const nullable = schemaNullable(schema, scope.ns);
      return { name: propertyName, optional, nullable, text: (n: string) => this.schemaProperty(propertyName, schema, n, optional, nullable, owner, scope) };
    });
  }

  private schemaProperty(propertyName: string, schema: Record<string, any>, n: string, optional: boolean, nullable: boolean, owner: string, scope: SchemaScope): string {
    const type = this.fromSchema(schema, `${owner}${member(propertyName)}`, scope);
    const doc = this.options.docs && typeof schema.description === "string" ? xmlDoc([schema.description], "    ") : "";
    const attrs = [`[${JS}.JsonPropertyName(${q(propertyName)})]`];
    const where = `${owner}.${propertyName}`;
    attrs.push(...this.constraintsOf({
      minLength: countLimit("minLength", schema.minLength, where), maxLength: countLimit("maxLength", schema.maxLength, where), pattern: schema.pattern, format: schema.format,
      minItems: countLimit("minItems", schema.minItems, where), maxItems: countLimit("maxItems", schema.maxItems, where),
      ...(type.kind === "number" ? numericRange({ min: schema.minimum, max: schema.maximum, minX: schema.exclusiveMinimum, maxX: schema.exclusiveMaximum }, type, where) : {}),
    }, type, true, optional && nullable));
    const format = (typeof schema.format === "string" ? schema.format : type.json?.format);
    if (type.kind === "string" && type.code === "string" && format !== undefined) {
      this.registryUsed = true;
      attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.Format(${q(format)})]`);
    }
    return this.modelProperty(doc, attrs, type, n, optional, nullable);
  }

  /** The namespace an unnamed enum or model belongs to: that of the type being written. */
  hintNamespace: Namespace | undefined;

  private model(t: Model, hint: string, closedEmpty = false): Ref {
    const stated = extensionSchema(t);
    if (stated) {
      const kind = stated.type;
      if (stated.const === null || typeof stated.const === "number" || typeof stated.const === "boolean") return constantRef(stated.const);
      const constant = stated.const !== undefined ? String(stated.const) : undefined;
      const values = constant !== undefined ? [constant] : Array.isArray(stated.enum) ? stated.enum.map(String) : undefined;
      const format = typeof stated.format === "string" ? stated.format : undefined;
      if (kind === "string") return { code: "string", value: false, kind: "string", json: { type: "string", format, values }, constant };
      if (kind === "integer") return { code: "long", value: true, kind: "number", json: { type: "integer", format: "int64" } };
      if (kind === "number") return { code: "double", value: true, kind: "number", json: { type: "number", format: "double" } };
      if (kind === "boolean") return { code: "bool", value: true, kind: "other", json: { type: "boolean" } };
      throw new Refusal(`${t.name ?? hint}: a model that states a ${String(kind)} with @extension is not generated to C# yet`);
    }
    const element = elementOf(t);
    if (t.name === "Array" && element && (!t.indexer || t.namespace?.name === "TypeSpec")) {
      const inner = this.refItem(element, `${hint}Item`);
      return this.collection("array", inner, isNullable(element));
    }
    if (t.name === "Record" && element && t.namespace?.name === "TypeSpec") {
      const inner = this.refItem(element, `${hint}Value`);
      return this.collection("dictionary", inner, isNullable(element));
    }
    if (t.indexer && t.properties.size === 0 && !t.baseModel && !isNever(t.indexer.value)) {
      const inner = this.refItem(t.indexer.value, `${hint}Item`);
      return this.collection(t.indexer.key.name === "integer" ? "array" : "dictionary", inner, isNullable(t.indexer.value));
    }
    if (!closedEmpty && !t.name && t.properties.size === 0 && !t.baseModel && !t.indexer) return { code: "global::System.Collections.Generic.IReadOnlyDictionary<string, global::System.Text.Json.JsonElement>", value: false, kind: "other" };
    // A model that holds a property that is not visible to every visibility is a class for each one a request or a response is written under: the one of a response keeps the name.
    const suffix = this.visibilitySuffix(t);
    const name = (t.name ? this.nameOf(t) : member(hint)) + suffix;
    const identity = (t.name ? this.identity(t) : this.anonymousIdentity("model", hint, this.number(t))) + (suffix ? `#${suffix}` : "");
    const fq = this.declare(identity, t.name ? t.namespace : this.hintNamespace, name, (csNs) => this.classOf(t, name, csNs, closedEmpty));
    return { code: fq, value: false, kind: "other" };
  }

  private collection(kind: "array" | "dictionary", item: Ref, nullable: boolean): Ref {
    const value = item.code + (nullable ? "?" : "");
    const collection = { kind, item, nullable };
    return kind === "array"
      ? { code: `global::System.Collections.Generic.IReadOnlyList<${value}>`, value: false, kind: "array", item, collection }
      : { code: `global::System.Collections.Generic.IReadOnlyDictionary<string, ${value}>`, value: false, kind: "other", collection };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Models
  // -------------------------------------------------------------------------------------------------------------------

  private closedByExtension(t: Model): boolean {
    for (let m: Model | undefined = t; m; m = m.baseModel) {
      if ((getExtensions(this.program, m) as ReadonlyMap<string, unknown>).get("additionalProperties") === false) return true;
    }
    return false;
  }

  /** The name a property has in JSON: `@encodedName("application/json", ...)` says it, or else its own. */
  wireName(p: ModelProperty): string {
    return resolveEncodedName(this.program, p, "application/json");
  }

  /** Whether reads and writes of the variant already carry the tag on the wire. */
  private declaresProperty(t: Type, property: string, visibility = this.visibility): boolean {
    if (t.kind === "Model") return ownAndInherited(t).some((p) => this.wireName(p) === property && this.includes(p, visibility));
    if (t.kind === "Union") {
      const variants = flattenUnion(t).filter(([, v]) => !isNull(v.type));
      return variants.length > 0 && variants.every(([, v]) => this.declaresProperty(v.type, property, visibility));
    }
    return false;
  }

  private modelMembers(t: Model, owner: string): ClassMember[] {
    return ownAndInherited(t).filter((p) => this.includes(p)).map((p) => ({
      name: p.name, wire: this.wireName(p), optional: this.optional(p), nullable: isNullable(p.type), text: (n) => this.property(p, n, owner),
    }));
  }

  private classOf(t: Model, name: string, csNs: string, closedEmpty: boolean): string {
    if (t.indexer && !isNever(t.indexer.value)) throw new Refusal(`${t.name ?? name}: a model that types the keys it does not list (...Record<T>) is not generated to C# yet`);
    const closed = closedEmpty || (!!t.indexer && isNever(t.indexer.value)) || this.closedByExtension(t);
    const before = this.hintNamespace;
    this.hintNamespace = t.name ? t.namespace : before;
    try {
      return this.classFrom(t.name ?? name, name, csNs, this.modelMembers(t, name), closed, getDoc(this.program, t) ?? getSummary(this.program, t) ?? "");
    } finally {
      this.hintNamespace = before;
    }
  }

  /** A class from its members: each says its name in the contract, whether it may be left out or be null, and how it is written under the C# name it is given. */
  private classFrom(label: string, name: string, csNs: string, props: ClassMember[], closed: boolean, docText: string): string {
    const used = new Map<string, string>();
    const members = props.map((p) => {
      const n = member(p.name);
      if (n === name) throw new Refusal(`${label}.${p.name}: a member cannot be named as its class in C#: rename the property in the contract`);
      const other = used.get(n);
      if (other !== undefined) throw new Refusal(`${label}: the properties ${other} and ${p.name} are both the C# member ${n}: rename one in the contract`);
      used.set(n, p.name);
      return p.text(n);
    });
    const unnull = props.filter((p) => p.optional && !p.nullable).map((p) => p.wire ?? p.name);
    if (unnull.length) this.registryUsed = true;
    const withoutNull = unnull.map((p) => `[global::${this.registryNamespace}.ContractsOpenApi.WithoutNull(${q(p)})]\n`).join("");
    const doc = xmlDoc(this.options.docs ? [docText] : []);
    return [
      `namespace ${csNs};`, "",
      `${doc}${withoutNull}${closed ? `[${JS}.JsonUnmappedMemberHandling(${JS}.JsonUnmappedMemberHandling.Disallow)]\n` : ""}public sealed partial class ${name}`, "{",
      members.join("\n\n"), "}", "",
    ].join("\n").replace(/\n\n\}\n$/, "\n}\n").replace(/\{\n\n\}/, "{\n}");
  }

  /** What a property, a parameter or a body says of its type that the schema holds: the limits of its kind. A scalar of the contract states limits for each use of it: the use's own come first. */
  /** The format a text type states (`@format`), read without its limits: a limit the output does not write is not checked here (a list item is only asked its format). */
  formatOf(target: Type): string | undefined {
    const unwrap = (x: Type): Type => {
      if (x.kind !== "Union") return x;
      const variants = flattenUnion(x).filter(([, v]) => !isNull(v.type));
      return variants.length === 1 ? unwrap(variants[0][1].type) : x;
    };
    const underlying = unwrap(target.kind === "ModelProperty" ? target.type : target);
    const own = getFormat(this.program, target);
    if (own !== undefined) return own;
    for (let s = underlying.kind === "Scalar" ? underlying : undefined; s && s.namespace?.name !== "TypeSpec"; s = s.baseScalar) {
      const f = getFormat(this.program, s);
      if (f !== undefined) return f;
    }
    return undefined;
  }

  limits(target: Type, ref: Ref, where = getTypeName(target)): Limits {
    const p = this.program;
    const chain: Type[] = [target];
    // (A property of `Cursor | null` has the limits of `Cursor`: the union holds the one type and null.)
    const unwrap = (x: Type): Type => {
      if (x.kind !== "Union") return x;
      const variants = flattenUnion(x).filter(([, v]) => !isNull(v.type));
      return variants.length === 1 ? unwrap(variants[0][1].type) : x;
    };
    const underlying = unwrap(target.kind === "ModelProperty" ? target.type : target);
    for (let s = underlying.kind === "Scalar" ? underlying : undefined; s && s.namespace?.name !== "TypeSpec"; s = s.baseScalar) {
      if (s !== target) chain.push(s);
    }
    const first = <T>(get: (program: Program, t: Type) => T | undefined): T | undefined => {
      for (const c of chain) { const v = get(p, c); if (v !== undefined) return v; }
      return undefined;
    };
    const count = (name: string, get: typeof getMinLengthAsNumeric) => countLimit(name, first(get)?.asBigInt(), where);
    if (ref.kind === "string") return { minLength: count("minLength", getMinLengthAsNumeric), maxLength: count("maxLength", getMaxLengthAsNumeric), pattern: first(getPattern), format: first(getFormat) };
    if (ref.kind === "array") return { minItems: count("minItems", getMinItemsAsNumeric), maxItems: count("maxItems", getMaxItemsAsNumeric) };
    if (ref.kind === "number") {
      if (!integerDomain(ref.code)) return numericRange({ min: first(getMinValue), max: first(getMaxValue), minX: first(getMinValueExclusive), maxX: first(getMaxValueExclusive) }, ref, where);
      const bound = (get: typeof getMinValueAsNumeric, decorator: typeof $minValue): BoundValue | undefined => {
        for (const source of chain) {
          const n = get(p, source);
          if (n === undefined) continue;
          // TypeSpec can reuse one numeric literal type for distinct spellings that round to
          // the same JS number. Prefer the actual decorator argument token when available.
          const arg = "decorators" in source ? source.decorators.find((d) => d.decorator === decorator)?.args[0] : undefined;
          const token = arg?.value.entityKind === "Value" && arg.value.valueKind === "NumericValue"
            ? numberToken(p, arg.value, arg.node?.kind === SyntaxKind.NumericLiteral ? arg.node : undefined) : undefined;
          const value = token === undefined ? n.asBigInt() ?? n.asNumber() : literalInteger(token);
          if (value == null) throw new Refusal(`${where}: a numeric bound cannot be represented exactly by the C# Range emitter`);
          return value;
        }
        return undefined;
      };
      return numericRange({ min: bound(getMinValueAsNumeric, $minValue), max: bound(getMaxValueAsNumeric, $maxValue), minX: bound(getMinValueExclusiveAsNumeric, $minValueExclusive), maxX: bound(getMaxValueExclusiveAsNumeric, $maxValueExclusive) }, ref, where);
    }
    return {};
  }

  /** Emit the validated limits as attributes ASP.NET Core reads for a document. */
  constraintsOf(l: Limits, ref: Ref, propertySchema = false, presence = false): string[] {
    const out: string[] = [];
    const validation = presence ? `global::${this.registryNamespace}.Utils.Optional<object>.Validation` : DA;
    if (ref.kind === "string") {
      const { minLength: min, maxLength: max, pattern } = l;
      // (StringLength with no minimum is written by ASP.NET Core as `minLength: 0`, which the contract does not say: MaxLength says the maximum only.)
      if (max !== undefined && min !== undefined) out.push(`[${validation}.StringLength(${max}, MinimumLength = ${min})]`);
      else if (max !== undefined) out.push(`[${validation}.MaxLength(${max})]`);
      else if (min !== undefined) out.push(`[${validation}.MinLength(${min})]`);
      if (pattern !== undefined) out.push(`[${validation}.RegularExpression(${q(pattern)})]`);
    } else if (ref.kind === "array") {
      const { minItems: min, maxItems: max } = l;
      if (min !== undefined) out.push(`[${validation}.MinLength(${min})]`);
      if (max !== undefined) out.push(`[${validation}.MaxLength(${max})]`);
    } else if (ref.kind === "number") {
      const { lower, upper } = l;
      if (lower || upper) {
        const domain = integerDomain(ref.code);
        const flags = (lo?: Bound, hi?: Bound) => [lo?.exclusive ? ", MinimumIsExclusive = true" : "", hi?.exclusive ? ", MaximumIsExclusive = true" : ""].join("");
        const unsafeForDouble = (b?: Bound) => b && (b.value < -SAFE_INTEGER || b.value > SAFE_INTEGER);
        if (domain && (unsafeForDouble(lower) || unsafeForDouble(upper))) {
          const onDomain = (b: Bound | undefined, lo: boolean): Bound => {
            const edge = lo ? domain[0] : domain[1];
            if (!b || (lo ? b.value < edge : b.value > edge)) return { value: edge, exclusive: false };
            return typeof b.value === "bigint" ? b : { value: integerEdge(b, lo), exclusive: false };
          };
          const lo = onDomain(lower, true);
          const hi = onDomain(upper, false);
          out.push(`[${validation}.Range(typeof(${ref.code}), ${q(String(lo.value))}, ${q(String(hi.value))}, ParseLimitsInInvariantCulture = true${flags(lo, hi)})]`);
          if (propertySchema && (lo !== lower || hi !== upper)) {
            // CLR validation clips redundant limits, but the schema still states the contract's bounds.
            const schemaBound = (b?: Bound) => b ? `${q(String(b.value))}, ${b.exclusive}` : "null, false";
            this.registryUsed = true;
            out.push(`[global::${this.registryNamespace}.ContractsOpenApi.RangeBounds(${schemaBound(lower)}, ${schemaBound(upper)})]`);
          }
        } else {
          const lit = (n: BoundValue | undefined, side: 0 | 1) => {
            if (n === undefined) return `${domain ? ref.code : "double"}.${side === 0 ? "MinValue" : "MaxValue"}`;
            const text = String(n);
            return !domain && Number.isInteger(n) && !text.includes("e") ? `${text}.0` : text;
          };
          out.push(`[${validation}.Range(${lit(lower?.value, 0)}, ${lit(upper?.value, 1)}${flags(lower, upper)})]`);
        }
      }
    }
    return out;
  }

  private property(p: ModelProperty, n: string, owner: string): string {
    if (getEncode(this.program, p)) throw new Refusal(`${owner}.${p.name}: @encode is not generated to C#: the wire type would differ from the type of the property`);
    const type = this.ref(p.type, p, `${owner}${member(p.name)}`);
    const nullable = isNullable(p.type);
    const optional = this.optional(p);
    const wire = this.wireName(p);
    const doc = this.options.docs ? xmlDoc([getDoc(this.program, p) ?? ""], "    ") : "";
    const attrs = [`[${JS}.JsonPropertyName(${q(wire)})]`];
    const limits = this.limits(p, type);
    attrs.push(...this.constraintsOf(limits, type, true, optional && nullable));
    // C# has no type for `uuid`, `uri` or `email`: the property is text, and the schema of the property states the format.
    const stated = this.schemaDefault(p);
    if (stated !== undefined) {
      this.registryUsed = true;
      attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.DefaultJson(${q(stated)})]`);
    }
    let format: string | undefined;
    if (type.kind === "string" && type.code === "string") format = limits.format ?? type.json?.format;
    else if (type.kind === "number") {
      // ASP.NET Core infers formats from CLR types. Override that inference with the TypeSpec format, or remove it with an empty string.
      const stated = type.json?.format;
      if (CLR_FORMATS[type.code] === undefined || stated !== CLR_FORMATS[type.code]) format = stated ?? "";
    }
    if (format !== undefined) {
      this.registryUsed = true;
      attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.Format(${q(format)})]`);
    }
    // The schema of a property says when it is only read or only written: `@extension("writeOnly", true)` (a credential), `@extension("readOnly", true)`, or a property visible only on read (`@visibility(Lifecycle.Read)`).
    const extensions = getExtensions(this.program, p) as ReadonlyMap<string, unknown>;
    // (Read only is decided by TypeSpec's own lifecycle of the property: a property that is also a Query, Create, Update or Delete one is sent by clients too, whatever payload it is in.)
    const lifecycle = getLifecycleVisibilityEnum(this.program);
    const modifiers = getVisibilityForClass(this.program, p, lifecycle);
    const readOnly = extensions.get("readOnly") === true || (modifiers.size === 1 && modifiers.has(lifecycle.members.get("Read")!));
    // What the contract says of the property (`@doc`) is in its schema too.
    const propertyDescription = getDoc(this.program, p);
    if (propertyDescription) attrs.push(`[global::System.ComponentModel.Description(${q(propertyDescription)})]`);
    // A list says what its items are and that they are distinct: C# has no type for either (`Uuid[]` is text items, and a set is a list).
    if (type.kind === "array" && extensions.get("uniqueItems") === true) { this.registryUsed = true; attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.UniqueItems]`); }
    const list = listModelOf(p.type);
    const itemType = list?.indexer?.key.name === "integer" ? list.indexer.value : undefined;
    const itemFormat = type.kind === "array" && type.item?.kind === "string" && itemType ? this.formatOf(itemType) ?? type.item.json?.format : undefined;
    if (itemFormat) {
      this.registryUsed = true;
      attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.ItemFormat(${q(itemFormat)})]`);
    }
    if (extensions.get("writeOnly") === true) { this.registryUsed = true; attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.WriteOnly]`); }
    else if (readOnly) { this.registryUsed = true; attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.ReadOnly]`); }
    return this.modelProperty(doc, attrs, type, n, optional, nullable);
  }

  private modelProperty(doc: string, attrs: string[], type: Ref, name: string, optional: boolean, nullable: boolean): string {
    const presence = optional && nullable;
    const valueCode = `${type.code}${optional || nullable ? "?" : ""}`;
    const code = presence ? `global::${this.registryNamespace}.Utils.Optional<${valueCode}>` : valueCode;
    if (presence) this.registryUsed = true;
    if (optional) attrs.splice(1, 0, `[${JS}.JsonIgnore(Condition = ${JS}.JsonIgnoreCondition.${presence ? "WhenWritingDefault" : "WhenWritingNull"})]`);
    else if (nullable) {
      this.registryUsed = true;
      attrs.splice(1, 0,
        `[${JS}.JsonIgnore(Condition = ${JS}.JsonIgnoreCondition.Never)]`,
        `[global::${this.registryNamespace}.ContractsOpenApi.RequiredNullable]`);
    }
    let field = "";
    let getter = "";
    let write = "";
    const literal = literalOf(type);
    if (nullable && literal === undefined && type.json?.values) {
      this.registryUsed = true;
      attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.NullableEnum(${q(JSON.stringify([...type.json.values, null]))})]`);
    }
    const items = presence ? optionalItemShape(type) : unionItems(type);
    if (items && (presence || /[AD]/.test(items))) {
      this.registryUsed = true;
      const marker = presence ? "OptionalItems" : "UnionItems";
      attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.${marker}(${q(items)})]`);
    }
    const invalid = invalidUnionItems(presence ? optionalItemShape(type, true) : items, "items!");
    if (invalid) {
      this.registryUsed = true;
      const backing = `_union${name}`;
      const check = (v: string) => `global::${this.registryNamespace}.ContractsOpenApi.CheckedCollectionItems(${v}, items => ${invalid})`;
      field = `    private ${code} ${backing}${optional || nullable ? "" : " = null!"};\n\n`;
      getter = presence ? `${backing}.Map(v => ${check("v")})` : check(backing);
      write = `${backing} = ${presence ? `value.Map(v => ${check("v")})` : check("value")}`;
    } else if (type.sum && !nullable) {
      // System.Text.Json skips reference-type converters for JSON null. This use site does not allow null,
      // even though the same type can be nullable elsewhere. Omitting an optional property never invokes init.
      const backing = `_union${name}`;
      field = `    private ${code} ${backing}${optional ? "" : " = null!"};\n\n`;
      getter = backing;
      write = `${backing} = value ?? throw new global::System.Text.Json.JsonException(${q(`${name} must not be null.`)})`;
    } else if (literal !== undefined) {
      this.registryUsed = true;
      attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.Literal(${q(JSON.stringify(literal))}${nullable && literal !== null ? ", true" : ""})]`);
      if (typeof literal === "number") attrs.push(`[global::${this.registryNamespace}.ContractsOpenApi.NumberLiteral(${q(JSON.stringify(literal))})]`);
      const backing = `_literal${name}`;
      field = `    private ${code} ${backing}${optional || nullable || type.value ? "" : " = null!"};\n\n`;
      getter = backing;
      const checked = (v: string) => `${nullable && literal !== null ? `${v} is not null && ` : ""}${literalMismatch(v, literal)} ? throw new global::System.Text.Json.JsonException(${q(`${name} must equal ${JSON.stringify(literal)}.`)}) : ${v}`;
      write = `${backing} = ${presence ? `value.Map(v => ${checked("v")})` : checked("value")}`;
    }
    const accessors = getter ? `get => ${getter}; init => ${write};` : "get; init;";
    return `${field}${doc}${attrs.map((a) => `    ${a}`).join("\n")}\n    public ${optional ? "" : "required "}${code} ${name} { ${accessors} }`;
  }
}

/** Allocates an identifier without reusing a reserved member or a previously emitted identifier. */
function uniqueName(name: string, used: Set<string>): string {
  let candidate = name;
  for (let i = 2; used.has(candidate); i++) candidate = `${name}${i}`;
  used.add(candidate);
  return candidate;
}

interface ClassMember { name: string; wire?: string; optional: boolean; nullable: boolean; text: (member: string) => string }

/** Where a JSON Schema a contract states is: the identity its types are told apart by, and the namespace its `$ref`s are looked for from. */
interface SchemaScope { id: string; ns: Namespace | undefined }

/** One variant of a sum type: its type, the name of its case, the value of the tag that picks it, and whether the variant states the tag itself. */
interface SumCase { ref: Ref; caseName: string; key: string | undefined; declaresTag: boolean; nullable?: boolean; nullOnly?: boolean; itemFormat?: string }

/** Whether a JSON Schema allows null: it says so by a `null` among its types or its alternatives. */
function schemaNullable(js: Record<string, any>, ns?: Namespace, seen = new Set<Type>()): boolean {
  if (js.const === null || js.type === "null" || (Array.isArray(js.type) && js.type.includes("null"))) return true;
  if (typeof js.$ref === "string") {
    const target = findNamed(ns, js.$ref.split("/").pop()!);
    return target !== undefined && isNullable(target, seen);
  }
  return [js.oneOf, js.anyOf].some((list) => Array.isArray(list) && list.some((a: Record<string, any>) => schemaNullable(a, ns, seen)));
}

/** The limits a schema states: those of a string, of a list or of a number. */
export interface Limits extends NumericRange {
  minLength?: number; maxLength?: number; pattern?: string; format?: string;
  minItems?: number; maxItems?: number;
}

/** The text values of variants that are all string literals or enums of text, or undefined when one is something else. */
function stringValues(leaves: Type[]): string[] | undefined {
  const out: string[] = [];
  for (const v of leaves) {
    if (v.kind === "String") out.push(v.value);
    else if (v.kind === "Enum") {
      for (const m of v.members.values()) {
        if (typeof m.value === "number") return undefined;
        out.push(typeof m.value === "string" ? m.value : m.name);
      }
    } else return undefined;
  }
  return [...new Set(out)];
}

type FlatUnion = [string | symbol, UnionVariant][];
const flatUnions = new WeakMap<Union, FlatUnion>();

/** A nested tagged union is one wire shape, not its unwrapped payload variants. */
function flattenUnion(union: Union, path = new Set<Union>()): FlatUnion {
  const known = flatUnions.get(union);
  if (known) return known;
  if (path.has(union)) throw new Refusal(`${union.name ?? "a union"} includes itself`);
  path.add(union);
  const flat: FlatUnion = [];
  const seen = new Set<Type>();
  for (const [key, variant] of union.variants) {
    const inner = variant.type;
    if (inner.kind === "Union" && !isTaggedUnion(inner)) {
      const sub = flattenUnion(inner, path);
      if (!inner.name || !onlyLiterals(sub)) {
        for (const entry of sub) {
          if (!seen.has(entry[1].type)) flat.push(entry);
          seen.add(entry[1].type);
        }
        continue;
      }
    }
    flat.push([key, variant]);
    seen.add(inner);
  }
  path.delete(union);
  flatUnions.set(union, flat);
  return flat;
}

/** The literals of a flat union, those of any untagged literal unions inside it too. */
function deep(flat: FlatUnion): Type[] {
  const out: Type[] = [];
  const seen = new Set<Type>();
  const visit = (list: ReturnType<typeof flattenUnion>) => {
    for (const [, v] of list) {
      if (v.type.kind === "Union" && !isTaggedUnion(v.type)) {
        if (seen.has(v.type)) continue;
        seen.add(v.type);
        visit(flattenUnion(v.type));
      } else out.push(v.type);
    }
  };
  visit(flat);
  return out;
}

/** Whether the whole value may be JSON null (not merely a payload in a tagged envelope). */
export function isNullable(t: Type, seen = new Set<Type>()): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (t.kind === "Intrinsic" && t.name === "null") return true;
  // A scalar of the contract that carries its own JSON Schema may say that null is one of the values.
  if (t.kind === "Scalar" && !t.baseScalar) {
    const schema = Object.fromEntries(t.decorators.filter((d) => d.definition?.name === "@extension").map((d) => [String(d.args[0].jsValue), d.args[1].jsValue]));
    if (schemaNullable(schema, t.namespace, seen)) return true;
  }
  if (t.kind === "Model" && extensionSchema(t)?.const === null) return true;
  if (t.kind !== "Union" || isTaggedUnion(t)) return false;
  return [...t.variants.values()].some((v) => isNullable(v.type, seen));
}
