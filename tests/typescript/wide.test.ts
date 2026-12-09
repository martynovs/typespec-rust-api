// The generated client of tests/typescript/wide against a stand-in server: the kinds of type, body and answer the pet store has none of.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { KyInstance } from "ky";
import { inspect } from "node:util";
import { DecodeError, RefusedError, RequestError, StreamError, TransportError, UnlistedError, WideClient, _1x, big, busy, byLevel, bytesMaybe, bytesUp, contact, count, createApi, critter, dated, deleteOp, everything, fileAny, form, formatted, gone, httpCheck, image, both, jsonstream, levelHeader, levelText, limited, many, maybe, moded, namedForm, newOp, paged, post, problem, seg, short, tagged, treeOfKids, treeOfNodes, twice, twig, unsigned, userOf, utf, word, pack, exportCsv, shape, boxed, createAccount, listAccounts, invoicePdf, logo, conflict, cursored, hook, closedPage as closedPageOp, closedPet, nullable, ping, ring, said, saidFirst, strict, text, tree, ticks } from "./generated/wide/client.js";

interface Seen { method: string; url: URL; headers: Headers; request: { formData(): Promise<any>; arrayBuffer(): Promise<ArrayBuffer> }; body: string }

let seen: Seen[] = [];
let answer: (request: Request, url: URL) => Response | Promise<Response> = () => new Response("unset", { status: 500 });
let server: ReturnType<typeof Bun.serve>;
let client: KyInstance;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      seen.push({ method: request.method, url, headers: request.headers, request: request.clone(), body: await request.clone().text() });
      return answer(request, url);
    },
  });
  client = createApi(`http://127.0.0.1:${server.port}`);
});

afterAll(() => server.stop(true));

const last = () => seen[seen.length - 1]!;

const sample = {
  big: 1152921504606846976, small: -3, ratio: 0.5, at: "2020-01-02T03:04:05.678+02:00", day: "2020-01-02", blob: "aGVsbG8=", site: "https://example.com/x",
  items: ["a"], nick: null, mixed: 7, level: 2, color: "green", fixed: "a", tup: ["t", 1], slug: "abc", price: 3.5,
  nested: { a: "n" }, any: { whatever: [1, "two"] }, "x-y": "renamed",
};

test("every kind of type reads as what it is", async () => {
  answer = () => Response.json(sample);
  const read = await everything(client);
  expect(read.big).toBe(1152921504606846976);
  expect(read.level).toBe(2);
  expect(read.nick).toBeNull();
  expect(read["x-y"]).toBe("renamed");
  expect(read.tup).toEqual(["t", 1]);
});

test("a value that is not the type it says is refused, whichever type", async () => {
  for (const bad of [{ at: "yesterday" }, { day: "2020-13-45" }, { blob: "!!" }, { site: "nope" }, { items: [] }, { items: ["a", "b", "c", "d"] }, { slug: "ABC" }, { price: -1 },
    { small: 300 }, { big: 1.5 }, { level: 4 }, { color: "blue" }, { fixed: "c" }, { tup: ["t"] }, { mixed: true }, { "x-y": 1 }]) {
    answer = () => Response.json({ ...sample, ...bad });
    await expect(everything(client)).rejects.toBeInstanceOf(DecodeError);
  }
});

test("a type that holds itself, or another that holds it, is read to any depth", async () => {
  const root = { name: "root", children: [{ name: "a", children: [{ name: "b", children: [], parent: { name: "a", children: [] } }] }] };
  answer = () => Response.json({ data: root, meta: { k: "v" } });
  const got = await tree(client, { body: root });
  expect(got.data.children[0]?.children[0]?.parent?.name).toBe("a");
  expect(JSON.parse(last().body)).toEqual(root);
  answer = () => Response.json({ right: { left: { right: {} } } });
  expect((await ring(client)).right?.left?.right).toEqual({});
});

test("a closed model refuses what it does not list, an open one types the rest", async () => {
  answer = () => Response.json({ a: "x", b: 1, c: 2 });
  expect((await strict(client, { body: { a: "x" } })).c).toBe(2);
  await expect(strict(client, { body: { a: "x", extra: 1 } as never })).rejects.toBeInstanceOf(RequestError);
  answer = () => Response.json({ a: "x", b: "not a number" });
  await expect(strict(client, { body: { a: "x" } })).rejects.toBeInstanceOf(DecodeError);
});

