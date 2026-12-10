/** Reads TypeSpec types and writes the C# type each one is: a class for a model, an enum for a union of strings. */
import {
  getDoc, getFormat, getMaxItems, getMaxLength, getMaxValue, getMaxValueExclusive, getMinItems, getMinLength, getMinValue, getMinValueExclusive,
  getNamespaceFullName, getPattern, getSummary, getEncode, type Enum, type Model, type ModelProperty, type Namespace, type Program, type Type, type Union,
} from "@typespec/compiler";
import { isVisible, Visibility } from "@typespec/http";
import { getExtensions } from "@typespec/openapi";
import { Refusal } from "../config.js";
import { elementOf, flattenUnion, isNever, isNull, onlyLiterals, ownAndInherited } from "../types/writer.js";
import { extensionSchema } from "../typescript/extension.js";
import { standardScalar } from "../typescript/zod.js";
import { generatedNotice, ident, isCSharpKeyword, member, q, xmlDoc } from "./names.js";

/** What a C# type can be refined with: its constraints are the ones of its kind. */
type Kind = "string" | "number" | "array" | "other";

/** A C# type of a TypeSpec type: its code, whether it is a value type (`T?` is then `Nullable<T>`) and what it can be refined with. */
export interface Ref {
  code: string;
  value: boolean;
  kind: Kind;
  /** The JSON Schema type and format of a value of it, when it is a primitive (a parameter is written as one). */
  json?: { type: "string" | "integer" | "number" | "boolean"; format?: string; values?: string[] };
  /** The type of an item, when it is a list. */
  item?: Ref;
}

/** The standard scalars: the C# type of each, whether it is a value type, what it can be refined with, and the JSON Schema it is. */
type Json = NonNullable<Ref["json"]>;
const STD: Record<string, [string, boolean, Kind, Json?]> = {
  string: ["string", false, "string", { type: "string" }],
  boolean: ["bool", true, "other", { type: "boolean" }],
  int8: ["sbyte", true, "number", { type: "integer" }],
  int16: ["short", true, "number", { type: "integer" }],
  int32: ["int", true, "number", { type: "integer", format: "int32" }],
  int64: ["long", true, "number", { type: "integer", format: "int64" }],
  integer: ["long", true, "number", { type: "integer", format: "int64" }],
  safeint: ["long", true, "number", { type: "integer", format: "int64" }],
  uint8: ["byte", true, "number", { type: "integer" }],
  uint16: ["ushort", true, "number", { type: "integer" }],
  uint32: ["uint", true, "number", { type: "integer", format: "uint32" }],
  uint64: ["ulong", true, "number", { type: "integer", format: "uint64" }],
  float32: ["float", true, "number", { type: "number", format: "float" }],
  float64: ["double", true, "number", { type: "number", format: "double" }],
  float: ["double", true, "number", { type: "number", format: "double" }],
  numeric: ["decimal", true, "number", { type: "number" }],
  decimal: ["decimal", true, "number", { type: "number" }],
  decimal128: ["decimal", true, "number", { type: "number" }],
  bytes: ["byte[]", false, "other"],
  url: ["string", false, "string", { type: "string" }],
  utcDateTime: ["global::System.DateTimeOffset", true, "other"],
  offsetDateTime: ["global::System.DateTimeOffset", true, "other"],
  plainDate: ["global::System.DateOnly", true, "other"],
  plainTime: ["global::System.TimeOnly", true, "other"],
};

/** The integer types with the range each holds, for a `Range` that has only one bound. */
const LIMITS: Record<string, [string, string]> = {
  sbyte: ["sbyte.MinValue", "sbyte.MaxValue"], short: ["short.MinValue", "short.MaxValue"], int: ["int.MinValue", "int.MaxValue"],
  long: ["long.MinValue", "long.MaxValue"], byte: ["byte.MinValue", "byte.MaxValue"], ushort: ["ushort.MinValue", "ushort.MaxValue"],
  uint: ["uint.MinValue", "uint.MaxValue"], ulong: ["ulong.MinValue", "ulong.MaxValue"],
};

const DA = "global::System.ComponentModel.DataAnnotations";
const JS = "global::System.Text.Json.Serialization";

export interface WriterOptions {
  generator: string;
  /** The prepended name of the C# namespace of a contract's own types. */
  namespacePrefix: string;
  /** Whether the contract's descriptions are written as documentation comments. */
  docs: boolean;
}

/** Writes the C# type of each TypeSpec type, one file for each type that has a name. */
export class CSharpWriter {
  /** The files by path (`<namespace>/<Name>.cs`). */
  readonly files = new Map<string, string>();
  private readonly byIdentity = new Map<string, string>();
  private readonly owners = new Map<string, string>();
  private readonly numbered = new Map<Type, string>();
  /** The classes written, with the properties that are optional and not nullable: C# can only say them as `T?`, which a document would write as nullable. */
  /** Whether a type refers to the schema transformer, which is then written. */
  registryUsed = false;

