/** The contract as the TypeScript client sees it: an operation, what it takes and what it answers, as TypeSpec types. */
import { getDoc, getEncode, getFormat, getSummary, isDeprecated, type ModelProperty, type Namespace, type Program, type Type, type Union } from "@typespec/compiler";
import { type HttpOperation, resolveRequestVisibility, type Visibility } from "@typespec/http";
import { getOperationId } from "@typespec/openapi";
import { getStreamOf } from "@typespec/streams";
import { getContentType } from "@typespec/events";
import { Refusal } from "../config.js";
import { flattenUnion, isNull } from "../types/writer.js";
import { camel, isName, isReserved, pascal } from "./names.js";
import { extensionItems, extensionSchema } from "./extension.js";
import { standardScalar } from "./zod.js";

export interface Param {
  /** The name on the wire. */
  name: string;
  /** The property of the request. */
  field: string;
  kind: "path" | "query" | "header" | "cookie";
  type: Type;
  /** The property that states the parameter: what it says of the type (its limits) is for this parameter only. */
  target: Type;
  optional: boolean;
  repeated: boolean;
  /** Whether a repeated query parameter is one pair per value (`a=1&a=2`); otherwise one pair holds them comma-separated. */
  explode: boolean;
  description?: string;
}

export interface Header {
  name: string;
  field: string;
  optional: boolean;
  repeated: boolean;
  /** The type of one value of the header (a list's element), and the property that states it. */
  type: Type;
  target: Type;
}

export interface Answer {
  /** The status, or the first of a range (`end` is its last): a range is a status the contract says by its bounds (`@minValue(400) @maxValue(499)`). */
  status: number;
  end?: number;
  /** The type of the body, when there is one, and the property that states it (its limits are for this body only). */
  type?: Type;
  target?: Type;
  media: string;
  headers: Header[];
  /** The body is bytes (a file, an image, a PDF): the client gives it as a `Blob`, with no schema. `media` lists the types it may have. */
  blob?: true;
}

export interface EventVariant { name: string; type: Type; plain: boolean }
export interface Events {
  name: string;
  doc?: string;
  variants: EventVariant[];
  /** The union itself: two of one name are two unions, one used by two services is one. */
  union: Type;
}

export interface FormPart {
  name: string;
  field: string;
  /** `text` is a string, `scalar` text of a number or a boolean, `json` a JSON part of any type, `file` a file. */
  kind: "text" | "scalar" | "json" | "file";
  type?: Type;
  optional: boolean;
  multi: boolean;
  /** The media types the contract lists for a file part (`*` `/` `*` is any). */
  media: string[];
}

export type Body =
  | { kind: "json"; type: Type; target: Type; optional: boolean }
  | { kind: "bytes"; optional: boolean; /** The media types the contract lists for the bytes. */ media: string[] }
  | { kind: "form"; parts: FormPart[] };

export interface Op {
  /** The method of the client. */
  method: string;
  /** The words the types of the operation start with (`ListPets` for `ListPetsRequest`). */
  type: string;
  operationId: string;
  verb: string;
  path: string;
  summary?: string;
  description?: string;
  deprecated: boolean;
  params: Param[];
  /** The headers the contract fixes (a literal text), which the client sends and the caller does not give. */
  fixed: { name: string; value: string; description?: string }[];
  body?: Body;
  /** The media type the contract states for the body, when it states one. */
  bodyMedia?: string;
  /** What a request of the operation sends: a property that is not visible to it is not in the request's schemas. */
  visibility: Visibility;
  answers: Answer[];
  /** Each status the contract lists as a refusal (400 and up), with its body. */
  /** `more` holds the other types of the JSON bodies a status is listed with (`application/problem+json` and `application/json`): the body is read as any of them. */
  refusals: { status: number; end?: number; type?: Type; target?: Type; media: string; more?: { type: Type; target: Type }[] }[];
  events?: Events;
}

/** Whether two bodies are of one type: the same type, or a model of one name in one namespace (a template is written out each time it is used). */
const sameType = (a?: Type, b?: Type) =>
  a === b || (!!a && !!b && a.kind === b.kind && "name" in a && "name" in b && !!a.name && a.name === b.name && (a as any).namespace === (b as any).namespace && !(a as any).templateMapper);

