/** The TypeScript of `client.ts`: a client of the contract over ky, with each request and response checked by zod. */
import type { Type } from "@typespec/compiler";
import { type Config, Refusal } from "../config.js";
import { type Answer, type Events, type Header, type Op, type Param, isText, textIsString } from "./contract.js";
import { camel, generatedNotice, isReserved, jsdoc, key, pascal, q } from "./names.js";
import * as runtime from "./runtime.js";
import type { SchemaWriter } from "./zod.js";

/** A service of the contract and its operations. */
export interface Service { name: string; doc?: string; ops: Op[] }

const lines = (xs: string[]) => xs.filter((x) => x !== "").join("\n");
const indent = (code: string, by: string) => code.split("\n").map((l) => (l ? by + l : l)).join("\n");

const isEventsMedia = (a: Answer) => a.media === "text/event-stream";
/** Whether the response of an operation has a body that is read, which is counted against the limit of the instance. */
const readsBody = (o: Op) => o.answers.some((a) => a.type || a.blob || isEventsMedia(a)) || o.refusals.some((r) => r.type && r.media);

/** The function of an operation: its name, or for a reserved word (`delete`, `new`) the name with `Op`, since a function cannot be called so (a method can). */
const fnName = (o: Op) => (isReserved(o.method) ? `${o.method}Op` : o.method);

/** The two files of the client: what it throws and sends and reads with, which is the same for every contract, and the contract's own part. */
export interface ClientFiles { client: string; utils: string }

