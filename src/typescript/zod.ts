/** Reads TypeSpec types and writes the zod schema each one is: the contents of `schemas.ts`. */
import {
  getDoc, getExamples, getFormat, getMaxItems, getMaxLength, getMaxValue, getMaxValueExclusive, getMinItems, getMinLength, getMinValue,
  getDiscriminatedUnion, getMinValueExclusive, getNamespaceFullName, getPattern, getSummary, isDeprecated, serializeValueAsJson, getEncode,
  type Model, type ModelProperty, type Program, type Type, type Union,
} from "@typespec/compiler";
import { getVisibilitySuffix, isVisible, Visibility } from "@typespec/http";
import { getExtensions } from "@typespec/openapi";
import { Refusal } from "../config.js";
import { deepVariants, elementOf, flattenUnion, isNever, isNull, onlyLiterals, ownAndInherited } from "../types/writer.js";
import { extensionSchema, type JsonSchema, refTarget } from "./extension.js";
import { generatedNotice, ident, isName, isReserved, jsdoc, key, q } from "./names.js";

/** What a schema can be refined with: its constraints are the ones of its kind. */
type Kind = "string" | "number" | "array" | "other";

/** A cycle through a union or a list that a model's property reached first: written from `first`, the union or the list, it works. */
class Cycle extends Refusal {
  constructor(message: string, readonly first: Type) { super(message); }
}

/** The standard scalars: the zod schema of each and what it can be refined with. */
const STD: Record<string, [string, Kind]> = {
  string: ["z.string()", "string"],
  boolean: ["z.boolean()", "other"],
  int8: ["z.int().min(-128).max(127)", "number"],
  int16: ["z.int().min(-32768).max(32767)", "number"],
  int32: ["z.int32()", "number"],
  uint8: ["z.int().min(0).max(255)", "number"],
  uint16: ["z.int().min(0).max(65535)", "number"],
  uint32: ["z.uint32()", "number"],
  // A JSON number is a double, so a whole number past 2^53 is read as the nearest one: `z.int()` would refuse it.
  int64: ["_int64", "number"],
  uint64: ["_uint64", "number"],
  integer: ["_int64", "number"],
  safeint: ["z.int()", "number"],
  float32: ["z.float32()", "number"],
  float64: ["z.float64()", "number"],
  float: ["z.number()", "number"],
  numeric: ["z.number()", "number"],
  decimal: ["z.number()", "number"],
  decimal128: ["z.number()", "number"],
  bytes: ["z.base64()", "string"],
  url: ["z.url()", "string"],
  utcDateTime: ["z.iso.datetime({ offset: true })", "string"],
  offsetDateTime: ["z.iso.datetime({ offset: true })", "string"],
  plainDate: ["z.iso.date()", "string"],
  plainTime: ["z.iso.time()", "string"],
  duration: ["z.iso.duration()", "string"],
};

/** What `@format` names, as the zod schema that checks it. */
// (`uuid` is `z.guid()`: `z.uuid()` also asks for the version and variant bits of RFC 9562, which a UUID of the Rust side or of an example need not have.)
const FORMATS: Record<string, string> = {
  uuid: "z.guid()", email: "z.email()", uri: "z.url()", url: "z.url()", "date-time": "z.iso.datetime({ offset: true })", date: "z.iso.date()",
  time: "z.iso.time()", duration: "z.iso.duration()", ipv4: "z.ipv4()", ipv6: "z.ipv6()",
};

/** The standard scalar a type is (`scalar PetId extends string` is `string`), when it is one. */
export function standardScalar(t: Type): string | undefined {
  for (let s: any = t; s; s = s.baseScalar) if (s.kind === "Scalar" && s.namespace?.name === "TypeSpec" && !s.namespace.namespace?.name) return s.name;
  return undefined;
}

/** A reference to a named schema, which `finish` turns into the name (qualified, in a file that imports `schemas.ts`). */
const MARK = "\u0001";
const ref = (name: string) => `${MARK}${name}${MARK}`;

/** Writes the zod schema of each TypeSpec type, defining (once) a `const` and a `type` for each type that has a name. */
export class SchemaWriter {
  /** The code of each named schema, in the order each was finished: one is written after the schemas it refers to. */
  readonly defs = new Map<string, string>();
  private readonly names = new Map<string, string>();
  private readonly identities = new Map<string, string>();
  private readonly numbered = new Map<Type, string>();
  /** The names being defined, innermost last, and where a property is being written, by the index of the model that has it. */
  private readonly frames: string[] = [];
  /** For each of them, whether it is read where it is written (a union, a list: not a model with properties). */
  private readonly eager: boolean[] = [];
  /** The type of each of them. */
  private readonly types: Type[] = [];
  /** The unions with no name that are being written. */
  private readonly open: Type[] = [];
  private readonly sites: number[] = [];
  /** Names of schemas that a property refers to before they are finished: it is then a getter. */
  private pending = new Set<string>();
  /** The visibility the schemas are written for: what a response holds (`Read`), or what a request of the operation sends. */
  private visibility: Visibility = Visibility.Read;
  private readonly restrictedMemo = new Map<Type, boolean>();
  private usesInt64 = false;
  private usesUint64 = false;
  private usesHttpDate = false;
  /** Whether the schema being written is of a header's value. */
  private inHeader = false;