  constructor(readonly program: Program, private readonly options: WriterOptions, private readonly serviceRoots: Namespace[]) {}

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
    const args = (t.templateMapper?.args ?? []).map((a: any) => {
      if (a.entityKind === "Indeterminate") a = a.type;
      return a.entityKind === "Type" ? this.identity(a) : "?";
    });
    return `${t.namespace ? getNamespaceFullName(t.namespace) : ""}.${t.name || this.number(t)}${args.length ? `<${args.join(",")}>` : ""}`;
  }

  /** The name of a model, an instance of a template (`EnvelopeOfPet`) included. */
  private nameOf(t: { name?: string; templateMapper?: any }): string {
    const args = t.templateMapper?.args ?? [];
    return member(t.name || "Anon") + args.map((a: any) => "Of" + this.argName(a)).join("");
  }

  private argName(a: any): string {
    if (a.entityKind === "Indeterminate") a = a.type;
    if (a.entityKind !== "Type") return "X";
    if (a.kind === "Intrinsic") return member(a.name[0].toUpperCase() + a.name.slice(1));
    if (a.kind === "String" || a.kind === "Number" || a.kind === "Boolean") return `${a.kind === "String" ? "Str" : a.kind === "Number" ? "Num" : "Bool"}${member(String(a.value).replace(/-/g, "Minus").replace(/\./g, "Dot"))}`;
    if (a.kind === "Model" && a.name === "Array" && a.templateMapper) return `Array${this.argName(a.templateMapper.args[0])}`;
    if (a.name) return this.nameOf(a);
    return this.number(a);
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
      case "Scalar": return this.scalar(t);
      case "Intrinsic":
        if (t.name === "unknown") return { code: "global::System.Text.Json.JsonElement", value: true, kind: "other" };
        throw new Refusal(`${hint}: the type ${t.name} is not generated to C#`);
      case "String": return { code: "string", value: false, kind: "string" };
      case "Number": return { code: "double", value: true, kind: "number" };
      case "Boolean": return { code: "bool", value: true, kind: "other" };
      case "Enum": return this.enumeration(t);
      case "Union": return this.union(t, target, hint);
      case "Model": return this.model(t, hint);
      default: throw new Refusal(`${hint}: a ${t.kind} is not generated to C#`);
    }
  }

  private scalar(t: Type & { kind: "Scalar" }): Ref {
    const std = standardScalar(t);
    const known = std ? STD[std] : undefined;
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
    const flat = flattenUnion(t);
    const nonNull = flat.filter(([, v]) => !isNull(v.type));
    const nullable = nonNull.length !== flat.length;
    if (nonNull.length > 0 && onlyLiterals(flat)) {
      // (A union of literals may hold named unions of literals: their values are this one's too.)
      const all = [...new Set(deep(flat).flatMap((v) => (v.kind === "String" ? [v.value] : [])))];
      const name = t.name ? member(t.name) : member(hint);
      const identity = t.name ? this.identity(t) : `anon-enum:${hint}:${all.join("|")}`;
      return this.stringEnum(identity, t.name ? t.namespace : this.hintNamespace, name, all, t.name ? getDoc(this.program, t) : undefined);
    }
    if (nonNull.length === 1) return this.ref(nonNull[0][1].type, target, hint);
    throw new Refusal(`${hint}: a union of ${nonNull.length} types is not generated to C# yet (only a value or null, and a union of strings): see the discriminated unions of the rollout`);
  }

  /** The namespace an unnamed enum or model belongs to: that of the type being written. */
  hintNamespace: Namespace | undefined;

  private model(t: Model, hint: string): Ref {
    const stated = extensionSchema(t);
    if (stated) {
      const kind = stated.type;
      if (kind === "string") return { code: "string", value: false, kind: "string" };
      if (kind === "integer") return { code: "long", value: true, kind: "number" };
      if (kind === "number") return { code: "double", value: true, kind: "number" };
      if (kind === "boolean") return { code: "bool", value: true, kind: "other" };
      throw new Refusal(`${t.name ?? hint}: a model that states a ${String(kind)} with @extension is not generated to C# yet`);
    }
    const element = elementOf(t);
    if (t.name === "Array" && element && (!t.indexer || t.namespace?.name === "TypeSpec")) {
      const inner = this.ref(element, element, `${hint}Item`);
      return { code: `global::System.Collections.Generic.IReadOnlyList<${inner.code}${this.mark(element, inner)}>`, value: false, kind: "array", item: inner };
    }
    if (t.name === "Record" && element && t.namespace?.name === "TypeSpec") {
      const inner = this.ref(element, element, `${hint}Value`);
      return { code: `global::System.Collections.Generic.IReadOnlyDictionary<string, ${inner.code}${this.mark(element, inner)}>`, value: false, kind: "other" };
    }
    if (t.indexer && t.properties.size === 0 && !t.baseModel && !isNever(t.indexer.value)) {
      const inner = this.ref(t.indexer.value, t.indexer.value, `${hint}Item`);
      return t.indexer.key.name === "integer"
        ? { code: `global::System.Collections.Generic.IReadOnlyList<${inner.code}${this.mark(t.indexer.value, inner)}>`, value: false, kind: "array" }
        : { code: `global::System.Collections.Generic.IReadOnlyDictionary<string, ${inner.code}${this.mark(t.indexer.value, inner)}>`, value: false, kind: "other" };
    }
    if (!t.name && t.properties.size === 0 && !t.indexer) return { code: "global::System.Collections.Generic.IReadOnlyDictionary<string, global::System.Text.Json.JsonElement>", value: false, kind: "other" };
    const name = t.name ? this.nameOf(t) : member(hint);
    const identity = t.name ? this.identity(t) : `anon-model:${hint}:${this.number(t)}`;
    const fq = this.declare(identity, t.name ? t.namespace : this.hintNamespace, name, (csNs) => this.classOf(t, name, csNs));
    return { code: fq, value: false, kind: "other" };
  }

  /** The `?` of a type that is nullable as an item of a list or a map: `T | null`. */
  private mark(source: Type, inner: Ref): string {
    void inner;
    return isNullable(source) ? "?" : "";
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
    const encoded = (p as any).decorators?.find((d: any) => d.definition?.name === "@encodedName" && d.args?.[0]?.jsValue === "application/json");
    return encoded ? String(encoded.args[1].jsValue) : p.name;
  }

  private classOf(t: Model, name: string, csNs: string): string {
    if (t.indexer && !isNever(t.indexer.value)) throw new Refusal(`${t.name ?? name}: a model that types the keys it does not list (...Record<T>) is not generated to C# yet`);
    const closed = (!!t.indexer && isNever(t.indexer.value)) || this.closedByExtension(t);
    const before = this.hintNamespace;
    this.hintNamespace = t.namespace;
    try {
      const props = ownAndInherited(t);
      const used = new Map<string, string>();
      const members = props.map((p) => {
        for (const v of [Visibility.Read, Visibility.Create, Visibility.Update, Visibility.Delete, Visibility.Query]) {
          if (!isVisible(this.program, p, v)) throw new Refusal(`${t.name ?? name}.${p.name}: @visibility is not generated to C# yet (a model with one shape to read and another to write needs a class for each)`);
        }
        const n = member(p.name);
        if (n === name) throw new Refusal(`${t.name ?? name}.${p.name}: a member cannot be named as its class in C#: rename the property in the contract`);
        const other = used.get(n);
        if (other !== undefined) throw new Refusal(`${t.name ?? name}: the properties ${other} and ${p.name} are both the C# member ${n}: rename one in the contract`);
        used.set(n, p.name);
        return this.property(p, n, name);
      });
      const unnull = props.filter((p) => p.optional && !isNullable(p.type)).map((p) => this.wireName(p));
      if (unnull.length) this.registryUsed = true;
      const withoutNull = unnull.map((p) => `[global::${this.registryNamespace}.ContractsOpenApi.WithoutNull(${q(p)})]\n`).join("");
      const doc = xmlDoc(this.options.docs ? [getDoc(this.program, t) ?? getSummary(this.program, t) ?? ""] : []);
      return [
        `namespace ${csNs};`, "",
        `${doc}${withoutNull}${closed ? `[${JS}.JsonUnmappedMemberHandling(${JS}.JsonUnmappedMemberHandling.Disallow)]\n` : ""}public sealed partial class ${name}`, "{",
        members.join("\n\n"), "}", "",
      ].join("\n").replace(/\n\n\}\n$/, "\n}\n").replace(/\{\n\n\}/, "{\n}");
    } finally {
      this.hintNamespace = before;
    }
  }

  /** What a property, a parameter or a body says of its type that the schema holds: the limits of its kind. A scalar of the contract states limits for each use of it: the use's own come first. */
  limits(target: Type, ref: Ref): Limits {
    const p = this.program;
    const chain: Type[] = [target];
    if (target.kind === "ModelProperty") for (let s: any = target.type; s?.kind === "Scalar" && !(s.namespace?.name === "TypeSpec"); s = s.baseScalar) chain.push(s);
    const first = <T>(get: (program: Program, t: Type) => T | undefined): T | undefined => {
      for (const c of chain) { const v = get(p, c); if (v !== undefined) return v; }
      return undefined;
    };
    if (ref.kind === "string") return { minLength: first(getMinLength), maxLength: first(getMaxLength), pattern: first(getPattern), format: first(getFormat) };
    if (ref.kind === "array") return { minItems: first(getMinItems), maxItems: first(getMaxItems) };
    if (ref.kind === "number") return { min: first(getMinValue), max: first(getMaxValue), minX: first(getMinValueExclusive), maxX: first(getMaxValueExclusive) };
    return {};
  }

  /** The limits as the attributes ASP.NET Core reads for a document. */
  constraints(target: Type, ref: Ref): string[] {
    const out: string[] = [];
    const l = this.limits(target, ref);
    if (ref.kind === "string") {
      const { minLength: min, maxLength: max, pattern } = l;
      if (max !== undefined) out.push(`[${DA}.StringLength(${max}${min !== undefined && min > 0 ? `, MinimumLength = ${min}` : ""})]`);
      else if (min !== undefined) out.push(`[${DA}.MinLength(${min})]`);
      if (pattern !== undefined) out.push(`[${DA}.RegularExpression(${q(pattern)})]`);
    } else if (ref.kind === "array") {
      const { minItems: min, maxItems: max } = l;
      if (min !== undefined) out.push(`[${DA}.MinLength(${min})]`);
      if (max !== undefined) out.push(`[${DA}.MaxLength(${max})]`);
    } else if (ref.kind === "number") {
      const { min, max, minX, maxX } = l;
      const lo = min ?? minX;
      const hi = max ?? maxX;
      if (lo !== undefined || hi !== undefined) {
        const limits = LIMITS[ref.code];
        const floating = !limits;
        const lit = (n: number | undefined, side: 0 | 1) => (n !== undefined ? String(n) + (floating && Number.isInteger(n) ? ".0" : "") : floating ? (side === 0 ? "double.MinValue" : "double.MaxValue") : limits[side]);
        const flags = [minX !== undefined && min === undefined ? "MinimumIsExclusive = true" : "", maxX !== undefined && max === undefined ? "MaximumIsExclusive = true" : ""].filter(Boolean);
        out.push(`[${DA}.Range(${lit(lo, 0)}, ${lit(hi, 1)}${flags.length ? `, ${flags.join(", ")}` : ""})]`);
      }
    }
    return out;
  }

  private property(p: ModelProperty, n: string, owner: string): string {
    if (getEncode(this.program, p)) throw new Refusal(`${owner}.${p.name}: @encode is not generated to C#: the wire type would differ from the type of the property`);
    const type = this.ref(p.type, p, `${owner}${member(p.name)}`);
    const nullable = isNullable(p.type);
    const optional = p.optional;
    const wire = this.wireName(p);
    const doc = this.options.docs ? xmlDoc([getDoc(this.program, p) ?? ""], "    ") : "";
    const attrs = [`[${JS}.JsonPropertyName(${q(wire)})]`];
    // A property that is optional is left out of the JSON when it has no value; one that is required and may be null is written as null.
    if (optional) attrs.push(`[${JS}.JsonIgnore(Condition = ${JS}.JsonIgnoreCondition.WhenWritingNull)]`);
    else if (nullable) attrs.push(`[${JS}.JsonIgnore(Condition = ${JS}.JsonIgnoreCondition.Never)]`);
    attrs.push(...this.constraints(p, type));
    const code = `${type.code}${optional || nullable ? "?" : ""}`;
    return `${doc}${attrs.map((a) => `    ${a}`).join("\n")}\n    public ${optional ? "" : "required "}${code} ${n} { get; init; }`;
  }
}

/** The limits a schema states: those of a string, of a list or of a number. */
export interface Limits {
  minLength?: number; maxLength?: number; pattern?: string; format?: string;
  minItems?: number; maxItems?: number;
  min?: number; max?: number; minX?: number; maxX?: number;
}

/** The literals of a flat union, those of the unions inside it too. */
function deep(flat: ReturnType<typeof flattenUnion>): Type[] {
  const out: Type[] = [];
  const seen = new Set<Type>();
  const visit = (list: ReturnType<typeof flattenUnion>) => {
    for (const [, v] of list) {
      if (v.type.kind === "Union") {
        if (seen.has(v.type)) continue;
        seen.add(v.type);
        visit(flattenUnion(v.type));
      } else out.push(v.type);
    }
  };
  visit(flat);
  return out;
}

/** Whether a type is `null` among others (`T | null`). */
export function isNullable(t: Type): boolean {
  return t.kind === "Union" && flattenUnion(t).some(([, v]) => isNull(v.type));
}