/** Whether a response body is bytes: `bytes`, a file, or a string the contract says is `binary`. */
export function binaryBody(program: Program, body: any): boolean {
  if (body.bodyKind === "file") return !body.isText;
  if (body.bodyKind !== "single") return false;
  if (standardScalar(body.type) === "bytes") return true;
  for (let s: any = body.type; s?.kind === "Scalar"; s = s.baseScalar) if (getFormat(program, s) === "binary") return true;
  return false;
}

/** The scalars that are dates. */
const DATES = ["utcDateTime", "offsetDateTime"];

/** Refuses what a header cannot hold: a date of a scalar of the contract (its schema is shared, and is ISO), and a list of dates (each has a comma in it). */
function checkHeaderDates(where: string, type: Type, repeated: boolean) {
  const std = standardScalar(type);
  if (!std || !DATES.includes(std)) return;
  if (type.kind === "Scalar" && type.namespace?.name !== "TypeSpec") throw new Refusal(`${where}: the type ${type.name} extends ${std}, which a header holds as an HTTP date and a body as ISO 8601: use ${std} itself`);
  if (repeated) throw new Refusal(`${where}: a list of dates is not generated as a header: a date has a comma in it, which is also what cuts a list`);
}

/**
 * Whether a property that states a parameter or a header says nothing of its encoding that is not already so. A date in a header is an
 * HTTP date (RFC 9110) by default, which is what `@encode("rfc7231")` says; any other encoding would make the wire type differ from the schema.
 */
export function encodeIsTheHeaders(program: Program, property: ModelProperty, header: boolean): boolean {
  const encode = getEncode(program, property);
  return !encode || (header && encode.encoding === "rfc7231" && DATES.includes(standardScalar(property.type) ?? ""));
}

/** A media type without its parameters (`application/json; charset=utf-8` is `application/json`). */
const mediaOf = (type: string) => type.split(";")[0].trim().toLowerCase();
const isJson = (media: string) => media === "application/json" || media.endsWith("+json");
/** The media types a body is listed with: a tagged union (`@discriminated`) is a JSON object whatever its variants are (a variant that is a string would list text/plain). */
const mediaTypes = (body: any): string[] => {
  const t = body?.type;
  if (t?.kind === "Union" && t.decorators.some((d: any) => d.definition?.name === "@discriminated")) return ["application/json"];
  return ((body?.contentTypes ?? []) as string[]).map(mediaOf);
};

/** Whether a media type is text the client reads as a string: `text/plain`, `text/csv`, any `text/*` but a stream of events. */
export const isText = (media: string) => /^text\//.test(media) && media !== "text/event-stream";

/** Whether a type is an array. */
export const isArray = (t: Type): boolean => {
  if (t.kind === "Union") {
    const rest = [...t.variants.values()].map((v) => v.type).filter((v) => !isNull(v));
    return rest.length === 1 && isArray(rest[0]);
  }
  return t.kind === "Model" && (t.name === "Array" || (!!t.indexer && t.indexer.key.name === "integer" && t.properties.size === 0) || (extensionSchema(t)?.type === "array" && !!extensionItems(t)));
};

/** The element of a list, or the type itself. */
export function elementType(t: Type): Type {
  if (t.kind === "Union") {
    const rest = [...t.variants.values()].map((v) => v.type).filter((v) => !isNull(v));
    return rest.length === 1 ? elementType(rest[0]) : t;
  }
  if (t.kind === "Model" && extensionSchema(t)?.type === "array") return extensionItems(t) ?? t;
  return t.kind === "Model" && t.indexer && t.indexer.key.name === "integer" ? t.indexer.value : t;
}

/** Whether a value of this type is written as text: a string, a number, a boolean, an enum or a literal, or a union of them. */
export function textual(t: Type, seen = new Set<Type>()): boolean {
  if (seen.has(t)) return false;
  // (`seen` is the path to here, to stop a union that holds itself: a type that two variants name is not a cycle.)
  seen.add(t);
  try {
    switch (t.kind) {
      case "Scalar": {
        const std = standardScalar(t);
        return std !== undefined && std !== "bytes";
      }
      case "String": case "Number": case "Boolean": case "Enum": case "EnumMember": return true;
      // (A model that states a string, a number or a boolean with `@extension`s is that.)
      case "Model": { const stated = extensionSchema(t); return !!stated && ["string", "integer", "number", "boolean"].includes(stated.type as string); }
      case "Union": return flattenUnion(t).every(([, v]) => isNull(v.type) || textual(v.type, seen));
      default: return false;
    }
  } finally {
    seen.delete(t);
  }
}

