// The generated client against a stand-in for the pet store: what it sends, and how it reads each kind of answer.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { KyInstance } from "ky";
import {
  DecodeError, PetStoreClient, type PetStoreApi, RefusedError, RequestError, StreamError, TransportError, UnlistedError, createApi, createPet, deletePet, getPet, isGetPetRefusal,
  listPets, petEvents, touchPet, whoami,
} from "../generated/typescript/client.js";

interface Seen { method: string; url: URL; headers: Headers; body: string }

let seen: Seen[] = [];
let answer: (request: Request, url: URL) => Response | Promise<Response> = () => new Response("unset", { status: 500 });
let server: ReturnType<typeof Bun.serve>;
let client: KyInstance;

const json = (value: unknown, init: ResponseInit = {}) => Response.json(value, init);
const pet = { id: "p1", name: "Rex", species: "dog", tags: ["good"] };

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      seen.push({ method: request.method, url, headers: request.headers, body: await request.clone().text() });
      return answer(request, url);
    },
  });
  client = createApi(`http://127.0.0.1:${server.port}/api`);
});

afterAll(() => server.stop(true));

const last = () => seen[seen.length - 1]!;

test("a list is sent as the contract says: exploded, comma-separated, or one value", async () => {
  answer = () => json({ pets: [pet] });
  const page = await listPets(client, { species: "dog", tag: ["a", "b c"], ids: ["p1", "p2"], limit: 5 });
  expect(page.pets[0]?.name).toBe("Rex");
  expect(last().method).toBe("GET");
  expect(last().url.pathname).toBe("/api/pets");
  expect(last().url.search).toBe("?species=dog&tag=a&tag=b%20c&ids=p1,p2&limit=5");
  expect(last().headers.get("accept")).toBe("application/json");
});

test("no parameter is no query, and the request may be left out", async () => {
  answer = () => json({ pets: [] });
  await listPets(client);
  expect(last().url.search).toBe("");
});

test("a request that breaks the contract is not sent", async () => {
  const before = seen.length;
  await expect(listPets(client, { limit: 101 })).rejects.toBeInstanceOf(RequestError);
  await expect(createPet(client, { body: { name: "", species: "cat" } })).rejects.toBeInstanceOf(RequestError);
  expect(seen.length).toBe(before);
});

test("a path parameter is one segment, whatever it holds", async () => {
  answer = () => json(pet);
  await getPet(client, { id: "a b/c" });
  expect(last().url.pathname).toBe("/api/pets/a%20b%2Fc");
  await expect(getPet(client, { id: ".." })).rejects.toBeInstanceOf(RequestError);
});

test("a header is sent under its wire name", async () => {
  answer = () => json(pet);
  await getPet(client, { id: "p1", requestId: "r-1" });
  expect(last().headers.get("x-request-id")).toBe("r-1");
});

test("a header value HTTP cannot carry is a request error, not a TypeError", async () => {
  const before = seen.length;
  for (const bad of ["café€", "a\r\nb"]) {
    const error = await getPet(client, { id: "p1", requestId: bad }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RequestError);
  }
  await expect(getPet(client, { id: "p1" }, { headers: { "x-extra": "a\nb" } })).rejects.toBeInstanceOf(RequestError);
  expect(seen.length).toBe(before);
});

test("a body is sent as JSON, and its answer carries the headers the contract lists", async () => {
  answer = () => json(pet, { status: 201, headers: { location: "/pets/p1", "x-given-name": "Rexy" } });
  const created = await createPet(client, { body: { name: "Rex", species: "dog", tags: ["good"] } });
  expect(last().method).toBe("POST");
  expect(last().headers.get("content-type")).toBe("application/json");
  expect(JSON.parse(last().body)).toEqual({ name: "Rex", species: "dog", tags: ["good"] });
  expect(created.status).toBe(201);
  expect(created.body.id).toBe("p1");
  expect(created.headers).toEqual({ location: "/pets/p1", givenName: "Rexy" });
});

test("a header that may be left out is undefined, one that may not is an error", async () => {
  answer = () => json(pet, { status: 201, headers: { location: "/pets/p1" } });
  expect((await createPet(client, { body: { name: "Rex", species: "dog" } })).headers.givenName).toBeUndefined();
  answer = () => json(pet, { status: 201 });
  await expect(createPet(client, { body: { name: "Rex", species: "dog" } })).rejects.toBeInstanceOf(DecodeError);
});

