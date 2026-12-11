import {
  formatIdentifier, getEncode, isSecret, serializeValueAsJson,
  type Expression, type ModelProperty, type NumericValue, type Program, type Statement, type Type, type Union, type Value,
} from "@typespec/compiler";
import { SyntaxKind, type CallExpressionNode, type NumericLiteralNode } from "@typespec/compiler/ast";
import { $ } from "@typespec/compiler/typekit";
import { Visibility } from "@typespec/http";
import { getExtensions } from "@typespec/openapi";
import { isNever, isNull, ownAndInherited } from "../types/writer.js";
import { extensionSchema } from "../typescript/extension.js";
import { standardScalar } from "../typescript/zod.js";
import { isTaggedUnion, readTaggedUnion } from "./discriminator.js";

interface Projection {
  includes(property: ModelProperty, visibility: Visibility): boolean;
  optional(property: ModelProperty, visibility: Visibility): boolean;
  wireName(property: ModelProperty): string;
  declaresTag(type: Type, property: string, visibility: Visibility): boolean;
}

// Leaves are already JSON tokens, so combining a tagged envelope or projecting a model never rounds a number.
type WireValue = string | WireValue[] | Map<string, WireValue>;

function render(value: WireValue): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return `[${value.map(render).join(",")}]`;
  return `{${[...value].map(([key, item]) => `${JSON.stringify(key)}:${render(item)}`).join(",")}}`;
}

/** A schema default as exact JSON text under the same payload projection as the generated DTO. */
export function defaultOf(program: Program, target: Type, visibility: Visibility, projection: Projection): string | undefined {
  if (target.kind !== "ModelProperty" || !target.defaultValue) return undefined;
  const syntax = target.node && "default" in target.node ? target.node.default : undefined;
  const wire = wireValue(program, target.defaultValue, target, syntax, visibility, projection);
  return wire === undefined ? undefined : render(wire);
}

// TypeSpec copies constants and defaults while retaining object-backed payloads. A copied string
// or boolean, unlike a numeric value, has no stable identity we can use to prove its provenance.
function payloadIdentity(value: Value): object | undefined {
  switch (value.valueKind) {
    case "ArrayValue": return value.values;
    case "ObjectValue": return value.properties;
    case "ScalarValue": case "NumericValue": case "EnumValue": return value.value;
    default: return undefined;
  }
}

interface Constants {
  complete: boolean;
  literalPayloads: WeakSet<object>;
  tainted: WeakSet<object>;
  secretValues: WeakSet<Value>;
  members: WeakSet<Value>;
  numbers: WeakMap<NumericValue["value"], NumericLiteralNode>;
  constructors: WeakMap<object, CallExpressionNode>;
}
const constantFacts = new WeakMap<Program, Constants>();

function constants(program: Program): Constants {
  let facts = constantFacts.get(program);
  if (facts) return facts;
  facts = { complete: true, literalPayloads: new WeakSet(), tainted: new WeakSet(), secretValues: new WeakSet(), members: new WeakSet(), numbers: new WeakMap(), constructors: new WeakMap() };
  const found = facts;
  const tk = $(program);
  const visit = (statements: readonly Statement[], scope: string[]): void => {
    for (const node of statements) {
      if (node.kind === SyntaxKind.ConstStatement) {
        const path = [...scope, node.id.sv].map((part) => formatIdentifier(part)).join(".");
        const value = tk.value.resolve(path);
        if (!value) found.complete = false;
        else {
          markConstant(program, found, value, value.type);
          recordLiteral(found, value, node.value);
        }
      } else if (node.kind === SyntaxKind.NamespaceStatement) {
        const parts = [...scope, node.id.sv];
        let contents = node.statements;
        while (contents && "kind" in contents) {
          parts.push(contents.id.sv);
          contents = contents.statements;
        }
        if (contents) visit(contents, parts);
        else scope = parts; // File-scoped namespace, including dotted names.
      }
    }
  };
  for (const script of program.sourceFiles.values()) visit(script.statements, []);
  constantFacts.set(program, facts);
  return facts;
}