  constructor(readonly program: Program) {}

  // -------------------------------------------------------------------------------------------------------------------
  // Names
  // -------------------------------------------------------------------------------------------------------------------

  /** The same code with each reference written as the name of its schema, behind `prefix` (`s.` where `schemas.ts` is imported as `s`). */
  finish(code: string, prefix = ""): string {
    return code.replace(/\u0001([^\u0001]*)\u0001/g, (_, name) => `${prefix}${name}`);
  }

  private identity(t: any): string {
    if (t.kind === "EnumMember") return `member:${this.identity(t.enum)}.${t.name}`;
    const args = (t.templateMapper?.args ?? []).map((a: any) => {
      if (a.entityKind === "Indeterminate") a = a.type;
      return a.entityKind === "Type" ? this.identity(a) : "?";
    });
    return `${t.namespace ? getNamespaceFullName(t.namespace) : ""}.${t.name || this.number(t)}${args.length ? `<${args.join(",")}>` : ""}`;
  }

  private number(t: Type): string {
    if (!this.numbered.has(t)) this.numbered.set(t, `Anon${this.numbered.size + 1}`);
    return this.numbered.get(t)!;
  }

  /** The name of a model, an instance of a template (`EnvelopeOfPet`) included. */
  private nameOf(t: { name?: string; templateMapper?: any }): string {
    const args = t.templateMapper?.args ?? [];
    return ident(t.name || "Anon") + args.map((a: any) => "Of" + this.argName(a)).join("");
  }

  private argName(a: any): string {
    if (a.entityKind === "Indeterminate") a = a.type;
    if (a.entityKind !== "Type") return "X";
    if (a.kind === "Intrinsic") return ident(a.name[0].toUpperCase() + a.name.slice(1));
    if (a.kind === "EnumMember") return `${ident(a.enum.name)}${ident(a.name)}`;
    if (a.kind === "String" || a.kind === "Number" || a.kind === "Boolean") {
      return `${a.kind === "String" ? "Str" : a.kind === "Number" ? "Num" : "Bool"}${ident(String(a.value).replace(/-/g, "Minus").replace(/\./g, "Dot"))}`;
    }
    if (a.kind === "Model" && a.indexer && !a.name?.length) return `Array${this.argName(a.indexer.value)}`;
    if (a.kind === "Model" && a.name === "Array" && a.templateMapper) return `Array${this.argName(a.templateMapper.args[0])}`;
    if (a.name) return this.nameOf(a);
    return this.number(a);
  }

  /**
   * Defines a named schema (once) and returns the reference to it. Two types of one name in different namespaces are two schemas, the
   * later named with its namespace in front (`B.Item` is `BItem`). `make` writes the schema as an expression, and may name the type
   * it is the schema of (a model refers to itself through a getter).
   */
  private define(name: string, identity: string, type: Type, make: () => string): string {
    // A type that has a property visible to some of reading, creating and updating but not all is a schema for each visibility it is written under: the one of a response
    // keeps the name, the one of a request is `PetCreate`, `PetUpdate`, `PetCreateOrUpdate`.
    if (this.visibility !== Visibility.Read && this.restricted(type)) {
      const suffix = getVisibilitySuffix(this.visibility, Visibility.Read);
      name += suffix;
      identity += `#${suffix}`;
    }
    const known = this.names.get(identity);
    if (known !== undefined) {
      if (this.frames.includes(known)) this.recurse(known);
      return ref(known);
    }
    if (!isName(name)) throw new Refusal(`the type ${identity} is named ${name}, which TypeScript does not take as a name: rename it in the contract`);
    if (isReserved(name)) throw new Refusal(`the type ${identity} is named ${name}, which the generated code uses: rename it in the contract`);
    let chosen = name;
    if (this.identities.has(name)) {
      const parts = (type as any).namespace ? getNamespaceFullName((type as any).namespace).split(".").filter((part) => part && part !== "TypeSpec") : [];
      const taken = (candidate: string) => this.identities.has(candidate) || isReserved(candidate);
      const candidates = [ident(parts.slice(-1).join("_")) + name, ident(parts.join("_")) + name];
      chosen = candidates.find((candidate) => candidate !== name && !taken(candidate)) ?? name;
      for (let n = 2; taken(chosen); n++) chosen = `${name}${n}`;
    }
    this.identities.set(chosen, identity);
    this.names.set(identity, chosen);
    this.frames.push(chosen);
    // Only the properties of a model say what they hold lazily: anything else is read where it is written.
    this.eager.push(!(type.kind === "Model" && ownAndInherited(type).length > 0));
    this.types.push(type);
    // A named schema is the same wherever it is used: what it is in a header is not its own.
    const inHeader = this.inHeader;
    this.inHeader = false;
    let code: string;
    try {
      code = make();
    } catch (error) {
      // A type that could not be written is not a name that is taken: the next that names it asks again, and is told why.
      this.names.delete(identity);
      this.identities.delete(chosen);
      throw error;
    } finally {
      this.inHeader = inHeader;
      this.frames.pop();
      this.eager.pop();
      this.types.pop();
    }
    this.pending.delete(chosen);
    this.defs.set(chosen, `${this.docOf(type)}export const ${chosen} = ${code};\nexport type ${chosen} = z.infer<typeof ${chosen}>;`);
    return ref(chosen);
  }