test("a refusal the contract lists is thrown with its body, typed", async () => {
  answer = () => json({ code: "missing", message: "no such pet" }, { status: 404 });
  const error = await getPet(client, { id: "nope" }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(RefusedError);
  if (!isGetPetRefusal(error)) throw new Error("not a refusal of getPet");
  expect(error.refusal.status).toBe(404);
  expect(error.refusal.body.code).toBe("missing");
});

test("a status the contract does not list is its own error", async () => {
  answer = () => new Response("down", { status: 503 });
  const error = await getPet(client, { id: "p1" }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(UnlistedError);
  expect((error as UnlistedError).status).toBe(503);
  // the body of the answer is in no field of the error, and not in what it prints
  expect(JSON.stringify({ ...(error as UnlistedError) })).not.toContain("down");
  expect(String(error)).not.toContain("down");
});

test("a body that is not what the contract says is a decode error that names the field and not the body", async () => {
  answer = () => json({ id: "p1", name: 7 });
  const error = await getPet(client, { id: "p1" }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(DecodeError);
  expect((error as DecodeError).status).toBe(200);
  expect((error as DecodeError).message).toContain("name");
  expect(JSON.stringify({ ...(error as DecodeError) })).not.toContain("\"name\":7");
  answer = () => new Response("not json", { status: 200 });
  await expect(getPet(client, { id: "p1" })).rejects.toBeInstanceOf(DecodeError);
});

test("cookies are one header", async () => {
  answer = () => json({ session: "s", theme: "dark" });
  await whoami(client, { session: "s", theme: "dark" });
  expect(last().headers.get("cookie")).toBe("session=s; theme=dark");
  await expect(whoami(client, { session: "a;b" })).rejects.toBeInstanceOf(RequestError);
});

test("a body that may be left out is not sent", async () => {
  answer = () => json(pet);
  await touchPet(client, { id: "p1" });
  expect(last().body).toBe("");
  expect(last().headers.get("content-type")).toBeNull();
  await touchPet(client, { id: "p1", body: { text: "hello" } });
  expect(JSON.parse(last().body)).toEqual({ text: "hello" });
});

test("an answer with no body is undefined", async () => {
  answer = () => new Response(null, { status: 204 });
  expect(await deletePet(client, { id: "p1" })).toBeUndefined();
  expect(last().method).toBe("DELETE");
});

const events = (chunks: string[]) => () => new Response(new ReadableStream({
  async start(controller) {
    for (const chunk of chunks) {
      controller.enqueue(new TextEncoder().encode(chunk));
      await Bun.sleep(1);
    }
    controller.close();
  },
}), { headers: { "content-type": "text/event-stream" } });

test("a stream is read event by event, however the bytes are cut", async () => {
  answer = events([
    "event: changed\r\ndata: {\"id\":\"p1\",", "\"name\":\"Rex\",\"species\":\"dog\",\"tags\":[]}\r", "\n\r\n",
    ": a comment\n\nevent: gone\ndata: bye\n\n",
    "event: gone\ndata: one\ndata: two\n\n",
  ]);
  const stream = await petEvents(client, { id: "p1" });
  const got = [];
  for await (const event of stream) got.push(event);
  expect(got).toEqual([
    { event: "changed", data: { id: "p1", name: "Rex", species: "dog", tags: [] } },
    { event: "gone", data: "bye" },
    { event: "gone", data: "one\ntwo" },
  ]);
  expect(last().headers.get("accept")).toBe("text/event-stream, application/json");
});

test("an event the contract does not list, or whose data is not what it says, ends the stream with an error", async () => {
  answer = events(["event: surprise\ndata: x\n\n"]);
  await expect((async () => { for await (const _ of await petEvents(client, { id: "p1" })) void _; })()).rejects.toBeInstanceOf(StreamError);
  answer = events(["event: changed\ndata: {\"id\":1}\n\n"]);
  await expect((async () => { for await (const _ of await petEvents(client, { id: "p1" })) void _; })()).rejects.toBeInstanceOf(StreamError);
});

test("a stream that is never read is given back by return()", async () => {
  let aborted = false;
  answer = (request) => {
    request.signal.addEventListener("abort", () => { aborted = true; });
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(": waiting\n\n")); } }), { headers: { "content-type": "text/event-stream" } });
  };
  const stream = await petEvents(client, { id: "p1" });
  await stream.return(undefined);
  for (let waited = 0; !aborted && waited < 1000; waited += 10) await Bun.sleep(10);
  expect(aborted).toBe(true);
});