/** Positive provenance comes from literal initializers, not from arbitrary computed constants. */
function recordLiteral(facts: Constants, value: Value, syntax: Expression): void {
  switch (syntax.kind) {
    case SyntaxKind.NumericLiteral:
      if (value.valueKind === "NumericValue") facts.numbers.set(value.value, syntax);
      break;
    case SyntaxKind.StringLiteral: case SyntaxKind.BooleanLiteral: break;
    case SyntaxKind.ObjectLiteral:
      if (value.valueKind !== "ObjectValue" || value.node !== syntax) return;
      for (const { value: child, node } of value.properties.values()) {
        if (node?.parent === syntax) recordLiteral(facts, child, node.value);
      }
      break;
    case SyntaxKind.ArrayLiteral:
      if (value.valueKind !== "ArrayValue" || value.node !== syntax) return;
      for (const [i, child] of value.values.entries()) recordLiteral(facts, child, syntax.values[i]);
      break;
    case SyntaxKind.CallExpression:
      if (value.valueKind !== "ScalarValue") return;
      facts.constructors.set(value.value, syntax);
      break;
    default: return;
  }
  facts.members.add(value);
  const identity = payloadIdentity(value);
  if (identity) facts.literalPayloads.add(identity);
}

/** Read the declared source type, before TypeSpec overwrites it with a structurally compatible destination. */
function markConstant(program: Program, facts: Constants, value: Value, source: Type | undefined, inherited = false, unionPath = new Set<Type>()): boolean {
  const blocked = inherited || (source !== undefined && secret(program, source)) || secretValue(program, value);
  const type = source?.kind === "ModelProperty" ? source.type : source;
  const actual = blocked || (type !== undefined && secret(program, type));
  let found = actual;
  if (type?.kind === "Union" && !actual) {
    // Do not assume a public arm won structural assignment when a source arm marks this value secret.
    if (unionPath.has(type)) return false;
    unionPath.add(type);
    for (const arm of type.variants.values()) if (markConstant(program, facts, value, arm.type, false, unionPath)) found = true;
    unionPath.delete(type);
  } else if (value.valueKind === "ObjectValue") {
    const members = type?.kind === "Model" ? new Map(ownAndInherited(type).map((p) => [p.name, p])) : undefined;
    for (const [name, child] of value.properties) {
      if (markConstant(program, facts, child.value, members?.get(name) ?? (type?.kind === "Model" ? type.indexer?.value : undefined), actual)) found = true;
    }
  } else if (value.valueKind === "ArrayValue") {
    for (const [i, child] of value.values.entries()) {
      const item = type?.kind === "Model" ? type.indexer?.value : type?.kind === "Tuple" ? type.values[i] : undefined;
      if (markConstant(program, facts, child, item, actual)) found = true;
    }
  } else if (value.valueKind === "ScalarValue") {
    for (const child of value.value.args) if (markConstant(program, facts, child, child.type, actual)) found = true;
  }
  if (found) {
    facts.secretValues.add(value);
    const identity = payloadIdentity(value);
    if (identity) facts.tainted.add(identity);
  }
  return found;
}

function numberLiteral(program: Program, value: NumericValue, syntax: Expression | undefined): NumericLiteralNode | undefined {
  return syntax?.kind === SyntaxKind.NumericLiteral ? syntax : constants(program).numbers.get(value.value);
}

/** Normalize TypeSpec's signed, zero-padded and radix spellings without a numeric conversion to double. */
export function numberToken(program: Program, value: NumericValue, syntax: Expression | undefined): string | undefined {
  const source = numberLiteral(program, value, syntax)?.valueAsString;
  // Without a token there is no way to detect erroneous normalization (e.g. const 1.250e-8 in the compiler's Numeric.toString()).
  if (!source) return undefined;
  const radix = /^([+-]?)(0(?:x[0-9a-f]+|b[01]+|o[0-7]+))$/i.exec(source);
  if (radix) return `${radix[1] === "-" ? "-" : ""}${BigInt(radix[2])}`;
  const decimal = /^([+-]?)(\d+)(\.\d+)?([eE][+-]?\d+)?$/.exec(source);
  if (!decimal) return undefined;
  return (decimal[1] === "-" ? "-" : "") + decimal[2].replace(/^0+(?=\d)/, "") + (decimal[3] ?? "") + (decimal[4] ?? "");
}

/** Recover the literal's source type when the default is stored under its declared union. */
function exactType(program: Program, value: Value, syntax: Expression | undefined): Type | undefined {
  const checker = program.checker;
  const tk = $(program);
  switch (value.valueKind) {
    case "NumericValue": {
      const node = numberLiteral(program, value, syntax);
      return node && checker.getTypeForNode(node);
    }
    case "StringValue": case "BooleanValue": return checker.createLiteralType(value.value);
    case "EnumValue": return value.value;
    case "NullValue": return tk.intrinsic.null;
    case "ScalarValue": return value.scalar;
    case "ArrayValue": return checker.getValueExactType(value) ?? tk.tuple.create(value.values.map((v) => v.type));
    case "ObjectValue": return checker.getValueExactType(value) ?? tk.model.create({ properties: Object.fromEntries([...value.properties.values()].map(({ name, value: v }) => [name, tk.modelProperty.create({ name, type: v.type })])) });
    default: return undefined;
  }
}