  /** The schemas written inside `fn` are the ones of `visibility`: a property that is not visible to it is left out. */
  under<T>(visibility: Visibility, fn: () => T): T {
    const before = this.visibility;
    this.visibility = visibility;
    try {
      return fn();
    } finally {
      this.visibility = before;
    }
  }

  /** Whether a property is read, created and updated alike: one that is not makes a model that holds it a schema for each visibility. */
  private differs(p: ModelProperty): boolean {
    return [Visibility.Read, Visibility.Create, Visibility.Update].some((v) => !isVisible(this.program, p, v));
  }

  /** Whether a type holds, anywhere in it, a property whose visibility differs. */
  private restricted(t: Type, seen = new Set<Type>(), root = true): boolean {
    const known = root ? this.restrictedMemo.get(t) : undefined;
    if (known !== undefined) return known;
    let found = false;
    if (!seen.has(t)) {
      seen.add(t);
      switch (t.kind) {
        case "Model":
          found = (!!t.indexer && this.restricted(t.indexer.value, seen, false)) || (!!t.baseModel && this.restricted(t.baseModel, seen, false))
            || [...t.properties.values()].some((p) => this.differs(p) || this.restricted(p.type, seen, false));
          break;
        case "Union":
          found = [...t.variants.values()].some((v) => this.restricted(v.type, seen, false));
          break;
        case "Tuple":
          found = t.values.some((v) => this.restricted(v, seen, false));
          break;
      }
    }
    if (root) this.restrictedMemo.set(t, found);
    return found;
  }