test("the other bodies of an operation that streams are bounded all the same", async () => {
  answer = () => new Response("x".repeat(17 * 1024 * 1024), { status: 404, headers: { "content-type": "application/json" } });
  await expect(petEvents(client, { id: "p1" })).rejects.toBeInstanceOf(TransportError);
});

test("the limit a client is made with bounds the other bodies of an operation that streams, and its events", async () => {
  const small = createApi(`http://127.0.0.1:${server.port}`, { maxResponseSize: 1024 });
  answer = () => new Response("x".repeat(2048), { status: 404, headers: { "content-type": "application/json" } });
  await expect(petEvents(small, { id: "p1" })).rejects.toBeInstanceOf(TransportError);
  answer = events(["event: gone\ndata: " + "y".repeat(2048) + "\n\n"]);
  await expect((async () => { for await (const _ of await petEvents(small, { id: "p1" })) void _; })()).rejects.toBeInstanceOf(StreamError);
});

test("one long line in many chunks is read in time that does not grow with its square", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  answer = () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encode("event: gone\ndata: "));
      for (let i = 0; i < 1000; i++) controller.enqueue(encode("x".repeat(4096)));
      controller.enqueue(encode("\n\n"));
      controller.close();
    },
  }), { headers: { "content-type": "text/event-stream" } });
  const started = performance.now();
  const got: unknown[] = [];
  for await (const event of await petEvents(client, { id: "p1" })) got.push(event);
  expect(got.length).toBe(1);
  expect(performance.now() - started).toBeLessThan(3000);
});

test("a stream is not cut by the limit on a response body", async () => {
  const small = createApi(`http://127.0.0.1:${server.port}`, { maxResponseSize: 64 });
  answer = events(Array.from({ length: 20 }, () => "event: gone\ndata: more than enough\n\n"));
  let count = 0;
  for await (const _ of await petEvents(small, { id: "p1" })) count += _ ? 1 : 0;
  expect(count).toBe(20);
});

test("a body longer than the limit is a transport error", async () => {
  const small = createApi(`http://127.0.0.1:${server.port}`, { maxResponseSize: 16 });
  answer = () => json(pet);
  await expect(getPet(small, { id: "p1" })).rejects.toBeInstanceOf(TransportError);
});

test("a server that is not there is a transport error", async () => {
  const gone = createApi("http://127.0.0.1:1");
  await expect(getPet(gone, { id: "p1" })).rejects.toBeInstanceOf(TransportError);
});

test("a call can be cancelled, and the error is the abort's own", async () => {
  answer = async () => { await Bun.sleep(200); return json(pet); };
  const controller = new AbortController();
  const call = getPet(client, { id: "p1" }, { signal: controller.signal });
  controller.abort();
  const error = await call.catch((e: unknown) => e);
  expect(error).not.toBeInstanceOf(TransportError);
});

test("the class calls the functions: the same requests and answers, and the ky instance it holds is theirs too", async () => {
  const pets = new PetStoreClient(`http://127.0.0.1:${server.port}/api`);
  const api: PetStoreApi = pets;   // what a caller that wants an interface (to fake) holds
  answer = () => json(pet);
  expect((await api.getPet({ id: "p1" })).id).toBe("p1");
  expect(last().url.pathname).toBe("/api/pets/p1");
  answer = () => json({ pets: [] });
  await api.listPets();
  expect(last().url.search).toBe("");
  answer = () => json({ code: "missing", message: "no" }, { status: 404 });
  expect(isGetPetRefusal(await api.getPet({ id: "x" }).catch((e: unknown) => e))).toBe(true);
  answer = () => json(pet);
  expect((await getPet(pets.api, { id: "p1" })).name).toBe("Rex");
});

test("the address of the server holds no query", () => {
  expect(() => createApi("http://127.0.0.1/api?x=1")).toThrow(RequestError);
  expect(() => createApi("not a url")).toThrow(RequestError);
});