/** Whether a text value of this type is a string as it is written (no number or boolean to read from it). */
export function textIsString(t: Type): boolean {
  if (t.kind === "Scalar") return !["boolean", "int8", "int16", "int32", "int64", "uint8", "uint16", "uint32", "uint64", "integer", "safeint", "float", "float32", "float64", "numeric", "decimal", "decimal128"].includes(standardScalar(t) ?? "");
  if (t.kind === "Number" || t.kind === "Boolean") return false;
  // An enum is text unless a member has a number for its value (`low: 1`), which is then what is sent.
  if (t.kind === "Enum") return [...t.members.values()].every((m) => typeof m.value !== "number");
  if (t.kind === "EnumMember") return typeof t.value !== "number";
  if (t.kind === "Union") return flattenUnion(t).every(([, v]) => isNull(v.type) || textIsString(v.type));
  if (t.kind === "Model") { const stated = extensionSchema(t); if (stated) return stated.type === "string"; }
  return true;
}

/** The name of an operation: its id, or `Container_operation` as `@typespec/openapi3` names it. */
export function operationIdOf(program: Program, service: Namespace, op: HttpOperation): string {
  const container = op.operation.interface ?? op.operation.namespace;
  const plain = !container || container === service || !container.name;
  return getOperationId(program, op.operation) ?? (plain ? op.operation.name : `${container.name}_${op.operation.name}`);
}

export function readParameters(program: Program, op: HttpOperation, client = true): Pick<Op, "params" | "fixed"> {
  const route = `${op.verb.toUpperCase()} ${op.path}`;
  const segments = op.path.split("/");
  for (const s of segments) {
    if (s.includes("{") && !/^\{[^{}]+\}$/.test(s)) throw new Refusal(`${route}: only whole-segment path parameters are generated, not ${s}`);
  }
  const fields = new Set<string>();
  // A header that can only be one text (`content-type: "multipart/form-data"`) is the contract's to send, not the caller's to give.
  const fixed: { name: string; value: string; description?: string }[] = [];
  const params: Param[] = op.parameters.parameters.flatMap((p): Param[] => {
    if (p.type === "header" && !p.param.optional && p.param.type.kind === "String") {
      fixed.push({ name: p.name, value: p.param.type.value, description: getDoc(program, p.param) });
      return [];
    }
    const operator = p.type === "path" ? (p as any) : undefined;
    if (operator && (operator.style !== "simple" || operator.allowReserved || operator.explode)) {
      throw new Refusal(`${route}: the path parameter ${p.name} is written with an operator (\`{+name}\`, \`{;name}\`, \`{name*}\`, ...); only a plain \`{name}\` segment is generated`);
    }
    if (p.type === "path" && (segments.indexOf(`{${p.name}}`) < 0 || segments.lastIndexOf(`{${p.name}}`) !== segments.indexOf(`{${p.name}}`))) {
      throw new Refusal(`${route}: path parameter ${p.name} must appear once in the route`);
    }
    if (!encodeIsTheHeaders(program, p.param, p.type === "header")) throw new Refusal(`${route}: @encode on the ${p.type} parameter ${p.name} is not generated: the wire type would differ from the type of the schema`);
    const repeated = isArray(p.param.type);
    if (p.type === "header") checkHeaderDates(`${route}: the header ${p.name}`, elementType(p.param.type), repeated);
    if (p.type === "cookie" && repeated) throw new Refusal(`${route}: the cookie ${p.name} is an array, which is not generated: a cookie holds one value`);
    if (repeated && p.type === "path") throw new Refusal(`${route}: the path parameter ${p.name} is an array, which is not generated`);
    if (client && !textual(elementType(p.param.type))) throw new Refusal(`${route}: the ${p.type} parameter ${p.name} is not text, a number, a boolean, an enum or a list of them, which is all a parameter can be written as`);
    const field = client ? camel(p.param.name) : p.param.name;
    if (fields.has(field)) throw new Refusal(`${route}: two parameters are both the property ${field}: rename one in the contract`);
    if (field === "body") throw new Refusal(`${route}: parameter ${p.name} collides with the body of the request`);
    fields.add(field);
    return [{
      name: p.name, field, kind: p.type, type: p.param.type, target: p.param, optional: p.type === "path" ? false : p.param.optional,
      repeated, explode: p.type === "query" ? !!(p as any).explode : false, description: getDoc(program, p.param),
    }];
  });
  return { params, fixed };
}

