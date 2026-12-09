
export const ERRORS = String.raw`
/** Why a call failed: the base of every error the client throws. */
export class ApiError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The transport failed: the connection, the TLS, a timeout, a body longer than the limit. 'cause' is what ky threw. */
export class TransportError extends ApiError {}

/** The request could not be made from what was given: it does not match the contract, or holds what HTTP cannot carry. */
export class RequestError extends ApiError {}

/**
 * The response has a status the contract lists, and a body or a header it does not describe. The message names the status
 * and the place that does not match (a path, a header name); the response itself (a body, a header value, a token or a
 * cookie in it) is never carried, since a failed test prints the error.
 */
export class DecodeError extends ApiError {
  readonly status: number;
  constructor(message: string, status: number, options?: { cause?: unknown }) {
    super(message, options);
    this.status = status;
  }
}

/** The server refused the request, as the contract says it may: 'refusal' is the status and body the operation lists. */
export class RefusedError<R extends { status: number } = { status: number }> extends ApiError {
  readonly operation: string;
  readonly refusal: R;
  constructor(operation: string, refusal: R) {
    super("the server refused " + operation + " with " + refusal.status);
    this.operation = operation;
    this.refusal = refusal;
  }
}

/** The response has a status the contract does not list. Its body is not carried, as with DecodeError. */
export class UnlistedError extends ApiError {
  readonly status: number;
  constructor(status: number) {
    super("the response " + status + " is not one the contract lists");
    this.status = status;
  }
}

/** An event of a stream could not be read: the transport failed, the event is not one the contract lists, or its data is not what it says. */
export class StreamError extends ApiError {
  readonly event?: string;
  constructor(message: string, event?: string, options?: { cause?: unknown }) {
    super(message, options);
    if (event !== undefined) this.event = event;
  }
}

`;

export const OPTIONS = String.raw`
/** What a call may be given besides its request. */
export interface CallOptions {
  /** Cancels the call. */
  signal?: AbortSignal;
  /** More headers of the request, which win over the ones the contract states. */
  headers?: Record<string, string>;
  /** ky's 'timeout' for this call. */
  timeout?: number | false;
  /** ky's 'retry' for this call. */
  retry?: KyOptions["retry"];
}

/** What a client is made with. */
export interface ClientOptions {
  /** The ky instance requests are sent with (its hooks, headers, timeout and retry are kept). Default: ky. */
  ky?: KyInstance;
  /** The most of a response body that is read: a longer one is a 'TransportError'. Default: the 'client-max-body-bytes' the client was written with (16 MiB unless the emitter was told another). */
  maxResponseSize?: number;
}
`;