function unionValue(program: Program, value: Value, type: Union, syntax: Expression | undefined, visibility: Visibility, projection: Projection): WireValue | undefined {
  const tagged = isTaggedUnion(type);
  const union = tagged ? readTaggedUnion(program, type) : undefined;
  if (tagged && (!union || union.defaultVariant)) return undefined;
  const variants = union
    ? [...union.variants.entries()]
    : [...type.variants.values()].map((v) => [v.name, v.type] as const);
  if (!union && value.valueKind === "NullValue" && variants.some(([, arm]) => isNull(arm))) return "null";
  const exact = exactType(program, value, syntax);
  if (!exact) return undefined;
  const matches = variants.filter(([, arm]) => $(program).type.isAssignableTo(exact, arm, value));
  // Choosing one of several arms is not a faithful default. For closed untagged cases a visibility
  // projection can also erase the difference between objects, so do not document such a projection.
  if (matches.length !== 1) return undefined;
  if (!union && (value.valueKind === "ObjectValue" || value.valueKind === "ArrayValue") && variants.filter(([, arm]) => !isNull(arm)).length > 1) return undefined;
  const [key, arm] = matches[0];
  const payload = wireValue(program, value, arm, syntax, visibility, projection);
  if (!union || payload === undefined) return payload;
  const { tag } = union;
  const tagValue = JSON.stringify(key);
  if (tag.envelope === "object") return tag.property === tag.boxed ? undefined : new Map([[tag.property, tagValue], [tag.boxed, payload]]);
  if (!(payload instanceof Map)) return undefined;
  if (projection.declaresTag(arm, tag.property, visibility)) {
    // The converter serializes the payload unchanged if it declares the tag itself.
    if (payload.get(tag.property) !== tagValue) return undefined;
  } else {
    payload.set(tag.property, tagValue);
  }
  return payload;
}

function secret(program: Program, type: Type): boolean {
  // Follow provenance, not containment through child values. A composed model may not copy a
  // source model's marker, and the same source can be reached through several edges.
  const pending: (Type | undefined)[] = [type];
  const seen = new Set<Type>();
  while (pending.length) {
    const t = pending.pop();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    if (isSecret(program, t)) return true;
    switch (t.kind) {
      case "Model": pending.push(t.baseModel, t.sourceModel, ...t.sourceModels.map((source) => source.model)); break;
      case "ModelProperty": pending.push(t.sourceProperty, t.model); break;
      case "Scalar": pending.push(t.baseScalar); break;
      case "EnumMember": pending.push(t.sourceMember, t.enum); break;
    }
  }
  return false;
}

function secretValue(program: Program, value: Value): boolean {
  return secret(program, value.type) || ("scalar" in value && value.scalar !== undefined && secret(program, value.scalar));
}

function safeSource(program: Program, value: Value, syntax: Expression | undefined): boolean {
  const facts = constants(program);
  const identity = payloadIdentity(value);
  if (facts.secretValues.has(value) || (identity !== undefined && facts.tainted.has(identity))) return false;
  if (value.valueKind === "EnumValue") return !secret(program, value.value.enum);
  if (syntax?.kind === SyntaxKind.TypeReference) {
    if (value.valueKind === "NullValue" && syntax.target.kind === SyntaxKind.Identifier && syntax.target.sv === "null") return true;
    return facts.complete && (identity !== undefined ? facts.literalPayloads.has(identity) : facts.members.has(value));
  }
  switch (syntax?.kind) {
    case SyntaxKind.StringLiteral: return value.valueKind === "StringValue" && syntax.value === value.value;
    case SyntaxKind.NumericLiteral: case SyntaxKind.BooleanLiteral:
    case SyntaxKind.ObjectLiteral: case SyntaxKind.ArrayLiteral: return true;
    case SyntaxKind.CallExpression: return value.valueKind === "ScalarValue";
    default: return false;
  }
}

const ISO_SCALARS = new Set(["utcDateTime", "offsetDateTime", "plainDate", "plainTime"]);