export function readOp(program: Program, allowUntyped: boolean, untyped: (t: Type) => string | undefined, problems: string[], service: Namespace, op: HttpOperation): Op {
  const operationId = operationIdOf(program, service, op);
  const route = `${op.verb.toUpperCase()} ${op.path}`;
  const method = camel(operationId);
  // The operation is a function (and a method) of that name: a reserved word cannot be one.
  if (/^(constructor|prototype|api)$/.test(method)) throw new Refusal(`${route}: the operation ${operationId} is named ${method}, which the client uses: rename it in the contract`);
  const { params, fixed } = readParameters(program, op);

  const answers: Answer[] = [];
  const refusals: Op["refusals"] = [];
  let events: Events | undefined;
  for (const r of op.responses) {
    // A status is a number, or a range of them (`@minValue(400) @maxValue(499) @statusCode status: int32`); the default response (`*`) is neither.
    const codes: any = r.statusCodes;
    const status: number = typeof codes === "number" ? codes : codes && typeof codes === "object" && typeof codes.start === "number" ? codes.start : NaN;
    if (Number.isNaN(status)) throw new Refusal(`${route}: a response needs a status, or a range of them: the default response is not generated`);
    const last: number = typeof codes === "object" ? codes.end : status;
    if (status < 400 && last >= 400) throw new Refusal(`${route}: the statuses ${status} to ${last} are answers and refusals both: list them apart`);
    // (A range of one is a status.)
    const range = last > status ? { end: last } : {};
    const end = last > status ? last : undefined;
    const bodies = r.responses.length ? r.responses : [{ body: undefined, headers: undefined } as any];
    for (const c of bodies) {
      const headerFields = new Set<string>();
      // The headers of a refusal are not given to the caller (a refusal is its status and its body), so they are not read, and not checked.
      const headers: Header[] = Object.entries(status >= 400 ? {} : ((c.headers ?? {}) as Record<string, any>)).map(([name, h]) => {
        if (!encodeIsTheHeaders(program, h, true)) throw new Refusal(`${route} ${status}: @encode on the response header ${name} is not generated: the wire type would differ from the type of the schema`);
        const field = camel(h.name ?? name);
        if (headerFields.has(field) || field === "body" || field === "status") throw new Refusal(`${route} ${status}: the response header ${name} is the property ${field}, which is taken: rename it in the contract`);
        headerFields.add(field);
        if (!textual(elementType(h.type))) throw new Refusal(`${route} ${status}: the response header ${name} is not text, a number, a boolean, an enum or a list of them, which is all a header can be read as`);
        checkHeaderDates(`${route} ${status}: the response header ${name}`, elementType(h.type), isArray(h.type));
        return { name, field, optional: !!h.optional, repeated: isArray(h.type), type: elementType(h.type), target: h };
      });
      if (!c.body) {
        // A status with a body and the same without one (in either order) is two shapes that the client reads as one: it would read the empty one as the body.
        if (status >= 400) {
          const first = refusals.find((x) => x.status === status && x.end === end);
          if (first && first.media !== "") throw new Refusal(`${route}: the refusal ${status} has more than one body (${first.media}, none): the client reads a status as one`);
          if (!first) refusals.push({ status, ...range, media: "" });
        } else {
          const first = answers.find((a) => a.status === status && a.end === end);
          if (first && first.media !== "") throw new Refusal(`${route}: more than one shape for the status ${status} (a body, and none): the client reads a status as one`);
          // The client reads a status as one set of headers: a second set would be read as the first, and fail.
          const shape = (hs: Header[]) => hs.map((h) => `${h.name.toLowerCase()}${h.optional ? "?" : ""}`).sort().join(",");
          if (first && shape(first.headers) !== shape(headers)) throw new Refusal(`${route}: more than one shape for the status ${status} (headers ${shape(first.headers) || "none"}, ${shape(headers) || "none"}): the client reads a status as one`);
          if (!first) answers.push({ status, ...range, media: "", headers });
        }
        continue;
      }
      // A body that is a union with a string in it lists text/plain beside JSON: the string is a JSON string, so it is JSON.
      const listed = mediaTypes(c.body);
      // Bytes (an image, a PDF) are given as a Blob, whichever of the types the contract lists the server answers with.
      if (binaryBody(program, c.body) && !listed.some((m) => isJson(m) || isText(m) || m === "text/event-stream")) {
        if (status >= 400) throw new Refusal(`${route} ${status}: a refusal with a binary body is not generated: give it a JSON body`);
        if (answers.some((a) => a.status === status && a.end === end)) throw new Refusal(`${route}: more than one shape for the status ${status} (multiple non-refusal response media, or headers, or a body and none): the client reads a status as one`);
        answers.push({ status, ...range, media: listed.join(", ") || "application/octet-stream", blob: true, headers });
        continue;
      }
      const media = listed.find(isJson) ?? listed[0] ?? "application/json";
      if (new Set(listed).size > 1 && !listed.some(isJson)) throw new Refusal(`${route} ${status}: the response lists more than one media type (${(c.body.contentTypes as string[]).join(", ")}): a body is read as one`);
      if (!isJson(media) && media !== "text/event-stream" && !isText(media)) throw new Refusal(`${route}: unsupported response media type ${media}: a response is JSON (\`+json\` too), text (text/plain, text/csv, ...) or a text/event-stream`);
      let type: Type;
      if (media === "text/event-stream") {
        if (status >= 400) throw new Refusal(`${route} ${status}: a refusal is not a stream of events: give it a body of a model`);
        const stream = getStreamOf(program, (r as any).type);
        if (!stream || stream.kind !== "Union") throw new Refusal(`${route}: a stream needs an @events union`);
        const u = stream as Union;
        if (!u.name || !isName(u.name) || isReserved(u.name)) throw new Refusal(`${route}: the events union ${u.name ?? "(no name)"} is named so that TypeScript does not take it as a name, or the generated code uses it: rename it in the contract`);
        if (events && events.union !== u) throw new Refusal(`${route}: two answers are streams of different unions of events (${events.name}, ${u.name}): the client reads an operation's stream as one`);
        events = {
          union: u,
          name: u.name!,
          doc: getDoc(program, u) ?? getSummary(program, u),
          variants: [...u.variants.entries()].map(([k, v]) => {
            if (typeof k !== "string") throw new Refusal(`${route}: a variant of the events union ${u.name} has no name, which an event is told by: write \`name: type\``);
            const plain = getContentType(program, v) === "text/plain";
            if (plain && !textual(v.type)) throw new Refusal(`${route}: the event ${String(k)} is text/plain, so a string, a number, a boolean or a scalar`);
            const loose = allowUntyped ? undefined : untyped(v.type);
            if (loose) problems.push(`${route} ${status}: the event ${String(k)} carries an untyped value (${loose})`);
            return { name: String(k), type: v.type, plain };
          }),
        };
        type = u;
      } else {
        type = c.body.type;
        if (isText(media) && !textual(type)) throw new Refusal(`${route} ${status}: a ${media} body is a string, a number, a boolean or a scalar`);
        const loose = allowUntyped ? undefined : untyped(type);
        if (loose) problems.push(`${route} ${status}: the response carries an untyped value (${loose})`);
      }
      if (status >= 400) {
        const own = { status, ...range, type: media === "text/event-stream" ? undefined : type, target: (c.body.property as Type | undefined) ?? type, media: media === "text/event-stream" ? "" : media };
        const first = refusals.find((x) => x.status === status && x.end === end);
        // The client reads a status as one body. Bodies that are all JSON (`application/problem+json` and `application/json`) are read as any of their types; a body of another kind is not.
        if (first && !(first.media === own.media && (first.type === own.type || sameType(first.type, own.type)))) {
          const json = first.type && own.type && first.media.split(", ").every(isJson) && isJson(own.media);
          if (!json) throw new Refusal(`${route}: the refusal ${status} has more than one body (${first.media || "none"}, ${own.media || "none"}): the client reads a status as one`);
          if (!first.media.split(", ").includes(own.media)) first.media += `, ${own.media}`;
          if (![first.type!, ...(first.more ?? []).map((m) => m.type)].some((t) => t === own.type || sameType(t, own.type))) (first.more ??= []).push({ type: own.type!, target: own.target });
        }
        if (!first) refusals.push(own);
        continue;
      }
      if (answers.some((a) => a.status === status && a.end === end)) throw new Refusal(`${route}: more than one shape for the status ${status} (multiple non-refusal response media, or headers, or a body and none): the client reads a status as one`);
      answers.push({ status, ...range, type, target: (c.body.property as Type | undefined) ?? type, media, headers });
    }
  }
  if (!answers.length) throw new Refusal(`${route}: operation ${operationId} has no answer`);

  const b = op.parameters.body;
  const body = b ? readBody(b, route) : undefined;
  const listed: string[] = mediaTypes(b);
  // A JSON body is sent as JSON, whichever other media the contract lists with it (a union with a string in it lists text/plain too).
  const bodyMedia = body?.kind === "json" ? listed.find(isJson) ?? listed[0] : listed[0];
  if (body?.kind === "json") {
    // What the caller may say the Content-Type is must be JSON too: the body is JSON-encoded, whatever it is called.
    const given = params.find((p) => p.kind === "header" && p.name.toLowerCase() === "content-type");
    const values = given ? (given.type.kind === "String" ? [given.type.value] : given.type.kind === "Union" ? [...given.type.variants.values()].flatMap((v) => (v.type.kind === "String" ? [v.type.value] : [])) : []) : [];
    const other = values.find((v) => !isJson(mediaOf(v)));
    if (other) throw new Refusal(`${route}: the content type ${other} of a JSON request body: the body is JSON-encoded, so its type is JSON`);
  }
  return {
    method, type: pascal(operationId), operationId, verb: op.verb, path: op.path,
    summary: getSummary(program, op.operation), description: getDoc(program, op.operation), deprecated: isDeprecated(program, op.operation),
    params, fixed, body, bodyMedia, visibility: resolveRequestVisibility(program, op.operation, op.verb),
    answers, refusals, events,
  };
}