export const CORE = String.raw`
function makeApi(baseUrl: string | URL, options: ClientOptions, defaultMaxResponseSize: number): KyInstance {
  let base: URL;
  try {
    // (A relative address, "/api", is the page's own, where there is a page.)
    base = new URL(baseUrl, (globalThis as { location?: { href: string } }).location?.href);
  } catch (error) {
    throw new RequestError("the base address is not a URL: give it as scheme://host[/prefix]", { cause: error });
  }
  if (base.search || base.hash) throw new RequestError("the base address has a query or a fragment: give it as scheme://host[/prefix]");
  const limit = options.maxResponseSize ?? defaultMaxResponseSize;
  const api = (options.ky ?? ky).extend({ prefix: base.href, maxResponseSize: limit });
  limits.set(api, limit);
  return api;
}

/** What a ky instance made by makeApi bounds a response body by, for the operations that ky cannot count (the other bodies of a stream's). */
const limits = new WeakMap<object, number>();

function limitOf(api: KyInstance, fallback: number): number {
  return limits.get(api) ?? fallback;
}

/** The body of a response as bytes, counted as it is read (up to limit): a Blob of the type the server said. */
async function readBlob(response: Response, limit: number): Promise<Blob> {
  try {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    if (response.body) {
      const reader = response.body.getReader();
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > limit) {
          await reader.cancel().catch(() => undefined);
          throw new TransportError("the response body is longer than " + limit + " bytes");
        }
        parts.push(chunk.value as Uint8Array<ArrayBuffer>);
      }
    }
    return new Blob(parts, { type: response.headers.get("content-type") ?? "" });
  } catch (error) {
    throw error instanceof TransportError ? error : transport(error);
  }
}

function transport(error: unknown): unknown {
  if (error instanceof Error && error.name === "AbortError") return error;
  return new TransportError("the transport failed: " + (error instanceof Error ? error.message : String(error)), { cause: error });
}

function callInit(options: CallOptions): KyOptions {
  // The contract lists the statuses an operation answers with, so ky does not throw (or retry) on one, whichever instance it is given.
  const init: KyOptions = { throwHttpErrors: false };
  if (options.signal !== undefined) init.signal = options.signal;
  if (options.timeout !== undefined) init.timeout = options.timeout;
  if (options.retry !== undefined) init.retry = options.retry;
  return init;
}

/** Sets a header, or fails the request as one that HTTP cannot carry (fetch refuses a value with a line break, or a character past U+00FF). */
function setHeader(headers: Headers, name: string, value: string): void {
  try {
    headers.set(name, value);
  } catch (error) {
    throw new RequestError("the header " + name + " cannot hold " + JSON.stringify(value) + ": HTTP cannot carry it", { cause: error });
  }
}

function addHeader(headers: Headers, name: string, value: string): void {
  try {
    headers.append(name, value);
  } catch (error) {
    throw new RequestError("the header " + name + " cannot hold " + JSON.stringify(value) + ": HTTP cannot carry it", { cause: error });
  }
}

function withHeaders(headers: Headers, options: CallOptions): Headers {
  for (const [name, value] of Object.entries(options.headers ?? {})) setHeader(headers, name, value);
  return headers;
}

async function send(api: KyInstance, input: string, init: KyOptions): Promise<Response> {
  try {
    return await api(input, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw transport(error);
  }
}

/** The body of a response as text. With a 'limit' the body is counted as it is read (ky counts it otherwise, unless the call is told not to). */
async function readText(response: Response, limit?: number): Promise<string> {
  try {
    if (limit === undefined || !response.body) return await response.text();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      size += chunk.value.length;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        throw new TransportError("the response body is longer than " + limit + " bytes");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch (error) {
    throw error instanceof TransportError ? error : transport(error);
  }
}

`;

/** The helpers that only some operations call: each is written when the code of the operations calls it. */
export const HELPERS: Record<string, string> = {
  segment: String.raw`
function segment(value: string): string {
  if (value === "") throw new RequestError("a path parameter cannot be empty: the request would go to another route");
  if (value === "." || value === "..") throw new RequestError("a path parameter cannot be " + JSON.stringify(value) + ": a URL reads it as navigation");
  return encodeURIComponent(value);
}
`,
  pair: String.raw`
function pair(name: string, value: string): string {
  return encodeURIComponent(name) + "=" + encodeURIComponent(value);
}
`,
  validate: String.raw`
function validate<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new RequestError("the request does not match the contract: " + z.prettifyError(parsed.error), { cause: parsed.error });
  return parsed.data;
}
`,
  discard: String.raw`
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is not wanted: whether it could be given up changes nothing.
  }
}
`,
  decodeJson: String.raw`
function decodeJson<T extends z.ZodType>(status: number, text: string, schema: T): z.output<T> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The SyntaxError of JSON.parse quotes the start of the text, so it is not carried as the cause.
    throw new DecodeError("the response " + status + " does not match the contract: its body is not JSON", status);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new DecodeError("the response " + status + " does not match the contract: " + z.prettifyError(parsed.error), status, { cause: parsed.error });
  return parsed.data;
}
`,
};

export const TEXT = String.raw`
/** A value written as text (a text/plain body, the data of a text event): a number or a boolean reads as JSON, anything else as the string it is. */
function readTextValue<T extends z.ZodType>(text: string, schema: T, jsonFirst: boolean): { value: z.output<T> } | { error: unknown } {
  // A type that is text is the text it is sent as: reading it as JSON too would take a body the contract forbids ("admin", in quotes) for another value.
  const attempts: (() => unknown)[] = jsonFirst ? [() => JSON.parse(text), () => text] : [() => text];
  let error: unknown;
  for (const attempt of attempts) {
    try {
      const parsed = schema.safeParse(attempt());
      if (parsed.success) return { value: parsed.data };
      error = parsed.error;
    } catch (failure) {
      error = failure;
    }
  }
  return { error };
}
`;