export function clientFile(config: Config, writer: SchemaWriter, services: Service[], utilsModule = "./utils.js"): ClientFiles {
  const notice = generatedNotice(config.generator);
  const utils = runtime.utilsFile(notice);
  const fromUtils = runtime.exportsOf(utils);
  // What `client.ts` imports, or defines at its top level, which nothing of the contract may be named like.
  // (And the globals the file's own code names: a type of one of these names would stand in for it.)
  const taken = new Set([
    ...fromUtils.values, ...fromUtils.types, "ky", "z", "s", "MAX_BODY_BYTES",
    "Response", "Headers", "Promise", "AsyncGenerator", "Error", "NonNullable", "URL", "Blob", "Uint8Array", "Object", "JSON", "String", "Array", "Number",
    "KyInstance", "KyOptions", "Request", "BodyInit", "ReadableStream", "TextDecoder", "TextEncoder", "WeakMap", "AbortSignal",
  ]);
  const claim = (name: string, what: string) => {
    if (taken.has(name)) throw new Refusal(`${what} is named ${name}, which the client file defines already (or another part of the contract is): rename one in the contract`);
    taken.add(name);
    return name;
  };
  const body: string[] = [];

  /** The schema of a type as the client names it (`s.Pet`), and the type of a value of it: a schema that has no name is a constant of its own. */
  const schemaOf = (type: Type, constName: string, consts: string[], target: Type = type, header = false) => {
    const code = writer.finish(header ? writer.headerExpr(type, target) : writer.expr(type, target), "s.");
    if (/^s\.[\w$]+$/.test(code)) return { schema: code, ts: code };
    consts.push(`const ${claim(constName, "a schema of the client")} = ${code};`);
    return { schema: constName, ts: `z.infer<typeof ${constName}>` };
  };

  function eventsCode(e: Events): string {
    const consts: string[] = [];
    claim(e.name, `the stream ${e.name}`);
    claim(`${e.name}Stream`, `the stream ${e.name}`);
    claim(`decode${e.name}Event`, `the stream ${e.name}`);
    const prefix = camel(e.name);
    const variants = e.variants.map((v) => {
      const { schema, ts } = schemaOf(v.type, `${prefix}${pascal(v.name)}`, consts);
      return { v, schema, ts };
    });
    const cases = variants.map(({ v, schema }) => {
      const read = v.plain
        ? `eventText(event, data, ${schema}, ${!textIsString(v.type)})`
        : `eventJson(event, data, ${schema})`;
      return `    case ${q(v.name)}:\n      return { event: ${q(v.name)}, data: ${read} };`;
    });
    return `${lines(consts)}
${jsdoc(e.doc ? [e.doc] : [`An event of the stream ${e.name}.`])}export type ${e.name} =
${variants.map(({ v, ts }) => `  | { event: ${q(v.name)}; data: ${ts} }`).join("\n")};

/** The events of a response, as they come. Reading it to its end, or leaving it early, gives the connection back. */
export type ${e.name}Stream = AsyncGenerator<${e.name}, void, undefined>;

function decode${e.name}Event(event: string, data: string): ${e.name} {
  switch (event) {
${cases.join("\n")}
    default:
      throw new StreamError("the stream sent the event " + event + ", which the contract does not list", event);
  }
}
`;
  }

  /** A header of an answer: the type of its value, and the code that reads it (as the type the contract gives it, not as the text it is sent in). */
  const headerOf = (h: Header, status: number, m: string, consts: string[]) => {
    const own = writer.finish(writer.headerExpr(h.type, h.target), "s.");
    const { schema, ts } = own === "z.string()" ? { schema: own, ts: "string" } : schemaOf(h.type, `${m}Header${status}${pascal(h.field)}`, consts, h.target, true);
    const jsonFirst = !textIsString(h.type);
    const read = h.repeated ? "listHeader" : h.optional ? "optionalHeader" : "requiredHeader";
    return { type: h.repeated ? `${ts}[]` : h.optional ? `${ts} | undefined` : ts, value: `${read}(response, ${q(h.name)}, ${schema}, ${jsonFirst}${h.repeated ? `, ${!h.optional}` : ""})` };
  };

  function paramSchema(p: Param): string {
    // A parameter is a list of its element or the element: the contract's limits are on the property that states it.
    const code = writer.finish(p.kind === "header" ? writer.headerExpr(p.type, p.target) : writer.expr(p.type, p.target), "s.");
    return p.optional ? `${code}.optional()` : code;
  }

  function opCode(o: Op): string {
    const T = o.type;
    const m = o.method;
    claim(fnName(o), `the operation ${o.operationId}`);
    claim(`${T}Request`, `the operation ${o.operationId}`);
    claim(`${T}Answer`, `the operation ${o.operationId}`);
    const consts: string[] = [];
    const out: string[] = [];
    // A body is counted as it is read, by the bound of the instance the call is made with (the default of the client when ky made it): ky counts only what it was told to bound.
    const bounded = ", limit";

    // --- the request ---------------------------------------------------------------------------------------------
    const fields: string[] = [];
    for (const p of o.params) {
      fields.push(`${jsdoc(p.description ? [p.description] : [], "  ")}  ${key(p.field)}: ${paramSchema(p)},`);
    }
    if (o.body) {
      const b = o.body;
      let code: string;
      if (b.kind === "json") {
        code = writer.finish(writer.under(o.visibility, () => writer.expr(b.type, b.target)), "s.");
      } else if (b.kind === "bytes") {
        code = "bytesSchema";
      } else {
        code = `z.object({\n${b.parts.map((part) => {
          let one = part.kind === "file" ? "uploadFileSchema" : writer.finish(writer.under(o.visibility, () => writer.expr(part.type!)), "s.");
          if (part.multi) one = `z.array(${one})`;
          if (part.optional) one = `${one}.optional()`;
          return `    ${key(part.field)}: ${one},`;
        }).join("\n")}\n  })`;
      }
      const optional = b.kind !== "form" && b.optional;
      fields.push(`  body: ${code}${optional ? ".optional()" : ""},`);
    }
    const hasRequest = fields.length > 0;
    const request =`${m}Request`;
    // (For a name that starts with `_` the type and the schema are one name, a const and a type of it, which is allowed.)
    if (request !== `${T}Request`) claim(request, `the operation ${o.operationId}`);
    if (hasRequest) {
      out.push(`const ${request} = z.object({\n${fields.join("\n")}\n});\n\n/** What \`${m}\` is called with. */\nexport type ${T}Request = z.infer<typeof ${request}>;`);
    }

    // --- the answers ---------------------------------------------------------------------------------------------
    const answerTypes: string[] = [];
    const cases: string[] = [];
    // A status is a `case`; a range of them (400 to 499) is a check of the bounds, which the `default` makes after the cases: the status it holds is only known when it is read.
    const exact = (x: { end?: number }) => x.end === undefined;
    const statusType = (x: { status: number; end?: number }) => (exact(x) ? `${x.status}` : "number");
    const statusExpr = (x: { status: number; end?: number }) => (exact(x) ? `${x.status}` : "response.status");
    const label = (x: { status: number; end?: number }) => (exact(x) ? `    case ${x.status}: {` : `    RANGE ${x.status} ${x.end} {`);
    const single = o.answers.length === 1 && !o.answers[0].headers.length;
    for (const a of o.answers) {
      let bodyTs: string | undefined;
      let read: string[] = [];
      let value: string | undefined;
      if (a.blob) {
        bodyTs = "Blob";
        read = [`const blob = await readBlob(response${bounded});`];
        value = "blob";
      } else if (isEventsMedia(a)) {
        bodyTs = `${o.events!.name}Stream`;
        value = `eventsOf(response, decode${o.events!.name}Event, limit)`;
      } else if (a.type) {
        const { schema, ts } = schemaOf(a.type, `${m}Body${a.status}`, consts, a.target ?? a.type);
        bodyTs = ts;
        read = [`const text = await readText(response${bounded});`];
        if (isText(a.media)) {
          value = `decodeText(${statusExpr(a)}, text, ${schema}, ${!textIsString(a.type)})`;
        } else {
          value = `decodeJson(${statusExpr(a)}, text, ${schema})`;
        }
      } else {
        read = ["await discard(response);"];
      }
      const headers = a.headers.map((h) => ({ h, ...headerOf(h, a.status, m, consts) }));
      const headerValues = headers.map(({ h, value }) => `${key(h.field)}: ${value}`);
      if (single) {
        answerTypes.push(bodyTs ?? "void");
        cases.push(`${label(a)}\n${lines([...read.map((r) => `      ${r}`), value ? `      return ${value};` : "      return;"])}\n    }`);
      } else {
        answerTypes.push(`{ status: ${statusType(a)}${bodyTs ? `; body: ${bodyTs}` : ""}${a.headers.length ? `; headers: { ${headers.map(({ h, type }) => `${key(h.field)}${h.optional && !h.repeated ? "?" : ""}: ${type}`).join("; ")} }` : ""} }`);
        const parts = [`status: ${statusExpr(a)}`, ...(value ? [`body: ${value}`] : []), ...(a.headers.length ? [`headers: { ${headerValues.join(", ")} }`] : [])];
        cases.push(`${label(a)}\n${lines([...read.map((r) => `      ${r}`), `      return { ${parts.join(", ")} };`])}\n    }`);
      }
    }
    // --- the refusals --------------------------------------------------------------------------------------------
    const refusalTypes: string[] = [];
    for (const r of o.refusals) {
      if (r.type && r.media) {
        // The bodies a status is listed with, of types that differ (`problem+json` and `json`), are read as any of them.
        const bodies = [{ type: r.type, target: r.target ?? r.type }, ...(r.more ?? [])].map((b, i) => schemaOf(b.type, `${m}Refusal${r.status}${i ? `Or${i + 1}` : ""}`, consts, b.target));
        const schema = bodies.length > 1 ? `z.union([${bodies.map((b) => b.schema).join(", ")}])` : bodies[0]!.schema;
        const ts = bodies.map((b) => b.ts).join(" | ");
        refusalTypes.push(`{ status: ${statusType(r)}; body: ${ts} }`);
        let decode: string;
        if (isText(r.media)) {
          decode = `decodeText(${statusExpr(r)}, text, ${schema}, ${!textIsString(r.type)})`;
        } else {
          decode = `decodeJson(${statusExpr(r)}, text, ${schema})`;
        }
        cases.push(`${label(r)}\n      const text = await readText(response${bounded});\n      throw new RefusedError(${q(o.operationId)}, { status: ${statusExpr(r)}, body: ${decode} });\n    }`);
      } else {
        refusalTypes.push(`{ status: ${statusType(r)} }`);
        cases.push(`${label(r)}\n      await discard(response);\n      throw new RefusedError(${q(o.operationId)}, { status: ${statusExpr(r)} });\n    }`);
      }
    }
    if (consts.length) out.unshift(lines(consts));
    out.push(`${jsdoc([`What \`${m}\` answers with.`])}export type ${T}Answer =${single ? ` ${answerTypes[0]}` : answerTypes.map((t) => `\n  | ${t}`).join("")};`);
    if (refusalTypes.length) {
      claim(`${T}Refusal`, `the operation ${o.operationId}`);
      claim(`is${T}Refusal`, `the operation ${o.operationId}`);
      out.push(`${jsdoc([`The refusals \`${m}\` lists, by status, with the body each carries.`])}export type ${T}Refusal =${refusalTypes.map((t) => `\n  | ${t}`).join("")};