  /** A schema is referred to while it is being defined: only a property can say so, lazily, as a getter. */
  private recurse(name: string) {
    const at = this.frames.indexOf(name);
    if (!this.sites.some((site) => site >= at)) {
      throw new Refusal(`${name} holds itself with no property between (a list or a union of itself): a schema that refers to itself needs a property of a model to say it lazily`);
    }
    // What is written between (a union, a list) is read where it stands, before the model that it holds is: it would read what is not there yet.
    const between = this.frames.slice(at + 1).filter((_, i) => this.eager[at + 1 + i]);
    if (between.length) {
      throw new Cycle(`${name} holds itself through ${between.join(", ")}, a union or a list that is read when the schemas are loaded, before ${name} is: put a property of a model between them, or break the cycle`, this.types[at + 1 + this.eager.slice(at + 1).indexOf(true)]!);
    }
    this.pending.add(name);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Docs
  // -------------------------------------------------------------------------------------------------------------------

  private docLines(t: Type): string[] {
    const lines: string[] = [];
    const doc = getDoc(this.program, t) ?? getSummary(this.program, t);
    if (doc) lines.push(...doc.split(/\r\n|\r|\n/));
    const examples = getExamples(this.program, t as any);
    if (examples.length) lines.push("", `@example ${JSON.stringify(serializeValueAsJson(this.program, examples[0].value, t as any))}`);
    if (isDeprecated(this.program, t)) lines.push("", "@deprecated");
    return lines;
  }

  private docOf(t: Type, indent = ""): string {
    return jsdoc(this.docLines(t), indent);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Expressions
  // -------------------------------------------------------------------------------------------------------------------

  /** What a schema can be refined with: its constraints are the ones of its kind. */
  private kindOf(t: Type): Kind {
    if (t.kind === "Scalar") {
      for (let s: any = t; s; s = s.baseScalar) if (s.kind === "Scalar" && s.namespace?.name === "TypeSpec" && STD[s.name]) return STD[s.name][1];
      return "other";
    }
    if (t.kind === "Model") return t.indexer && t.indexer.key.name === "integer" ? "array" : "other";
    return "other";
  }

  /** The schema of a type, with the constraints `target` (the type, or the property that has it) states. */
  expr(t: Type, target: Type = t): string {
    if (this.frames.length) return this.write(t, target);
    // A cycle that a model's property reaches through a union (a tree of leaves and branches, asked for by its branch) is written from the union:
    // the union first, and the model, which says it lazily, after.
    const restore = this.snapshot();
    try {
      return this.write(t, target);
    } catch (error) {
      if (!(error instanceof Cycle) || error.first === t) throw error;
      restore();
      this.write(error.first, error.first);
      return this.write(t, target);
    }
  }

  /** What the writer holds now, which the function it returns puts back. */
  private snapshot(): () => void {
    const defs = new Map(this.defs), names = new Map(this.names), identities = new Map(this.identities);
    const { usesInt64, usesUint64, usesHttpDate } = this;
    return () => {
      for (const [map, kept] of [[this.defs, defs], [this.names, names], [this.identities, identities]] as const) {
        map.clear();
        for (const [k, v] of kept) map.set(k, v);
      }
      this.pending.clear();
      this.usesInt64 = usesInt64;
      this.usesUint64 = usesUint64;
      this.usesHttpDate = usesHttpDate;
    };
  }

  /**
   * Writes the schema of a type the contract declares that no operation was asked for, if it can be written: one that cannot is left out
   * (the client does not need it), and the reason is the diagnostic of the operation that does.
   */
  declare(t: Type): void {
    // What it defined on the way is not kept: a schema that refers to it by a getter would refer to nothing.
    const restore = this.snapshot();
    try {
      this.expr(t);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      restore();
    }
  }

  /** The schema of the value of a header, which HTTP writes a date in its own way (`Tue, 15 Nov 1994 08:12:31 GMT`, not ISO 8601). */
  headerExpr(t: Type, target: Type = t): string {
    this.inHeader = true;
    try {
      return this.expr(t, target);
    } finally {
      this.inHeader = false;
    }
  }

  private write(t: Type, target: Type): string {
    switch (t.kind) {
      case "Scalar": return this.scalar(t, target);
      case "Intrinsic":
        if (t.name === "null") return "z.null()";
        if (t.name === "never") return "z.never()";
        if (t.name === "void") return "z.void()";
        return "z.unknown()";
      case "String": return `z.literal(${q(t.value)})`;
      case "Number": return `z.literal(${String(t.value)})`;
      case "Boolean": return `z.literal(${t.value})`;
      case "Enum": return this.enumeration(t);
      case "EnumMember": return `z.literal(${typeof t.value === "number" ? t.value : q(typeof t.value === "string" ? t.value : t.name)})`;
      case "Union": return this.union(t, target);
      case "Model": return this.model(t, target);
      case "Tuple": return `z.tuple([${t.values.map((v) => this.expr(v)).join(", ")}])`;
      case "TemplateParameter": throw new Refusal(`a template parameter ${(t as any).node?.id?.sv ?? ""} is used outside the template that declares it`);
      default: return "z.unknown()";
    }
  }

  /** `code` with the constraints a target states, for the kind of schema it is. */
  private refine(code: string, kind: Kind, target: Type): string {
    const p = this.program;
    const calls: string[] = [];
    const add = (method: string, value: number | string | undefined) => value !== undefined && calls.push(`.${method}(${value})`);
    if (kind === "string") {
      add("min", getMinLength(p, target));
      add("max", getMaxLength(p, target));
      const pattern = getPattern(p, target);
      if (pattern !== undefined) {
        // (A pattern of the Rust side may be written as its regex crate reads it: `(?i)`, `\\A`. JavaScript does not read those, and the schemas would fail to load.)
        try { new RegExp(pattern); } catch { throw new Refusal(`the pattern ${q(pattern)} is not a regular expression JavaScript reads: write it so it is, or leave the TypeScript out`); }
        // The Rust regex crate reads Unicode (`\p{L}`, a character that is two code units): JavaScript does so with the `u` flag, which is used where the pattern is one it reads.
        let unicode = true;
        try { new RegExp(pattern, "u"); } catch { unicode = false; }
        calls.push(`.regex(new RegExp(${q(pattern)}${unicode ? ', "u"' : ""}))`);
      }
    } else if (kind === "number") {
      add("min", getMinValue(p, target));
      add("max", getMaxValue(p, target));
      add("gt", getMinValueExclusive(p, target));
      add("lt", getMaxValueExclusive(p, target));
    } else if (kind === "array") {
      add("min", getMinItems(p, target));
      add("max", getMaxItems(p, target));
    }
    return code + calls.join("");
  }

  private scalar(t: Type & { kind: "Scalar" }, target: Type): string {
    const std = standardScalar(t);
    if (std && t.namespace?.name === "TypeSpec") {
      const known = STD[std];
      if (!known) throw new Refusal(`the scalar ${std} is not generated`);
      if (std === "int64" || std === "integer") this.usesInt64 = true;
      if (std === "uint64") this.usesUint64 = true;
      const format = known[1] === "string" && std === "string" && target ? getFormat(this.program, target) : undefined;
      // (`_int64` is a schema of `schemas.ts`, which the client names as it names the others.)
      let base = format && FORMATS[format] ? FORMATS[format] : known[0].replace(/^_u?int64$/, (name) => ref(name));
      if (this.inHeader && (std === "utcDateTime" || std === "offsetDateTime")) {
        this.usesHttpDate = true;
        base = ref("_httpDate");
      }
      return this.refine(base, known[1], target);
    }
    // A scalar of the contract is a schema of its own, which what extends it refines further.
    const name = ident(t.name);
    const defined = this.define(name, this.identity(t), t, () => {
      if (getEncode(this.program, t)) throw new Refusal(`${name}: @encode is not generated: the wire type would differ from the type of the schema`);
      // What the scalar states refines the schema of the one it extends, once.
      return t.baseScalar ? this.expr(t.baseScalar, t) : "z.string()";
    });
    // (Only a property: a scalar that extends this one states its own, which is what `target` is while that is written.)
    if (target.kind === "ModelProperty" && getFormat(this.program, target) !== undefined) {
      throw new Refusal(`${name}: a @format on a property whose type is the scalar ${name} of the contract is not generated (the scalar has one schema, wherever it is used): put the @format on the scalar`);
    }
    const refined = target === t ? defined : this.refine(defined, this.kindOf(t), target);
    // A scalar that extends this one and states a format: what this one is is read as that format too.
    const format = target.kind === "Scalar" && target !== t ? getFormat(this.program, target) : undefined;
    // (A refinement, not a pipe: what extends this scalar again may still add a limit to it, which a pipe has no methods for.)
    return format && FORMATS[format] ? `${refined}.refine((value) => ${FORMATS[format]}.safeParse(value).success, ${q(`expected ${format}`)})` : refined;
  }

  private enumeration(t: Type & { kind: "Enum" }): string {
    return this.define(ident(t.name), this.identity(t), t, () => {
      const members = [...t.members.values()].map((m) => (typeof m.value === "number" || typeof m.value === "string" ? m.value : m.name));
      const unique = [...new Set(members)];
      if (members.some((v) => typeof v === "number") && unique.length !== members.length) throw new Refusal(`${t.name}: two members are both the same number`);
      return this.literals(unique);
    });
  }

  /** The schema of a set of values: `z.enum` for text, a union of literals otherwise. */
  private literals(values: (string | number | boolean)[]): string {
    if (values.every((v) => typeof v === "string")) return `z.enum([${values.map((v) => q(v as string)).join(", ")}])`;
    return values.length === 1 ? `z.literal(${JSON.stringify(values[0])})` : `z.union([${values.map((v) => `z.literal(${JSON.stringify(v)})`).join(", ")}])`;
  }

  private union(t: Union, target: Type): string {
    // A named union is one schema for every property that holds it: what one property states of it (a limit) is not the union's.
    const make = () => this.unionBody(t, t.name ? t : target);
    if (t.name) return this.define(this.nameOf(t), this.identity(t), t, make);
    // A union with no name is written where it stands, so one that holds itself (through the list or the map of a named union it is a variant of) would be written for ever.
    if (this.open.includes(t)) throw new Refusal(`a union holds itself with no property between (a list or a union of itself): a schema that refers to itself needs a property of a model to say it lazily`);
    this.open.push(t);
    try {
      return make();
    } finally {
      this.open.pop();
    }
  }

  /**
   * A union marked `@discriminated`: each variant is told by the value of one property, `z.discriminatedUnion`. With `envelope: "none"` the variant is the model itself (the
   * property is added to it when it does not have it); with the default envelope it is `{ <discriminator>: key, <envelope>: value }`.
   */
  private discriminated(t: Union): string {
    const [union] = getDiscriminatedUnion(this.program, t);
    if (!union) throw new Refusal(`${t.name ?? "a union"}: @discriminated is not valid here: the compiler could not read its variants`);
    if (union.defaultVariant) throw new Refusal(`${t.name ?? "a union"}: @discriminated with a default variant is not generated: a value that no variant tells is not a schema zod can write`);
    const { envelope, discriminatorPropertyName: tag, envelopePropertyName: boxed } = union.options;
    const options: string[] = [];
    for (const [name, variant] of union.variants) {
      const label = `${t.name ?? "a union"}.${name}`;
      if (envelope !== "none") {
        options.push(`z.object({ ${key(tag)}: z.literal(${q(name)}), ${key(boxed)}: ${this.expr(variant)} })`);
        continue;
      }
      if (variant.kind !== "Model" || variant.indexer || !variant.properties.size && !variant.baseModel) {
        throw new Refusal(`${label}: a @discriminated union with envelope: "none" has models for variants (the discriminator is a property of the variant itself)`);
      }
      const own = ownAndInherited(variant).find((p) => p.name === tag);
      if (!own) {
        options.push(`${this.expr(variant)}.extend({ ${key(tag)}: z.literal(${q(name)}) })`);
      } else if (own.type.kind === "String" && own.type.value === name) {
        options.push(this.expr(variant));
      } else {
        throw new Refusal(`${label}: the property ${tag} is not the literal ${q(name)}, which is how the variant is told from the others: write \`${tag}: ${q(name)}\``);
      }
    }
    return `z.discriminatedUnion(${q(tag)}, [${options.join(", ")}])`;
  }

  private unionBody(t: Union, target: Type): string {
    if ((t as any).decorators.some((d: any) => d.definition?.name === "@discriminated")) return this.discriminated(t);
    const flat = flattenUnion(t);
    const variants = onlyLiterals(flat) ? deepVariants(flat) : flat;
    const nonNull = variants.filter(([, v]) => !isNull(v.type));
    const nullable = nonNull.length < variants.length;
    if (!nonNull.length) return "z.null()";
    const literal = (v: Type) => v.kind === "String" || v.kind === "Number" || v.kind === "Boolean";
    let inner: string;
    if (nonNull.every(([, v]) => literal(v.type))) {
      inner = this.literals([...new Set(nonNull.map(([, v]) => (v.type as any).value as string | number | boolean))]);
    } else if (nonNull.length === 1) {
      // `T | null` is the schema of `T`, which the constraints of the target refine.
      inner = this.expr(nonNull[0][1].type, target);
    } else {
      // zod reads a value as the first variant that takes it, and an object schema drops the keys it does not list: `Cat { name }` before
      // `Dog { name, bark }` would read a dog as a cat and lose `bark`. So the variants with more properties go first, and an object keeps what
      // it does not list (`.loose()`), so a value that is read as a simpler variant is not cut either.
      // (The properties a value must have count first, those it may have after: a variant of optional properties takes any object.)
      // A model with no property takes any object, so it goes last of all.
      const objectSize = (v: Type) => {
        if (v.kind !== "Model" || v.name === "Array" || v.indexer?.key.name === "integer") return 0;
        const props = ownAndInherited(v);
        // A map of anything, like a model with no property, takes any object: the last.
        if (v.indexer && !props.length) return 1;
        return props.length ? props.filter((p) => !p.optional).length * 1000 + props.length + 1 : 1;
      };
      // (`{}` is a map of anything, which has no `.loose()`; a model with no property is an object, which has.)
      const isMap = (v: Type) => v.kind === "Model" && !v.name && !v.indexer && v.properties.size === 0;
      const members = nonNull.map(([, v]) => ({ size: objectSize(v.type), code: objectSize(v.type) > 0 && !isMap(v.type) && !(v.type as any).indexer && !(v.type.kind === "Model" && this.closedByExtension(v.type)) ? `${this.expr(v.type)}.loose()` : this.expr(v.type) }));
      const objects = members.filter((m) => m.size > 0).sort((a, b) => b.size - a.size);
      inner = `z.union([${[...members.filter((m) => m.size === 0), ...objects].map((m) => m.code).join(", ")}])`;
    }
    if (!nullable) return inner;
    // A schema that holds one still being written (by a getter) cannot be wrapped with `.nullable()` within a list or a map: TypeScript cannot work out
    // the type of the getter. A union says the same and it can.
    const holdsOpen = [...inner.matchAll(/\u0001([^\u0001]*)\u0001/g)].some((m) => this.frames.includes(m[1]!));
    return holdsOpen ?`z.union([${inner}, z.null()])` : `${inner}.nullable()`;
  }

  /**
   * The schema a JSON Schema states (the `@extension`s of a model with no properties): written where it stands, as the document inlines it. A `$ref` is a type of the contract.
   */
  private jsonSchema(js: JsonSchema, from: Model): string {
    if (typeof js.$ref === "string") {
      const named = refTarget(from, js.$ref);
      if (!named) throw new Refusal(`${from.name}: the $ref ${js.$ref} names no type of the contract`);
      return this.expr(named);
    }
    const text = (v: unknown) => String(v);
    if (js.const !== undefined) return `z.literal(${JSON.stringify(js.const)})`;
    if (Array.isArray(js.enum)) return this.literals(js.enum as (string | number | boolean)[]);
    let code: string;
    const calls: string[] = [];
    const add = (call: string, value: unknown) => { if (value !== undefined) calls.push(`.${call}(${text(value)})`); };
    switch (js.type) {
      case "string": {
        const format = typeof js.format === "string" ? js.format : undefined;
        code = format && FORMATS[format] ? FORMATS[format] : "z.string()";
        add("min", js.minLength);
        add("max", js.maxLength);
        if (typeof js.pattern === "string") {
          try { new RegExp(js.pattern, "u"); calls.push(`.regex(new RegExp(${q(js.pattern)}, "u"))`); } catch {
            try { new RegExp(js.pattern); } catch { throw new Refusal(`${from.name}: the pattern ${q(js.pattern)} is not a regular expression JavaScript reads`); }
            calls.push(`.regex(new RegExp(${q(js.pattern)}))`);
          }
        }
        break;
      }
      case "integer": case "number": {
        if (js.type === "integer") { this.usesInt64 = true; code = ref("_int64"); } else code = "z.number()";
        add("min", js.minimum);
        add("max", js.maximum);
        add("gt", js.exclusiveMinimum);
        add("lt", js.exclusiveMaximum);
        break;
      }
      case "boolean": code = "z.boolean()"; break;
      case "array": {
        if (typeof js.items !== "object" || js.items === null) throw new Refusal(`${from.name}: an array with no \`items\` is a list of anything: say what it holds`);
        code = `z.array(${this.jsonSchema(js.items as JsonSchema, from)})`;
        add("min", js.minItems);
        add("max", js.maxItems);
        if (js.uniqueItems === true) calls.push('.refine((items) => new Set(items.map((item) => JSON.stringify(item))).size === items.length, "expected items that differ")');
        break;
      }
      default: throw new Refusal(`${from.name}: the JSON Schema type ${JSON.stringify(js.type)} is not generated`);
    }
    return code + calls.join("");
  }

  private model(t: Model, target: Type): string {
    const stated = extensionSchema(t);
    if (stated) return this.jsonSchema(stated, t);
    const element = elementOf(t);
    if (t.name === "Array" && element && (!t.indexer || t.namespace?.name === "TypeSpec")) {
      return this.refine(`z.array(${this.expr(element)})`, "array", target);
    }
    if (t.name === "Record" && element && t.namespace?.name === "TypeSpec") return `z.record(z.string(), ${this.expr(element)})`;
    const instance = !!t.templateMapper && t.name !== "Array" && t.name !== "Record";
    if (!t.name && t.properties.size === 0 && !t.indexer) return "z.record(z.string(), z.unknown())"; // `{}`: any object
    if (!t.name) return this.object(t);
    const defined = this.define(this.nameOf(t), this.identity(t), t, () => {
      if (instance && !t.node) throw new Refusal(`${t.name}: an instance of a template with no declaration is not generated`);
      return this.object(t);
    });
    // A list of the contract's own (`model Tags is string[]`) is refined by what a property says of it, as a scalar is.
    return target !== t && t.indexer?.key.name === "integer" && t.properties.size === 0 ? this.refine(defined, "array", target) : defined;
  }

  /** Whether the model, or one it extends, says `@extension("additionalProperties", false)`: no key is left unevaluated. */
  private closedByExtension(t: Model): boolean {
    for (let m: Model | undefined = t; m; m = m.baseModel) {
      if ((getExtensions(this.program, m) as ReadonlyMap<string, unknown>).get("additionalProperties") === false) return true;
    }
    return false;
  }

  /** The schema of a model's body: an object, a list or a map. */
  private object(t: Model): string {
    // `model X is Record<T>` (or `T[]`) has no properties of its own: the map (or list) is the schema.
    if (t.indexer && t.properties.size === 0 && !t.baseModel && !isNever(t.indexer.value)) {
      return t.indexer.key.name === "integer"
        ? this.refine(`z.array(${this.expr(t.indexer.value)})`, "array", t)
        : `z.record(z.string(), ${this.expr(t.indexer.value)})`;
    }
    const at = this.frames.length - 1;
    const props = ownAndInherited(t).filter((p) => isVisible(this.program, p, this.visibility)).map((p) => this.property(p, at));
    const body = props.length ? `{\n${props.join("\n")}\n}` : "{}";
    // `...Record<never>` closes a model, and `...Record<T>` types what it does not list. So does
    // `@extension("additionalProperties", false)` on the model or on a model it extends: zod strips a key a plain object does not
    // list and succeeds, where the contract says the response is wrong.
    if ((t.indexer && isNever(t.indexer.value)) || this.closedByExtension(t)) return `z.strictObject(${body})`;
    if (t.indexer) return `z.object(${body}).catchall(${this.expr(t.indexer.value)})`;
    return `z.object(${body})`;
  }

  private property(p: ModelProperty, owner: number): string {
    if (getEncode(this.program, p)) throw new Refusal(`${p.model?.name ?? "a model"}.${p.name}: @encode is not generated: the wire type would differ from the type of the schema`);
    this.sites.push(owner);
    const before = new Set(this.pending);
    let code: string;
    try {
      code = this.expr(p.type, p);
    } finally {
      this.sites.pop();
    }
    const lazy = [...this.pending].some((name) => !before.has(name));
    if (lazy) for (const name of [...this.pending]) if (!before.has(name)) this.pending.delete(name);
    // A schema of several lines sits inside the object that holds it.
    const optional = (p.optional ? `${code}.optional()` : code).replace(/\n/g, "\n  ");
    const wire = this.wireName(p);
    const doc = this.docOf(p, "  ");
    return lazy
      ? `${doc}  get ${key(wire)}() {\n    return ${optional};\n  },`
      : `${doc}  ${key(wire)}: ${optional},`;
  }

  /** The name a property has in JSON: `@encodedName("application/json", ...)` says it, or else its own. */
  private wireName(p: ModelProperty): string {
    const encoded = (p as any).decorators?.find((d: any) => d.definition?.name === "@encodedName" && d.args?.[0]?.jsValue === "application/json");
    return encoded ? String(encoded.args[1].jsValue) : p.name;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // What a response may not hold
  // -------------------------------------------------------------------------------------------------------------------

  /** Where a type holds a value the contract leaves untyped (`unknown`, `{}`), or undefined when it holds none. */
  untyped(t: Type, seen = new Set<Type>()): string | undefined {
    if (seen.has(t)) return undefined;
    seen.add(t);
    switch (t.kind) {
      case "Intrinsic": return t.name === "unknown" ? "unknown" : undefined;
      case "Union": return [...t.variants.values()].map((v) => this.untyped(v.type, seen)).find(Boolean);
      case "Tuple": return t.values.map((v) => this.untyped(v, seen)).find(Boolean);
      case "Model": {
        if (!t.name && t.properties.size === 0 && !t.indexer) return "{}";
        const inner = [...(t.indexer ? [t.indexer.value] : []), ...(t.baseModel ? [t.baseModel] : []), ...[...t.properties.values()].map((p) => p.type)];
        if (t.name === "Array" || t.name === "Record") {
          const element = elementOf(t);
          if (element) inner.push(element);
        }
        return inner.map((x) => this.untyped(x, seen)).find(Boolean);
      }
      default: return undefined;
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The file
  // -------------------------------------------------------------------------------------------------------------------

  /** `schemas.ts`: every schema defined so far. */
  file(generator: string): string {
    const helpers = this.usesInt64 ? `\n/** A whole number: a JSON number is a double, so one past 2^53 is the nearest double and \`z.int()\` would refuse it. */\nexport const _int64 = z.number().refine(Number.isInteger, "expected a whole number").min(-9223372036854775808).max(9223372036854775808);\nexport type _int64 = z.infer<typeof _int64>;\n` : "";
    const unsigned = this.usesUint64 ? `\n/** A whole number of 64 bits without a sign: it goes to 2^64, past what \`_int64\` takes. */\nexport const _uint64 = z.number().refine(Number.isInteger, "expected a whole number").min(0).max(18446744073709551616);\nexport type _uint64 = z.infer<typeof _uint64>;\n` : "";
    const httpDate = this.usesHttpDate ? `\n/** A date as HTTP writes it in a header (RFC 9110): \`Tue, 15 Nov 1994 08:12:31 GMT\`. */\nexport const _httpDate = z.string().refine((value) => /^[A-Z][a-z]{2}, \\d{2} [A-Z][a-z]{2} \\d{4} \\d{2}:\\d{2}:\\d{2} GMT$/.test(value) && !Number.isNaN(Date.parse(value)), "expected an HTTP date");\nexport type _httpDate = z.infer<typeof _httpDate>;\n` : "";
    if (!this.defs.size && !this.usesInt64 && !this.usesUint64 && !this.usesHttpDate) return `${generatedNotice(generator)}\nexport {};\n`;
    return `${generatedNotice(generator)}\nimport { z } from "zod";\n${helpers}${unsigned}${httpDate}\n${this.finish([...this.defs.values()].join("\n\n"))}\n`;
  }
}