export const TEXT_BODY = String.raw`
function decodeText<T extends z.ZodType>(status: number, text: string, schema: T, jsonFirst: boolean): z.output<T> {
  const read = readTextValue(text, schema, jsonFirst);
  if ("error" in read) throw new DecodeError("the response " + status + " does not match the contract: " + (read.error instanceof z.ZodError ? z.prettifyError(read.error) : "its body is not what the contract says"), status, read.error instanceof z.ZodError ? { cause: read.error } : undefined);
  return read.value;
}
`;

export const HEADERS = String.raw`
/** The value of a response header as the type the contract gives it: a number or a boolean is read as JSON, any other as the text it is. */
function readHeader<T extends z.ZodType>(response: Response, name: string, text: string, schema: T, jsonFirst: boolean): z.output<T> {
  const read = readTextValue(text, schema, jsonFirst);
  // The value of the header is not in the message: a cookie or a token would reach the log of a failed test.
  if ("error" in read) throw new DecodeError("the response " + response.status + " does not match the contract: its " + name + " header" + (read.error instanceof z.ZodError ? ": " + z.prettifyError(read.error) : " is not what the contract says"), response.status, read.error instanceof z.ZodError ? { cause: read.error } : undefined);
  return read.value;
}

/** A header the contract says may be left out: its value, or undefined. */
function optionalHeader<T extends z.ZodType>(response: Response, name: string, schema: T, jsonFirst: boolean): z.output<T> | undefined {
  const text = response.headers.get(name);
  return text === null ? undefined : readHeader(response, name, text, schema, jsonFirst);
}

/** A header the contract says the response has. */
function requiredHeader<T extends z.ZodType>(response: Response, name: string, schema: T, jsonFirst: boolean): z.output<T> {
  const text = response.headers.get(name);
  if (text === null) throw new DecodeError("the response " + response.status + " does not match the contract: it has no " + name + " header", response.status);
  return readHeader(response, name, text, schema, jsonFirst);
}

/** A header that is a list: each of its values (fetch joins the lines of one name with a comma, which is where this cuts them). */
function listHeader<T extends z.ZodType>(response: Response, name: string, schema: T, jsonFirst: boolean, required: boolean): z.output<T>[] {
  const present = name.toLowerCase() === "set-cookie" ? response.headers.getSetCookie().length > 0 : response.headers.has(name);
  if (required && !present) throw new DecodeError("the response " + response.status + " does not match the contract: it has no " + name + " header", response.status);
  // (A header that is there with nothing in it is a list with nothing in it.)
  const texts = name.toLowerCase() === "set-cookie" ? response.headers.getSetCookie() : (response.headers.get(name) ?? "") === "" ? [] : response.headers.get(name)!.split(/\s*,\s*/).map((text) => text.trim());
  return texts.map((text) => readHeader(response, name, text, schema, jsonFirst));
}
`;

export const COOKIE = String.raw`
function cookie(name: string, value: string): string {
  if (value.includes(";") || /[\u0000-\u001f\u007f]/.test(value)) throw new RequestError("the cookie " + name + " holds a character a cookie cannot");
  return name + "=" + value;
}
`;

export const UPLOAD = String.raw`
/** The media type a body of bytes is sent as: the type a Blob says it is, when the contract lists it (a range such as image/* too), else the first the contract lists. */
function bodyMedia(body: Blob | Uint8Array | ArrayBuffer | undefined, listed: string[]): string {
  const own = body instanceof Blob ? (body.type.split(";")[0] ?? "").trim().toLowerCase() : "";
  const fits = (media: string) => media === own || media === "*/*" || (media.endsWith("/*") && own.startsWith(media.slice(0, -1)));
  if (own && listed.some(fits)) return own;
  const first = listed[0] ?? "application/octet-stream";
  return first.includes("*") ? "application/octet-stream" : first;
}
`;

export const UPLOAD_TYPES = String.raw`
/** The contents of a file: bytes, or a Blob (a File is one). */
export type Bytes = Blob | Uint8Array | ArrayBuffer;

/** A file of a form: its contents, or an object that also names it and says its media type. A File names itself. */
export type UploadFile = Bytes | { data: Bytes; filename?: string; contentType?: string };

const isBytes = (value: unknown): value is Bytes => value instanceof Blob || value instanceof Uint8Array || value instanceof ArrayBuffer;
export const bytesSchema = z.custom<Bytes>(isBytes, "expected bytes or a Blob");
export const uploadFileSchema = z.custom<UploadFile>((value) => isBytes(value) || (typeof value === "object" && value !== null && "data" in value && isBytes(value.data)), "expected a file: bytes, a Blob, or { data }");

`;