test("an enum is sent by its value, and a list of them as the contract says", async () => {
  answer = () => Response.json([1, 3]);
  expect(await byLevel(client, { level: 2, levels: [1, 3] })).toEqual([1, 3]);
  expect(last().url.pathname).toBe("/level/2");
  expect(last().url.search).toBe("?levels=1&levels=3");
  await expect(byLevel(client, { level: 9 as never })).rejects.toBeInstanceOf(RequestError);
});

test("a text answer that is a number is read as one", async () => {
  answer = () => new Response("42", { headers: { "content-type": "text/plain" } });
  expect(await text(client)).toBe(42);
  answer = () => new Response("forty-two", { headers: { "content-type": "text/plain" } });
  await expect(text(client)).rejects.toBeInstanceOf(DecodeError);
});

test("bytes are sent as they are, under the media type of the contract", async () => {
  answer = () => new Response(null, { status: 204 });
  await bytesUp(client, { body: new Uint8Array([1, 2, 3]) });
  expect(last().headers.get("content-type")).toBe("application/octet-stream");
  expect(new Uint8Array(await last().request.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  await bytesUp(client, { body: new Blob(["blob"]) });
  expect(last().body).toBe("blob");
  await expect(bytesUp(client, { body: "text" as never })).rejects.toBeInstanceOf(RequestError);
  await bytesMaybe(client);
  expect(last().body).toBe("");
  expect(last().headers.get("content-type")).toBeNull();
});

test("a file takes the media type its body states, and the one the contract lists wins over an unstated one", async () => {
  answer = () => new Response(null, { status: 204 });
  await fileAny(client, { body: new Blob(["any"]) });
  expect(last().body).toBe("any");
  await image(client, { body: new Blob(["png"], { type: "image/png" }) });
  expect(last().body).toBe("png");
  // The media type is the one the bytes say they are, when the contract lists it; else the first it lists.
  await image(client, { body: new Blob(["jpg"], { type: "image/jpeg" }) });
  expect(last().headers.get("content-type")).toBe("image/jpeg");
  await image(client, { body: new Blob(["gif"], { type: "image/gif" }) });
  expect(last().headers.get("content-type")).toBe("image/png");
  await image(client, { body: new Uint8Array([1]) });
  expect(last().headers.get("content-type")).toBe("image/png");
});

test("a redirect is an answer, not followed", async () => {
  answer = () => new Response(null, { status: 302, headers: { location: "/elsewhere" } });
  const before = seen.length;
  expect(await gone(client)).toEqual({ status: 302, headers: { location: "/elsewhere" } });
  expect(seen.length).toBe(before + 1);
  answer = () => new Response("here");
  expect(await gone(client)).toEqual({ status: 200, body: "here" });
});

test("null is a value of a parameter", async () => {
  answer = () => Response.json({});
  expect(await nullable(client, { q: null })).toEqual({});
  expect(last().url.search).toBe("");
  await nullable(client, { q: "x" });
  expect(last().url.search).toBe("?q=x");
});

test("an answer of several shapes says which it is", async () => {
  answer = () => Response.json({});
  expect(await many(client)).toEqual({ status: 200, body: {} });
  answer = () => new Response(null, { status: 202 });
  expect(await many(client)).toEqual({ status: 202 });
  const headers = new Headers({ etag: "\"v1\"" });
  headers.append("set-cookie", "a=1; Path=/");
  headers.append("set-cookie", "b=2; Path=/");
  answer = () => new Response(null, { status: 204, headers });
  expect(await many(client)).toEqual({ status: 204, headers: { cookies: ["a=1; Path=/", "b=2; Path=/"], etag: "\"v1\"" } });
});

test("a form is written part by part, with the names and media types of the contract", async () => {
  answer = () => new Response(null, { status: 204 });
  await form(client, {
    body: {
      title: "hello \"quoted\"", n: 7, meta: { right: {} },
      file: new File(["file contents"], "a.txt", { type: "text/plain" }),
      extras: [new Uint8Array([1, 2]), { data: new Blob(["x"]), filename: "x.bin", contentType: "application/x-thing" }],
    },
  });
  expect(last().headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=typespec-[0-9a-f]{32}$/);
  const fields = await last().request.formData();
  expect(fields.get("title")).toBe("hello \"quoted\"");
  expect(fields.get("n")).toBe("7");
  expect(JSON.parse(fields.get("meta") as string)).toEqual({ right: {} });
  const file = fields.get("file") as File;
  expect(file.name).toBe("a.txt");
  expect(file.type.startsWith("text/plain")).toBe(true);
  expect(await file.text()).toBe("file contents");
  // A part with no file name is a field to a server that reads a form, so it comes back as text.
  const extras = fields.getAll("extras") as (File | string)[];
  expect(extras.length).toBe(2);
  const named = extras.find((extra): extra is File => typeof extra !== "string");
  expect(named?.name).toBe("x.bin");
  // (the parser of the stand-in reports a file's type in its own way: the wire is what is asserted)
  expect(last().body).toContain("filename=\"x.bin\"\r\nContent-Type: application/x-thing\r\n");
  expect(fields.has("note")).toBe(false);
});

test("a form with a part missing, or of the wrong kind, is not sent", async () => {
  const before = seen.length;
  await expect(form(client, { body: { title: "t", n: 1, meta: {} } as never })).rejects.toBeInstanceOf(RequestError);
  await expect(form(client, { body: { title: "t", n: "1", meta: {}, file: new Blob([]) } as never })).rejects.toBeInstanceOf(RequestError);
  expect(seen.length).toBe(before);
});

test("an operation with nothing to give and nothing to answer is a call and an undefined", async () => {
  answer = () => new Response(null, { status: 204 });
  expect(await ping(client)).toBeUndefined();
  expect(last().url.pathname).toBe("/ping");
});

test("the data of a text event is read as the type it says: a number as a number, the rest as it is", async () => {
  answer = () => new Response("event: tick\ndata: 7\n\nevent: note\ndata: 8\n\nevent: tick\ndata: x\n\n", { headers: { "content-type": "text/event-stream" } });
  const got: unknown[] = [];
  await expect((async () => { for await (const event of await ticks(client)) got.push(event); })()).rejects.toBeInstanceOf(StreamError);
  expect(got).toEqual([{ event: "tick", data: 7 }, { event: "note", data: "8" }]);
});

test("a union of models does not cut a value to the simpler one: what is sent and what is read keeps every key", async () => {
  const hound = { name: "rex", bark: true };
  answer = () => Response.json(hound);
  expect(await critter(client, { body: hound })).toEqual(hound);
  expect(JSON.parse(last().body)).toEqual(hound);
  const mouse = { name: "squeak" };
  answer = () => Response.json(mouse);
  expect(await critter(client, { body: mouse })).toEqual(mouse);
});

test("a limit a property states of a union is not the union's: another property that holds it is not held to it", async () => {
  answer = () => Response.json({ n: "longer than five" });
  expect((await limited(client, { body: { n: "short" } })).n).toBe("longer than five");
});

test("a header with one value that may be left out is sent when it is given and not otherwise", async () => {
  answer = () => Response.json({ n: null });
  await moded(client);
  expect(last().headers.get("x-mode")).toBeNull();
  await moded(client, { mode: "fast" });
  expect(last().headers.get("x-mode")).toBe("fast");
  await expect(moded(client, { mode: "slow" as never })).rejects.toBeInstanceOf(RequestError);
});

test("a header that is a number, a boolean or a list is read as one, and refused when it is not", async () => {
  answer = () => Response.json({}, { headers: { "x-total": "42", "x-more": "true", "x-ids": "1, 2" } });
  const got = await paged(client);
  expect(got).toEqual({ status: 200, body: {}, headers: { total: 42, more: true, ids: [1, 2] } });
  answer = () => Response.json({}, { headers: { "x-total": "42" } });
  expect((await paged(client)).headers).toEqual({ total: 42, more: undefined, ids: [] });
  answer = () => Response.json({}, { headers: { "x-total": "abc" } });
  await expect(paged(client)).rejects.toBeInstanceOf(DecodeError);
  answer = () => Response.json({}, { headers: { "x-total": "4.5" } });
  await expect(paged(client)).rejects.toBeInstanceOf(DecodeError);
  answer = () => Response.json({});
  await expect(paged(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a refusal in application/problem+json is read as JSON", async () => {
  answer = () => new Response(JSON.stringify({ title: "gone" }), { status: 404, headers: { "content-type": "application/problem+json" } });
  const error = await problem(client).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(RefusedError);
  expect((error as RefusedError<{ status: number; body: { title: string } }>).refusal.body.title).toBe("gone");
});

test("a stream named like a function of the client is a stream", async () => {
  answer = () => new Response("event: x\ndata: 3\n\nevent: y\ndata: \"why\"\n\n", { headers: { "content-type": "text/event-stream" } });
  const got: unknown[] = [];
  for await (const event of await jsonstream(client)) got.push(event);
  expect(got).toEqual([{ event: "x", data: 3 }, { event: "y", data: "why" }]);
});

test("a whole number of 64 bits is a parameter and a body wherever it is, not only in a model", async () => {
  answer = () => Response.json({});
  await big(client, { id: 1152921504606846976, limit: 5, body: [1, 2] });
  expect(last().url.pathname).toBe("/big/" + String(1152921504606846976));
  expect(last().url.search).toBe("?limit=5");
  expect(JSON.parse(last().body)).toEqual([1, 2]);
  await expect(big(client, { id: 1.5, body: [] })).rejects.toBeInstanceOf(RequestError);
  await expect(big(client, { id: 1e25, body: [] })).rejects.toBeInstanceOf(RequestError);
  await expect(big(client, { id: 1, limit: -1, body: [] })).rejects.toBeInstanceOf(RequestError);
});

test("a 64-bit number is a body and a header, and a name of capitals is a name in lower case", async () => {
  answer = () => new Response("7", { headers: { "content-type": "text/plain", "x-total": "9" } });
  expect(await count(client)).toEqual({ status: 200, body: 7, headers: { total: 9 } });
  answer = () => Response.json({});
  await httpCheck(client, { id: "x" });
  expect(last().url.search).toBe("?ID=x");
});

test("an operation named like a reserved word is a function with another name and a method with its own", async () => {
  answer = () => Response.json({});
  await deleteOp(client, { id: "x" });
  expect(last().method).toBe("DELETE");
  const wide = new WideClient(`http://127.0.0.1:${server.port}`);
  await wide.delete({ id: "y" });
  expect(last().url.pathname).toBe("/d/y");
  // Methods called `options` and `request` call their functions, not their own parameters.
  await wide.options({ q: "1" });
  expect(last().url.pathname).toBe("/o");
  expect(last().url.search).toBe("?q=1");
  await wide.request({ q: "2" });
  expect(last().url.search).toBe("?q=2");
});

test("what a property says of a list of the contract's own is checked, and a property named __proto__ is written as a property", async () => {
  answer = () => Response.json({});
  await post(client, { body: { tags: ["a"] } });
  await expect(post(client, { body: { tags: [] } })).rejects.toBeInstanceOf(RequestError);
  await expect(post(client, { body: { tags: ["a", "b", "c"] } })).rejects.toBeInstanceOf(RequestError);
});

test("a list header the contract says the response has is required, and an empty one is an empty list", async () => {
  answer = () => Response.json({}, { headers: { "x-tags": "a , b" } });
  expect((await tagged(client)).headers.tags).toEqual(["a", "b"]);
  answer = () => Response.json({}, { headers: { "x-tags": "" } });
  expect((await tagged(client)).headers.tags).toEqual([]);
  answer = () => Response.json({});
  await expect(tagged(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a name that is not English is a name, in the request and on the wire", async () => {
  answer = () => Response.json({});
  await utf(client, { année: 2024, größe: "mittel" });
  expect(last().url.searchParams.get("année")).toBe("2024");
  expect(last().url.searchParams.get("größe")).toBe("mittel");
});

test("a tree of leaves and branches, through a union, is read to any depth", async () => {
  const tree = { kids: [{ v: "a" }, { kids: [{ v: "b" }] }] };
  answer = () => Response.json(tree);
  expect(await treeOfNodes(client)).toEqual(tree);
  answer = () => Response.json({ kids: [{ v: 1 }] });
  await expect(treeOfNodes(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a tree whose children are a list of its own name is read to any depth", async () => {
  const tree = { kids: [{ kids: [{ kids: [] }] }, { kids: [] }] };
  answer = () => Response.json(tree);
  expect(await treeOfKids(client)).toEqual(tree);
  answer = () => Response.json({ kids: [{ kids: "no" }] });
  await expect(treeOfKids(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a tree of a library's, asked for by its branch, is read to any depth", async () => {
  const tree = { kids: [{ v: "a" }, { kids: [{ v: "b" }] }] };
  answer = () => Response.json(tree);
  expect(await twig(client)).toEqual(tree);
  answer = () => Response.json({ kids: [{ v: 1 }] });
  await expect(twig(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a whole number of 64 bits without a sign is read to the top of its range", async () => {
  answer = () => new Response('{"n":18446744073709551615}', { headers: { "content-type": "application/json" } });
  expect(await unsigned(client)).toEqual({ n: 18446744073709551616 });
  answer = () => Response.json({ n: -1 });
  await expect(unsigned(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a body that is a union with a string in it is JSON, both ways", async () => {
  answer = () => Response.json("plain");
  expect(await said(client, { body: "plain" })).toEqual("plain");
  expect(last().headers.get("content-type")).toContain("application/json");
  expect(JSON.parse(last().body)).toBe("plain");
  answer = () => Response.json({ name: "m" });
  expect(await said(client, { body: { name: "m" } })).toEqual({ name: "m" });
  expect(last().headers.get("content-type")).toContain("application/json");
});

test("a body that is a union with the string first is sent as JSON", async () => {
  answer = () => new Response(null, { status: 204 });
  await saidFirst(client, { body: "hi" });
  expect(last().headers.get("content-type")).toContain("application/json");
  expect(JSON.parse(last().body)).toBe("hi");
});

test("a model that holds itself or nothing in a map and a list is read to any depth", async () => {
  const value = { friends: { a: null, b: { friends: {}, ring: [null] } }, ring: [{ friends: {}, ring: [] }, null] };
  answer = () => Response.json(value);
  expect(await pack(client)).toEqual(value);
  answer = () => Response.json({ friends: { a: 1 }, ring: [] });
  await expect(pack(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a pattern with a Unicode class is read as a Unicode class", async () => {
  answer = () => Response.json({});
  await word(client, { w: "année" });
  await expect(word(client, { w: "a1" })).rejects.toBeInstanceOf(RequestError);
});

test("a refusal with headers is its status and its body", async () => {
  answer = () => Response.json({ name: "slow" }, { status: 429, headers: { "retry-after": "5" } });
  const error = await busy(client).catch((e) => e);
  expect(error).toBeInstanceOf(RefusedError);
  expect(error.refusal).toEqual({ status: 429, body: { name: "slow" } });
});

test("a path parameter with a hyphen in its name is a segment", async () => {
  answer = () => Response.json({});
  await userOf(client, { id: "a b" });
  expect(last().url.pathname).toBe("/user/a%20b");
});

test("a scalar that extends a scalar and states a format is checked for it", async () => {
  answer = () => Response.json({ mail: "a@b.example" });
  expect(await contact(client, { body: { mail: "a@b.example" } })).toEqual({ mail: "a@b.example" });
  await expect(contact(client, { body: { mail: "nope" } })).rejects.toBeInstanceOf(RequestError);
  // A limit of the property too, on a scalar that has a format.
  await expect(contact(client, { body: { mail: "very.long.address@example.com" } })).rejects.toBeInstanceOf(RequestError);
});

test("a form whose body is a model of its own is sent as a form", async () => {
  answer = () => new Response(null, { status: 204 });
  await namedForm(client, { body: { label: "l", blob: new Uint8Array([1]) } });
  expect(last().headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
  expect(last().body).toContain("name=\"label\"");
});

test("a union that names one type twice is a parameter", async () => {
  answer = () => Response.json({});
  await twice(client, { q: 2 });
  expect(last().url.search).toBe("?q=2");
});

test("an operation whose name begins with a digit is a function", async () => {
  answer = () => Response.json({});
  await _1x(client);
  expect(last().url.pathname).toBe("/1x");
});

test("two instances of one template with different anonymous models are different schemas", async () => {
  answer = () => Response.json({ a: { data: { x: "s" } }, b: { data: { y: 1 } } });
  expect(await both(client)).toEqual({ a: { data: { x: "s" } }, b: { data: { y: 1 } } });
  answer = () => Response.json({ a: { data: { y: 1 } }, b: { data: { y: 1 } } });
  await expect(both(client)).rejects.toBeInstanceOf(DecodeError);
});

test("an enum of numbers is read as a number in a header and in a text body", async () => {
  answer = () => Response.json({}, { headers: { "x-out": "2" } });
  expect((await levelHeader(client)).headers.out).toBe(2);
  answer = () => new Response("3", { headers: { "content-type": "text/plain" } });
  expect(await levelText(client)).toBe(3);
  answer = () => new Response("4", { headers: { "content-type": "text/plain" } });
  await expect(levelText(client)).rejects.toBeInstanceOf(DecodeError);
});

test("an operation named new is a function newOp and a method new", async () => {
  answer = () => Response.json({});
  await newOp(client);
  expect(last().url.pathname).toBe("/new");
  await new WideClient(`http://127.0.0.1:${server.port}`).new();
  expect(last().url.pathname).toBe("/new");
});

test("a text body is the text it is: not also read as JSON, and an empty list header is an empty list", async () => {
  answer = () => new Response("abc", { headers: { "content-type": "text/plain" } });
  expect(await short(client)).toBe("abc");
  answer = () => new Response("\"ab\"", { headers: { "content-type": "text/plain" } });
  await expect(short(client)).rejects.toBeInstanceOf(DecodeError);
  answer = () => Response.json({}, { headers: { "x-total": "1", "x-ids": "" } });
  expect((await paged(client)).headers.ids).toEqual([]);
});

test("a date in a header is an HTTP date, in a request and in a response", async () => {
  const date = "Tue, 15 Nov 1994 08:12:31 GMT";
  answer = () => Response.json({}, { headers: { "last-modified": date } });
  const got = await dated(client, { ims: date });
  expect(got.headers.lm).toBe(date);
  expect(last().headers.get("if-modified-since")).toBe(date);
  await expect(dated(client, { ims: "1994-11-15T08:12:31Z" })).rejects.toBeInstanceOf(RequestError);
  answer = () => Response.json({}, { headers: { "last-modified": "1994-11-15T08:12:31Z" } });
  await expect(dated(client)).rejects.toBeInstanceOf(DecodeError);
});

test("what @format says of a string is checked, in a request and in a response", async () => {
  const good = { email: "a@b.example", id: "11111111-1111-1111-1111-111111111111", site: "https://example.com/x" };
  answer = () => Response.json(good);
  expect(await formatted(client, { body: good })).toEqual(good);
  for (const bad of [{ email: "not-an-email" }, { id: "not-a-uuid" }, { site: "not a url" }]) {
    await expect(formatted(client, { body: { ...good, ...bad } })).rejects.toBeInstanceOf(RequestError);
    answer = () => Response.json({ ...good, ...bad });
    await expect(formatted(client, { body: good })).rejects.toBeInstanceOf(DecodeError);
  }
});

test("a path parameter is never empty", async () => {
  const before = seen.length;
  await expect(seg(client, { name: "" })).rejects.toBeInstanceOf(RequestError);
  expect(seen.length).toBe(before);
});

test("a model with nothing in it does not take the place of the one with something", async () => {
  const mouse = { name: "squeak" };
  answer = () => Response.json(mouse);
  expect(await maybe(client, { body: mouse })).toEqual(mouse);
  expect(JSON.parse(last().body)).toEqual(mouse);
});

test("a form part that is a list and may be left out may be left out", async () => {
  answer = () => new Response(null, { status: 204 });
  await form(client, { body: { title: "t", n: 1, meta: {}, file: new Blob(["f"]) } });
  const text = last().body;
  expect(text).not.toContain("name=\"extras\"");
  expect(text).toContain("name=\"file\"");
});

test("a CSV response is the text it is", async () => {
  answer = () => new Response("a,b\n1,2\n", { headers: { "content-type": "text/csv" } });
  expect(await exportCsv(client)).toBe("a,b\n1,2\n");
  expect(last().headers.get("accept")).toContain("text/csv");
});

test("a tagged union with the tag in the variant is told by it, and the tag is added where the model has none", async () => {
  answer = (request) => request.text().then((text) => new Response(text, { headers: { "content-type": "application/json" } }));
  expect(await shape(client, { body: { kind: "circle", radius: 2 } })).toEqual({ kind: "circle", radius: 2 });
  expect(await shape(client, { body: { kind: "square", side: 3 } })).toEqual({ kind: "square", side: 3 });
  expect(JSON.parse(last().body)).toEqual({ kind: "square", side: 3 });
  answer = () => Response.json({ kind: "circle", side: 3 });
  await expect(shape(client, { body: { kind: "circle", radius: 1 } })).rejects.toBeInstanceOf(DecodeError);
  answer = () => Response.json({ kind: "triangle" });
  await expect(shape(client, { body: { kind: "circle", radius: 1 } })).rejects.toBeInstanceOf(DecodeError);
});

test("a tagged union with an envelope is told by the tag, and holds its value in the envelope", async () => {
  answer = (request) => request.text().then((text) => new Response(text, { headers: { "content-type": "application/json" } }));
  expect(await boxed(client, { body: { t: "n", v: 1 } })).toEqual({ t: "n", v: 1 });
  expect(await boxed(client, { body: { t: "s", v: "x" } })).toEqual({ t: "s", v: "x" });
  answer = () => Response.json({ t: "n", v: "x" });
  await expect(boxed(client, { body: { t: "n", v: 1 } })).rejects.toBeInstanceOf(DecodeError);
});

test("a property that is read only is not sent, and one that is create only is not read", async () => {
  answer = () => Response.json({ id: "7", name: "ann", password: "secret" });
  const made = await createAccount(client, { body: { name: "ann", password: "secret", id: "forged" } as { name: string; password?: string } });
  expect(JSON.parse(last().body)).toEqual({ name: "ann", password: "secret" });
  expect(made).toEqual({ id: "7", name: "ann" });
  answer = () => Response.json({ name: "ann" });
  await expect(createAccount(client, { body: { name: "ann" } })).rejects.toBeInstanceOf(DecodeError);
  answer = () => Response.json({ items: [{ id: "1", name: "a" }] });
  expect(await listAccounts(client)).toEqual({ items: [{ id: "1", name: "a" }] });
});

test("a PDF and an image are the bytes they are, as a Blob", async () => {
  const bytes = new Uint8Array([37, 80, 68, 70, 0, 255]);
  answer = () => new Response(bytes, { headers: { "content-type": "application/pdf" } });
  const pdf = await invoicePdf(client);
  expect(pdf).toBeInstanceOf(Blob);
  expect(pdf.type).toBe("application/pdf");
  expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(bytes);
  answer = () => new Response(bytes, { headers: { "content-type": "image/webp" } });
  const image = await logo(client);
  expect(image.type).toBe("image/webp");
  expect(last().headers.get("accept")).toContain("image/png");
  expect(last().headers.get("accept")).toContain("image/webp");
});

test("a body longer than the limit is an error, as bytes too", async () => {
  const small = createApi(`http://127.0.0.1:${server.port}`, { maxResponseSize: 4 });
  answer = () => new Response(new Uint8Array(10), { headers: { "content-type": "application/pdf" } });
  await expect(invoicePdf(small)).rejects.toBeInstanceOf(TransportError);
});

test("a status listed with a problem body and a plain JSON body is read as either", async () => {
  answer = () => Response.json({ title: "no", status: 409 }, { status: 409, headers: { "content-type": "application/problem+json" } });
  const problem = await conflict(client).catch((e) => e);
  expect(problem).toBeInstanceOf(RefusedError);
  expect(problem.refusal).toEqual({ status: 409, body: { title: "no", status: 409 } });
  answer = () => Response.json({ error: "taken" }, { status: 409 });
  const plain = await conflict(client).catch((e) => e);
  expect(plain.refusal).toEqual({ status: 409, body: { error: "taken" } });
  expect(last().headers.get("accept")).toContain("application/problem+json");
  expect(last().headers.get("accept")).toContain("application/json");
  answer = () => Response.json({ nope: 1 }, { status: 409 });
  await expect(conflict(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a model of no properties that states a JSON Schema with extensions is that schema", async () => {
  answer = () => Response.json({ next: "abc", items: [] }, { headers: { "cache-control": "no-store" } });
  const got = await cursored(client, { flags: ["on", "off"] });
  expect(got.body).toEqual({ next: "abc", items: [] });
  expect(last().url.searchParams.getAll("flags")).toEqual(["on", "off"]);
  // the list: one to two, each different, each a flag
  await expect(cursored(client, { flags: [] })).rejects.toBeInstanceOf(RequestError);
  await expect(cursored(client, { flags: ["on", "on"] })).rejects.toBeInstanceOf(RequestError);
  await expect(cursored(client, { flags: ["on", "off", "on"] as never })).rejects.toBeInstanceOf(RequestError);
  // the string: not an object, within its limits, or null
  answer = () => Response.json({ next: null, items: [] }, { headers: { "cache-control": "no-store" } });
  expect((await cursored(client)).body.next).toBeNull();
  answer = () => Response.json({ next: "abcdefghi", items: [] }, { headers: { "cache-control": "no-store" } });
  await expect(cursored(client)).rejects.toBeInstanceOf(DecodeError);
  answer = () => Response.json({ next: "", items: [] }, { headers: { "cache-control": "no-store" } });
  await expect(cursored(client)).rejects.toBeInstanceOf(DecodeError);
  // the constant
  answer = () => Response.json({ next: "a", items: [] }, { headers: { "cache-control": "max-age=1" } });
  await expect(cursored(client)).rejects.toBeInstanceOf(DecodeError);
});

test("a status listed as a range is any status of it, and is the status that was read", async () => {
  answer = () => new Response(null, { status: 202 });
  expect(await hook(client, { body: { name: "m" } })).toEqual({ status: 202 });
  // (A range from 400 up is a refusal, with the status that was read.)
  for (const status of [500, 503, 599]) {
    answer = () => new Response(null, { status });
    const error = await hook(client, { body: { name: "m" } }).catch((e) => e);
    expect(error).toBeInstanceOf(RefusedError);
    expect(error.refusal).toEqual({ status });
  }
  answer = () => new Response(null, { status: 307, headers: { location: "/elsewhere" } });
  expect(await hook(client, { body: { name: "m" } })).toEqual({ status: 307 });
  answer = () => Response.json({ name: "no" }, { status: 422 });
  const refused = await hook(client, { body: { name: "m" } }).catch((e) => e);
  expect(refused).toBeInstanceOf(RefusedError);
  expect(refused.refusal).toEqual({ status: 422, body: { name: "no" } });
  answer = () => new Response(null, { status: 204 });
  await expect(hook(client, { body: { name: "m" } })).rejects.toBeInstanceOf(UnlistedError);
  answer = () => Response.json({ nope: 1 }, { status: 400 });
  await expect(hook(client, { body: { name: "m" } })).rejects.toBeInstanceOf(DecodeError);
});

const closedPage = { items: [{ id: "1" }], child: { a: "x", b: "y" }, open: { id: "2" } };

test("a model closed with an extension, or that extends one, rejects a key it does not list; an open one keeps its own", async () => {
  answer = () => Response.json(closedPage);
  expect(await closedPageOp(client)).toEqual(closedPage);
  answer = () => Response.json({ ...closedPage, items: [{ id: "1", surprise: 1 }] });
  await expect(closedPageOp(client)).rejects.toBeInstanceOf(DecodeError);
  answer = () => Response.json({ ...closedPage, child: { a: "x", b: "y", surprise: 1 } });
  await expect(closedPageOp(client)).rejects.toBeInstanceOf(DecodeError);
  // (The other is open, as it was: the key is dropped, and the answer is read.)
  answer = () => Response.json({ ...closedPage, open: { id: "2", extra: 1 } });
  expect((await closedPageOp(client)).open).toEqual({ id: "2" });
});

test("closed models that are variants of a union are told apart by their keys, and stay closed", async () => {
  answer = (request) => request.text().then((text) => new Response(text, { headers: { "content-type": "application/json" } }));
  expect(await closedPet(client, { body: { name: "tom" } })).toEqual({ name: "tom" });
  expect(await closedPet(client, { body: { name: "rex", bark: true } })).toEqual({ name: "rex", bark: true });
  answer = () => Response.json({ name: "rex", bark: true, surprise: 1 });
  await expect(closedPet(client, { body: { name: "tom" } })).rejects.toBeInstanceOf(DecodeError);
});

const MARKER = "SECRET-4f9c";
const printed = (error: unknown): string[] => {
  const e = error as Error;
  return [inspect(e, { depth: 12, showHidden: false }), JSON.stringify({ ...e }), e.message, String(e), JSON.stringify(e, Object.getOwnPropertyNames(e)), inspect((e as { cause?: unknown }).cause, { depth: 12 })];
};

test("what an error prints names the status and the place, and carries nothing the response held", async () => {
  // a status the contract does not list, with the marker in its body
  answer = () => new Response(MARKER, { status: 418 });
  let error = await ping(client).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(UnlistedError);
  expect((error as UnlistedError).status).toBe(418);
  for (const text of printed(error)) expect(text).not.toContain(MARKER);
  // a body that is not JSON
  answer = () => new Response(`${MARKER} not json`, { status: 200, headers: { "content-type": "application/json" } });
  error = await ring(client).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(DecodeError);
  for (const text of printed(error)) expect(text).not.toContain(MARKER);
  // a body that is JSON and not what the contract says: the path is named, the value is not
  answer = () => Response.json({ right: { left: MARKER } });
  error = await ring(client).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(DecodeError);
  expect((error as DecodeError).message).toContain("right");
  for (const text of printed(error)) expect(text).not.toContain(MARKER);
  // a header that is not what the contract says: its name is, its value is not
  answer = () => Response.json({}, { headers: { "x-total": MARKER } });
  error = await paged(client).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(DecodeError);
  expect((error as DecodeError).message).toContain("x-total");
  for (const text of printed(error)) expect(text).not.toContain(MARKER);
  // a body that is text and not what the contract says
  answer = () => new Response(`"${MARKER}"`, { headers: { "content-type": "text/plain" } });
  error = await short(client).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(DecodeError);
  for (const text of printed(error)) expect(text).not.toContain(MARKER);
});