function scalarConstructor(program: Program, value: Extract<Value, { valueKind: "ScalarValue" }>, target: Type, syntax: Expression | undefined): string | undefined {
  // `now()` and custom constructors do not describe a fixed wire value. The compiler serializer
  // also consults the *source* scalar's encoding, which may not match the emitted CLR type.
  const std = standardScalar(target);
  if (value.value.name !== "fromISO" || !std || !ISO_SCALARS.has(std) || standardScalar(value.scalar) !== std) return undefined;
  const [arg] = value.value.args;
  const call = syntax?.kind === SyntaxKind.CallExpression ? syntax : constants(program).constructors.get(value.value);
  if (value.value.args.length !== 1 || arg?.valueKind !== "StringValue" || secretValue(program, arg) || !safeSource(program, arg, call?.arguments[0])) return undefined;
  for (let source: typeof value.scalar | undefined = value.scalar; source; source = source.baseScalar) {
    if (getEncode(program, source)) return undefined;
  }
  // For these unencoded TypeSpec constructors the compiler serializer returns their ISO argument.
  const json = serializeValueAsJson(program, value, target);
  if (typeof json !== "string") return undefined;
  if (std === "plainTime") {
    // TimeOnly requires seconds and cannot represent a zone or more than seven fractional digits.
    const time = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d{1,7})?)?$/.exec(json);
    if (!time) return undefined;
    return JSON.stringify(`${time[1]}:${time[2]}:${time[3] ?? "00"}${time[4] ?? ""}`);
  }
  return JSON.stringify(json);
}

function wireValue(program: Program, value: Value, target: Type, syntax: Expression | undefined, visibility: Visibility, projection: Projection): WireValue | undefined {
  const type = target.kind === "ModelProperty" ? target.type : target;
  // Propagate suppression out of the entire default, not just the secret member. This runs only
  // for projected entries; an excluded member need not suppress the other values.
  if (secret(program, target) || secret(program, type) || secretValue(program, value) || !safeSource(program, value, syntax)) return undefined;
  if (type.kind === "Union") return unionValue(program, value, type, syntax, visibility, projection);
  // Extension converters can impose a different shape than the compiler's value type describes.
  if (extensionSchema(type) || (type.kind === "Scalar" && !type.baseScalar && [...getExtensions(program, type).keys()].some((key) => !key.startsWith("x-")))) return undefined;
  switch (value.valueKind) {
    case "NumericValue": return numberToken(program, value, syntax);
    case "ArrayValue": {
      if (type.kind !== "Model" || type.indexer?.key.name !== "integer" || type.properties.size || type.baseModel) return undefined;
      const items: WireValue[] = [];
      for (const [i, child] of value.values.entries()) {
        const item = wireValue(program, child, type.indexer.value, value.node?.values[i], visibility | Visibility.Item, projection);
        if (item === undefined) return undefined;
        items.push(item);
      }
      return items;
    }
    case "ObjectValue": {
      if (type.kind !== "Model") return undefined;
      const members = ownAndInherited(type);
      const indexer = type.indexer;
      const record = indexer?.key.name === "string" && !isNever(indexer.value) && !members.length && !type.baseModel ? indexer.value : undefined;
      const visible = new Map(members.filter((p) => projection.includes(p, visibility)).map((p) => [p.name, p]));
      if ([...visible.values()].some((p) => !value.properties.has(p.name) && !projection.optional(p, visibility))) return undefined;
      const props = new Map<string, WireValue>();
      for (const { name, value: child, node } of value.properties.values()) {
        const property = visible.get(name);
        if (!property && !record) {
          if (members.some((p) => p.name === name)) continue; // Excluded from this DTO, even when it is present in the TypeSpec default.
          return undefined;
        }
        if (node?.parent !== value.node) {
          // Spread members retain their source value, but not the source model. Require a resolved
          // constant origin so a missing source type cannot silently turn a secret into a public field.
          const facts = constants(program);
          const identity = payloadIdentity(child);
          if (!facts.complete || !(facts.members.has(child) || (identity !== undefined && facts.literalPayloads.has(identity)))) return undefined;
        }
        const item = wireValue(program, child, property ?? record!, node?.value, property ? visibility : visibility | Visibility.Item, projection);
        if (item === undefined) return undefined;
        const wire = property ? projection.wireName(property) : name;
        if (props.has(wire)) return undefined;
        props.set(wire, item);
      }
      return props;
    }
    case "ScalarValue": return scalarConstructor(program, value, type, syntax);
    case "Function": return undefined;
    default: return JSON.stringify(serializeValueAsJson(program, value, target));
  }
}