/** Whether an error thrown by \`${m}\` is one of its refusals. */
export function is${T}Refusal(error: unknown): error is RefusedError<${T}Refusal> {
  return error instanceof RefusedError && error.operation === ${q(o.operationId)};
}`);
    }
    claim(`${m}Response`, `the operation ${o.operationId}`);
    out.push(`async function ${m}Response(response: Response${readsBody(o) ? ", limit: number" : ""}): Promise<${T}Answer> {
  switch (response.status) {
${cases.filter((c) => !c.startsWith("    RANGE ")).join("\n")}
    default:
${cases.filter((c) => c.startsWith("    RANGE ")).map((c) => c.replace(/^    RANGE (\d+) (\d+) \{/, "    if (response.status >= $1 && response.status <= $2) {").split("\n").map((line) => `  ${line}`).join("\n")).join("\n")}
      // (The body is read by no one, and carried by no error: it is let go.)
      await discard(response);
      throw new UnlistedError(response.status);
  }
}`);
    return out.join("\n\n") + "\n";
  }

  /** The body of the method that makes the request of an operation and reads its response. */
  function methodCode(o: Op): string {
    const T = o.type;
    const m = o.method;
    const hasRequest = o.params.length > 0 || !!o.body;
    const named = (p: Param, header: string) => p.kind === "header" && p.name.toLowerCase() === header;
    const contentTypeParam = o.params.find((p) => named(p, "content-type"));
    const acceptParam = o.params.find((p) => named(p, "accept"));
    const media = [...new Set([...o.answers.map((a) => a.media), ...o.refusals.map((r) => r.media)].filter(Boolean))];
    const fixedOf = (header: string) => o.fixed.find((f) => f.name.toLowerCase() === header)?.value;
    const accept = q(fixedOf("accept") ?? (media.join(", ") || "*/*"));
    const bodyMedia = fixedOf("content-type") ?? (o.bodyMedia?.includes("*") ? "application/octet-stream" : o.bodyMedia ?? "application/json");
    const contentType = contentTypeParam ? `input.${contentTypeParam.field} ?? ${q(bodyMedia)}` : q(bodyMedia);
    const code: string[] = [];
    if (hasRequest) code.push(`const input = validate(${m}Request, request);`);

    // The path, and the query.
    const segments = o.path === "/" ? [] : o.path.split("/").slice(1);
    // Each segment is a literal or a parameter, and the literals next to each other are one.
    const pieces: { text?: string; code?: string }[] = [];
    for (const s of segments.length ? segments : [""]) {
      const param = s.match(/^\{([^{}]+)\}$/);
      const last = pieces[pieces.length - 1];
      if (last?.text !== undefined) last.text += "/"; else pieces.push({ text: "/" });
      if (param) {
        const p = o.params.find((x) => x.kind === "path" && x.name === param[1])!;
        pieces.push({ code: `segment(String(input.${p.field}))` });
      } else if (pieces[pieces.length - 1].text !== undefined) {
        pieces[pieces.length - 1].text += s;
      }
    }
    const path = pieces.map((p) => (p.text !== undefined ? q(p.text) : p.code)).join(" + ");
    const queries = o.params.filter((p) => p.kind === "query");
    if (queries.length) {
      code.push("const query: string[] = [];");
      for (const p of queries) {
        const f = `input.${p.field}`;
        if (!p.repeated) code.push(`if (${f} != null) query.push(pair(${q(p.name)}, String(${f})));`);
        else if (p.explode) code.push(`for (const value of ${f} ?? []) query.push(pair(${q(p.name)}, String(value)));`);
        else code.push(`if (${f}?.length) query.push(encodeURIComponent(${q(p.name)}) + "=" + ${f}.map((value) => encodeURIComponent(String(value))).join(","));`);
      }
    }
    code.push("const headers = new Headers();", `setHeader(headers, "accept", ${acceptParam ? `input.${acceptParam.field} ?? ${accept}` : accept});`);
    for (const f of o.fixed) if (!["content-type", "accept"].includes(f.name.toLowerCase())) code.push(`setHeader(headers, ${q(f.name)}, ${q(f.value)});`);
    for (const p of o.params.filter((x) => x.kind === "header" && (x !== contentTypeParam || !o.body) && x !== acceptParam)) {
      const f = `input.${p.field}`;
      code.push(p.repeated
        ? `for (const value of ${f} ?? []) addHeader(headers, ${q(p.name)}, String(value));`
        : `if (${f} != null) setHeader(headers, ${q(p.name)}, String(${f}));`);
    }
    const cookies = o.params.filter((p) => p.kind === "cookie");
    if (cookies.length) {
      code.push("const cookies: string[] = [];");
      for (const p of cookies) code.push(`if (input.${p.field} != null) cookies.push(cookie(${q(p.name)}, String(input.${p.field})));`);
      code.push(`if (cookies.length) setHeader(headers, "cookie", cookies.join("; "));`);
    }

    // The body.
    const init: string[] = [`...callInit(options)`, `method: ${q(o.verb)}`, `headers: withHeaders(headers, options)`];
    const b = o.body;
    if (b?.kind === "json") {
      if (b.optional) {
        code.push("let body: string | undefined;", `if (input.body !== undefined) {\n  setHeader(headers, "content-type", ${contentType});\n  body = JSON.stringify(input.body);\n}`);
        init.push("...(body !== undefined ? { body } : {})");
      } else {
        code.push(`setHeader(headers, "content-type", ${contentType});`);
        init.push("body: JSON.stringify(input.body)");
      }
    } else if (b?.kind === "bytes") {
      // The media type is the one the bytes say they are (a Blob's own), when the contract lists it; else the first it lists.
      const fixed = fixedOf("content-type");
      const own = fixed ? q(fixed) : `bodyMedia(input.body, ${JSON.stringify(b.media)})`;
      const contentType = contentTypeParam ? `input.${contentTypeParam.field} ?? ${own}` : own;
      if (b.optional) {
        code.push(`if (input.body !== undefined) setHeader(headers, "content-type", ${contentType});`);
        init.push("...(input.body !== undefined ? { body: input.body as NonNullable<KyOptions['body']> } : {})");
      } else {
        code.push(`setHeader(headers, "content-type", ${contentType});`);
        init.push("body: input.body as NonNullable<KyOptions['body']>");
      }
    } else if (b?.kind === "form") {
      code.push("const parts: MultipartPart[] = [];");
      for (const part of b.parts) {
        const f = `input.body.${part.field}`;
        const values = part.multi ? `${f} ?? []` : part.optional ? `${f} === undefined ? [] : [${f}]` : `[${f}]`;
        const fallback = part.media.length === 1 && !part.media[0].includes("*") ? q(part.media[0]) : "undefined";
        const make = part.kind === "file" ? `await filePart(${q(part.name)}, value, ${fallback})`
          : part.kind === "json" ? `textPart(${q(part.name)}, JSON.stringify(value), "application/json")`
          : `textPart(${q(part.name)}, String(value))`;
        code.push(`for (const value of ${values}) parts.push(${make});`);
      }
      code.push("const form = multipart(parts);", `setHeader(headers, "content-type", form.contentType);`);
      init.push("body: form.body");
    }
    if (o.answers.some((a) => a.status >= 300 && a.status < 400)) {
      init.push(`redirect: "manual"`);
    }
    // A stream has no end to count: its events are bounded one by one.
    if (o.answers.some(isEventsMedia)) init.push("maxResponseSize: Number.POSITIVE_INFINITY");
    const url = queries.length ? `${path} + (query.length ? "?" + query.join("&") : "")` : path;
    code.push(`const response = await send(api, ${url}, {\n${init.map((i) => `  ${i},`).join("\n")}\n});`, `return ${m}Response(response${readsBody(o) ? ", limitOf(api, MAX_BODY_BYTES)" : ""});`);
    const signature = hasRequest
      ? `${fnName(o)}(api: KyInstance, request: ${T}Request${requestRequired(o) ? "" : " = {}"}, options: CallOptions = {})`
      : `${fnName(o)}(api: KyInstance, options: CallOptions = {})`;
    const doc = jsdoc([...(o.summary ? [o.summary.replace(/\r\n|\r|\n/g, " ")] : []), ...(o.description ? [...(o.summary ? [""] : []), ...o.description.split(/\r\n|\r|\n/)] : []), ...(o.deprecated ? ["", "@deprecated"] : [])]);
    return `${doc}export async function ${signature}: Promise<${T}Answer> {\n${indent(code.join("\n"), "  ")}\n}\n`;
  }

  function requestRequired(o: Op): boolean {
    return o.params.some((p) => !p.optional) || (!!o.body && (o.body.kind === "form" || !o.body.optional));
  }

  /** A service as a class, for a caller that wants an object to hold (and an interface to fake): each method calls the function of its operation. */
  function serviceCode(s: Service): string {
    const api = `${s.name}Api`;
    const client = `${s.name}Client`;
    claim(api, `the service ${s.name}`);
    claim(client, `the service ${s.name}`);
    // (A method called `request` or `options` must not have a parameter of that name: it would be what the call of the function names.)
    const request = (o: Op) => (o.method === "request" ? "req" : "request");
    const options = (o: Op) => (o.method === "options" ? "opts" : "options");
    // (In an interface a bare `new(...)` is a construct signature, not a method called new.)
    const signature = (o: Op) => `${o.method === "new" ? q("new") : o.method}(${o.params.length > 0 || o.body ? `${request(o)}${requestRequired(o) ? "" : "?"}: ${o.type}Request, ` : ""}${options(o)}?: CallOptions): Promise<${o.type}Answer>`;
    const doc = (o: Op, by: string) => jsdoc([...(o.summary ? [o.summary.replace(/\r\n|\r|\n/g, " ")] : []), ...(o.deprecated ? [...(o.summary ? [""] : []), "@deprecated"] : [])], by);
    return `${jsdoc([...(s.doc ? [s.doc, ""] : []), `What ${client} is: the operations of ${s.name}, as methods. Program against it to fake the server, or to serve in process.`])}export interface ${api} {
${s.ops.map((o) => `${doc(o, "  ")}  ${signature(o)};`).join("\n")}
}

/**
 * A client of ${s.name}: an object that holds the ky instance ('api') and calls the function of each operation with it. The functions
 * are exported too, to call with any ky instance and no object.
 */
export class ${client} implements ${api} {
  readonly api: KyInstance;

  constructor(baseUrl: string | URL, options: ClientOptions = {}) {
    this.api = createApi(baseUrl, options);
  }

${s.ops.map((o) => `${doc(o, "  ")}  ${signature(o)} {\n    return ${fnName(o)}(this.api, ${o.params.length > 0 || o.body ? `${request(o)}, ` : ""}${options(o)});\n  }`).join("\n\n")}
}
`;
  }

  /** The ky instance the operations are called with. */
  function createApiCode(): string {
    claim("createApi", "the function that makes the ky instance");
    return `/**
 * The ky instance every operation is called with: ky, with the address of the server ('options.ky' is the instance it extends, to keep
 * its hooks, headers, timeout and retry).
 */
export function createApi(baseUrl: string | URL, options: ClientOptions = {}): KyInstance {
  return makeApi(baseUrl, options, MAX_BODY_BYTES);
}
`;
  }


  // A union of events is one type however many operations and services use it (two of one name are two, which `claim` refuses).
  const streams = new Map<Type, Events>();
  for (const service of services) for (const o of service.ops) if (o.events && !streams.has(o.events.union)) streams.set(o.events.union, o.events);
  for (const e of streams.values()) body.push(eventsCode(e));
  for (const service of services) {
    for (const o of service.ops) body.push(opCode(o), methodCode(o));
    body.push(serviceCode(service));
  }
  body.unshift(createApiCode());

  // `client.ts` imports what its code calls from `utils.ts`: the errors it throws, and the helpers that write requests and read responses.
  const content = body.join("\n");
  // What is named in the code, not in a comment or a string.
  // (One pass, so that a `*/*` in a string is not the start of a comment, nor a quote in a comment the start of a string.)
  const code = content.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\*[\s\S]*?\*\/|\/\/.*$/gm, (token) => (token[0] === '"' || token[0] === "'" ? '""' : ""));
  // (A name after one dot is a member of something, after three a spread; a name before a colon is the key of a property, such as a field of a request that is called `segment`;
  // and a function is used where it is called.)
  const before = "(?<![\\w$])(?<![^.]\\.)";
  const named = (name: string) => new RegExp(`${before}${name}\\b(?!\\s*\\??:)`).test(code);
  const called = (name: string) => new RegExp(`${before}${name}\\(`).test(code);
  const importFrom = (from: string, values: string[], functions: string[], types: string[] = []) => {
    const wanted = [...values.filter((name) => (functions.includes(name) ? called(name) : named(name))), ...types.filter(named).map((name) => `type ${name}`)];
    return wanted.length ? [`import { ${wanted.join(", ")} } from ${q(from)};`] : [];
  };
  const imports = [
    ...(named("KyInstance") || named("KyOptions") ? [`import type { ${[named("KyInstance") ? "KyInstance" : "", named("KyOptions") ? "Options as KyOptions" : ""].filter(Boolean).join(", ")} } from "ky";`] : []),
    ...(new RegExp(`${before}z\\.`).test(code) ? ['import { z } from "zod";'] : []),
    ...(new RegExp(`${before}s\\.[A-Za-z_$]`).test(code) ? ['import * as s from "./schemas.js";'] : []),
    ...importFrom(utilsModule, fromUtils.values, fromUtils.functions, fromUtils.types),
  ];
  const limit = /\bMAX_BODY_BYTES\b/.test(code) ? `\n/** The most of a response body (or of a line of an event stream) that is read: ${config.clientMaxBodyBytes} bytes, as the emitter was told. */\nconst MAX_BODY_BYTES = ${config.clientMaxBodyBytes};\n` : "";
  const client = `${notice}
${imports.join("\n")}

// What the client throws, and what a client and a call are given.
export { ${runtime.errorNames().join(", ")} } from "${utilsModule}";
export type { Bytes, CallOptions, ClientOptions, UploadFile } from "${utilsModule}";
${limit}
${content}`;
  return { client, utils };
}