/** What a request body is: JSON of a type, bytes, or a form of parts. */
export function readBody(body: any, route: string, media: string[] = mediaTypes(body)): Body {
  const optional = !!body.property?.optional;
  if (body.bodyKind === "multipart") {
    if (optional) throw new Refusal(`${route}: a multipart body is required: a form is not left out`);
    if (body.multipartKind !== "model" || media.some((m) => m !== "multipart/form-data")) {
      throw new Refusal(`${route}: a ${media.join(", ")} request body is not generated: only multipart/form-data, whose parts have names to read them by`);
    }
    const parts: FormPart[] = [];
    const fields = new Set<string>();
    for (const part of body.parts as any[]) {
      const name: string | undefined = part.name;
      if (!name) throw new Refusal(`${route}: a part of the multipart body has no name`);
      const where = `${route}: the part ${name}`;
      if (part.headers.length) throw new Refusal(`${where} has headers (${part.headers.map((h: any) => h.options.name).join(", ")}), which are not generated: declare the part without them`);
      const b = part.body;
      const types = ((b.contentTypes ?? []) as string[]).map(mediaOf);
      let kind: FormPart["kind"];
      let type: Type | undefined;
      let partMedia = types;
      if (b.bodyKind === "file" || (b.bodyKind === "single" && standardScalar(b.type) === "bytes")) {
        if (b.bodyKind === "file" && b.isText) throw new Refusal(`${where} is a File with text contents, which is not generated: use bytes`);
        kind = "file";
        if (!partMedia.length) partMedia = ["application/octet-stream"];
      } else if (b.bodyKind === "single") {
        type = b.type as Type;
        if (textual(type) && types.every((m) => m === "text/plain")) {
          kind = textIsString(type) ? "text" : "scalar";
        } else {
          kind = "json";
          if (types.some((m) => !isJson(m))) throw new Refusal(`${where} is of the media type ${types.join(", ")}: a part is text, JSON or a file`);
        }
      } else {
        throw new Refusal(`${where} is a ${b.bodyKind} body, which is not generated`);
      }
      const field = camel(name);
      if (fields.has(field)) throw new Refusal(`${where} is the property ${field}, which another part is too: rename one in the contract`);
      fields.add(field);
      parts.push({ name, field, kind, type, optional: !!part.optional, multi: !!part.multi, media: partMedia });
    }
    return { kind: "form", parts };
  }
  if (body.bodyKind === "file" && body.isText) throw new Refusal(`${route}: a File with text contents is not generated as a request body: use bytes`);
  const bytes = body.bodyKind === "file" ? !body.isText : body.bodyKind === "single" && standardScalar(body.type) === "bytes" && media.every((m) => !/^(application\/(json|[\w.+-]+\+json)|text\/plain)$/.test(m));
  if (bytes) return { kind: "bytes", optional, media };
  if (media.length && !media.some(isJson)) throw new Refusal(`${route}: a request body is JSON, a file (bytes, File) or a multipart/form-data form; this one is ${media.join(", ")}`);
  return { kind: "json", type: body.type, target: body.property ?? body.type, optional };
}