export const MULTIPART = String.raw`
async function contentsOf(data: Bytes): Promise<Uint8Array> {
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  contents: Uint8Array;
}

async function filePart(name: string, file: UploadFile, fallback: string | undefined): Promise<MultipartPart> {
  const described = isBytes(file) ? undefined : file;
  const data = described ? described.data : file as Bytes;
  const filename = described?.filename ?? (data instanceof Blob && "name" in data && typeof data.name === "string" ? data.name : undefined);
  const contentType = described?.contentType ?? (data instanceof Blob && data.type ? data.type : fallback);
  const part: MultipartPart = { name, contents: await contentsOf(data) };
  if (filename !== undefined) part.filename = filename;
  if (contentType !== undefined) part.contentType = contentType;
  return part;
}

function textPart(name: string, text: string, contentType?: string): MultipartPart {
  const part: MultipartPart = { name, contents: new TextEncoder().encode(text) };
  if (contentType !== undefined) part.contentType = contentType;
  return part;
}

function holds(contents: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let at = 0; at + needle.length <= contents.length; at++) {
    for (let i = 0; i < needle.length; i++) if (contents[at + i] !== needle[i]) continue outer;
    return true;
  }
  return false;
}

/** A name or a file name as the quoted value of a header parameter: a quote is escaped (what multer, the server of the examples, reads), a backslash is its own (it does not read it doubled), a line break is percent-encoded. */
function quoted(text: string): string {
  // (A backslash that comes before a quote, or ends the value, would be read as the escape of the quote that follows it: it is percent-encoded.)
  return text.replace(/\\(?=")|\\$/g, "%5C").replace(/"/g, "\\\"").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** The body of a multipart/form-data request, and the Content-Type that names its boundary: one no part holds (RFC 7578, 4.1). */
function multipart(parts: MultipartPart[]) {
  const encoder = new TextEncoder();
  let boundary: string;
  do {
    // (Not 'randomUUID', which a browser has only on a page served securely.)
    boundary = "typespec-" + Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } while (parts.some((part) => holds(part.contents, encoder.encode(boundary))));
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    let head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + quoted(part.name) + "\"";
    if (part.filename !== undefined) head += "; filename=\"" + quoted(part.filename) + "\"";
    head += "\r\n";
    // A media type is a header's value: one with a line break would be a second header.
    if (part.contentType !== undefined) head += "Content-Type: " + part.contentType.replace(/[\r\n]/g, " ") + "\r\n";
    chunks.push(encoder.encode(head + "\r\n"), part.contents, encoder.encode("\r\n"));
  }
  chunks.push(encoder.encode("--" + boundary + "--\r\n"));
  const body = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return { contentType: "multipart/form-data; boundary=" + boundary, body };
}
`;

export const STREAM = String.raw`
/** The events of a text/event-stream body, each as its name and data. A line ends with \n, \r or \r\n. */
async function* serverSentEvents(body: ReadableStream<Uint8Array>, limit: number): AsyncGenerator<{ event: string; data: string }, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event: string | undefined;
  let data: string[] = [];
  // The size of the event being read: one event is capped like a line.
  let pending = 0;
  // How much of the line being read has been searched for its end.
  let scanned = 0;
  try {
    for (;;) {
      let done: boolean;
      try {
        const chunk = await reader.read();
        done = chunk.done;
        buffer += done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      } catch (error) {
        // A call that is cancelled throws the abort's own error, as one that is not a stream does.
        if (error instanceof Error && error.name === "AbortError") throw error;
        throw new StreamError("the transport failed: " + (error instanceof Error ? error.message : String(error)), undefined, { cause: error });
      }
      let start = 0;
      for (;;) {
        // (A line that is still being read is searched from where the last chunk left off, not from its start: a long line in many chunks would be read over and over.)
        let end = start + scanned;
        while (end < buffer.length && buffer[end] !== "\n" && buffer[end] !== "\r") end++;
        if (end === buffer.length) {
          scanned = end - start;
          break;
        }
        // A \r at the very end may be the first half of \r\n: the next chunk says.
        if (buffer[end] === "\r" && end + 1 === buffer.length && !done) {
          scanned = end - start;
          break;
        }
        scanned = 0;
        const line = buffer.slice(start, end);
        start = buffer[end] === "\r" && buffer[end + 1] === "\n" ? end + 2 : end + 1;
        if (line === "") {
          const name = event;
          const text = data.join("\n");
          const any = data.length > 0;
          event = undefined;
          data = [];
          pending = 0;
          if (any) yield { event: name ?? "message", data: text };
        } else if (!line.startsWith(":")) {
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          let value = colon < 0 ? "" : line.slice(colon + 1);
          if (value.startsWith(" ")) value = value.slice(1);
          // An empty name is no name: the event is a message.
          if (field === "event") event = value === "" ? undefined : value;
          else if (field === "data") data.push(value);
          pending += value.length + 1;
          if (pending > limit) throw new StreamError("an event of the stream is longer than " + limit + " bytes");
        }
      }
      buffer = buffer.slice(start);
      if (buffer.length > limit) throw new StreamError("a line of the event stream is longer than " + limit + " bytes");
      // An event that never finishes is dropped.
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function* readEvents<T>(response: Response, decode: (event: string, data: string) => T, limit: number): AsyncGenerator<T, void, undefined> {
  if (!response.body) return;
  for await (const { event, data } of serverSentEvents(response.body, limit)) yield decode(event, data);
}

/** The events of a response. A generator that was never started cannot clean up after itself, so 'return()' gives the connection back first. */
function eventsOf<T>(response: Response, decode: (event: string, data: string) => T, limit: number): AsyncGenerator<T, void, undefined> {
  const events = readEvents(response, decode, limit);
  const close = events.return.bind(events);
  events.return = async (value) => {
    await discard(response);
    return close(value);
  };
  return events;
}

`;

export const STREAM_JSON = String.raw`
function eventJson<T extends z.ZodType>(event: string, data: string, schema: T): z.output<T> {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    // The SyntaxError of JSON.parse quotes the start of the data, so it is not carried as the cause.
    throw new StreamError("the data of the event " + event + " does not match the contract: it is not JSON", event);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new StreamError("the data of the event " + event + " does not match the contract: " + z.prettifyError(parsed.error), event, { cause: parsed.error });
  return parsed.data;
}
`;

export const STREAM_TEXT = String.raw`
function eventText<T extends z.ZodType>(event: string, data: string, schema: T, jsonFirst: boolean): z.output<T> {
  const read = readTextValue(data, schema, jsonFirst);
  if ("error" in read) throw new StreamError("the data of the event " + event + " does not match the contract", event, read.error instanceof z.ZodError ? { cause: read.error } : undefined);
  return read.value;
}
`;

/** The names a generated file exports: its classes, functions, constants, interfaces and types, and which of them are only types. */
export function exportsOf(code: string): { values: string[]; functions: string[]; types: string[] } {
  const values: string[] = [];
  const functions: string[] = [];
  const types: string[] = [];
  for (const [, kind, name] of code.matchAll(/^export (?:async )?(class|function\*?|const|interface|type) (\w+)/gm)) {
    (kind === "interface" || kind === "type" ? types : values).push(name);
    if (kind.startsWith("function")) functions.push(name);
  }
  return { values, functions, types };
}

/** The names of the errors the client throws, which `client.ts` exports again. */
export const errorNames = () => exportsOf(ERRORS).values;

/** `utils.ts`: the errors the client throws, and what it writes a request and reads a response with; none of it depends on the contract. */
export function utilsFile(notice: string): string {
  const chunks = [ERRORS, OPTIONS, CORE, ...Object.values(HELPERS), TEXT, TEXT_BODY, HEADERS, COOKIE, UPLOAD, UPLOAD_TYPES, MULTIPART, STREAM, STREAM_JSON, STREAM_TEXT];
  // Everything is exported: a function the contract does not need is no harm in a file of its own, and the client file imports what it calls.
  const code = chunks.join("").replace(/^(async )?function(\*?) /gm, "export $1function$2 ").replace(/^interface /gm, "export interface ");
  return `${notice}
import ky from "ky";
import type { KyInstance, Options as KyOptions } from "ky";
import { z } from "zod";
${code}`;
}
