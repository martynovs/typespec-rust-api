# typespec-rust-api

[![CI](https://github.com/martynovs/typespec-rust-api/actions/workflows/ci.yml/badge.svg)](https://github.com/martynovs/typespec-rust-api/actions/workflows/ci.yml)

Generate Rust, TypeScript, and C# directly from one [TypeSpec](https://typespec.io) contract. [Choose the outputs you need](#choosing-what-is-written); no intermediate OpenAPI file is required.

- **Rust:** serde wire types, an axum server, an HTTP client, an [irpc](https://docs.rs/irpc) protocol, and OpenAPI built with [utoipa](https://docs.rs/utoipa).
- **TypeScript:** a [ky](https://github.com/sindresorhus/ky) client that validates requests and responses with [Zod](https://zod.dev) schemas. See [The TypeScript client](#the-typescript-client).
- **C#:** models, request types, typed results, and endpoint base classes for ASP.NET Core with [FastEndpoints](https://fast-endpoints.com), plus OpenAPI schema and operation metadata. See [The C# output](#the-c-output).

```
main.tsp ──tsp compile──▶ types.rs    serde types, one per model, enum, union and scalar (+ utoipa schemas)
                          axum.rs     server: per operation a trait, its input and answer, the handler that reads the request, the route
                          client.rs   client: a Client over a transport you choose, typed answers and refusals, event streams  (client: true)
                          irpc.rs     the contract as an irpc protocol, served from and called through the client's Api            (irpc: true)
                          schemas.ts  the wire types as zod schemas, and their TypeScript types                                   (ts-output-dir)
                          client.ts   a ky client: a typed method per operation, event streams                                    (ts-output-dir)
                          utils.ts    the errors it throws, and what it writes requests and reads responses with                 (ts-output-dir)
                          *.cs        models, request/result types, endpoint base classes, and OpenAPI helpers                   (cs-output-dir)
```

The Rust server in particular:

- **The contract is the router.** Each operation becomes a trait with one method that returns the handler, or `None` when the node
  cannot serve it (the route is then not mounted). Implement the traits, call `mount`.
- **Requests are read once, without surprises.** Path parameters are read by position, the query in one pass over borrowed pairs, and
  a query over a bound is refused before it is parsed. A parameter the contract does not list is counted, never stored.
- **Answers are typed.** A handler returns the operation's `Answer` (a body, headers and a status the contract lists) or refuses with a
  `Refused`, which is a response of its own. A response with no named shape fails the emit rather than becoming `serde_json::Value`.
- **The document is the contract's.** `document()` returns the OpenAPI 3.2 document, checked against `@typespec/openapi3`'s own output
  from the same contract (see [`examples/pets`](examples/pets/tests/api.rs)). With `document: typespec` it follows that output more closely still (see [Known differences](#known-differences-from-typespecopenapi3)).

## Quick start

```sh
npm install --save-dev @martynovs/typespec-rust-api @typespec/compiler @typespec/http @typespec/openapi @typespec/streams @typespec/events @typespec/sse
```

Set the output directory for each language you want. The example below sets up Rust; for the other targets, see [TypeScript](#the-typescript-client) or [C#](#the-c-output).

```yaml
# tspconfig.yaml
emit:
  - "@martynovs/typespec-rust-api"
options:
  "@martynovs/typespec-rust-api":
    rust-output-dir: "{project-root}/src/generated"
```

```sh
npx tsp compile .
rustfmt --edition 2024 src/generated/types.rs src/generated/axum.rs   # the emitter leaves layout to rustfmt
```

```toml
# Cargo.toml
[dependencies]
axum = { version = "0.8", default-features = false, features = ["http1", "json", "tokio", "query", "matched-path", "multipart"] }   # "multipart" only with a form
bytes = "1"             # only with a file or a form
form_urlencoded = "1"
percent-encoding = "2"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
tokio-stream = { version = "0.1", default-features = false }
utoipa = "6"            # not with `document: none`
```

```rust
// src/lib.rs
#[path = "generated/types.rs"] pub mod types;   // `types-path` says where this is (default `crate::types`)
#[path = "generated/axum.rs"] pub mod api;
```

## Choosing what is written

| File | When | Option |
|---|---|---|
| `types.rs` | `rust-output-dir` | `document` (the utoipa schemas; `none` for none), `type-map`, `derive-eq` |
| `axum.rs` | `rust-output-dir`, by default | `server: false` leaves it out |
| `client.rs` | `rust-output-dir` and `client: true` | `client-reqwest`, `client-max-body-bytes`, `client-path` |
| `irpc.rs` | `rust-output-dir` and `irpc: true` (needs `client`) | |
| `schemas.ts`, `client.ts`, `utils.ts` | `ts-output-dir` (the last two when the contract has a service) | `ts-utils-dir` can move `utils.ts` to a shared directory |
| `<namespace>/*.cs` | `cs-output-dir` | `cs-namespace-prefix`, `cs-docs` |

Set at least one of `rust-output-dir`, `ts-output-dir`, and `cs-output-dir`. You can set more than one in the same compile; each target writes to its own directory. `emitter-output-dir` is not used by this emitter.

So `server: false` with `client: true` is a client (and with `irpc: true` an irpc client and server) with no axum in it; `server: false` alone writes the types only.
`server: false` needs `document: none` (the document is the server's), and refuses the options of the server (`reject-with`, `refusal-type`, `extension-expr`).

## What a contract becomes

Given [`examples/pets/main.tsp`](examples/pets/main.tsp), whose `get_pet` is

```tsp
@route("/pets/{id}")
@get
op get_pet(@path id: PetId, @header("x-request-id") request_id?: string): Pet | NotFound;
```

the emitter writes, in `api::petstore` (the namespace, lower-cased):

```rust
pub trait GetPet: Send + Sync {
    /// The handler of this operation, or `None` when this node cannot serve it, so the router does not mount the route.
    fn get_pet_handler(&self) -> Option<get_pet::Call>;
}

pub mod get_pet {
    pub struct Input {
        pub unknown: usize,               // query pairs the operation does not list
        pub id: String,                   // percent-decoded
        pub x_request_id: Option<String>,
    }
    pub type Answer = Pet;                // `NotFound` is a refusal, not an answer
    pub type Call = Arc<dyn Fn(Parts, Input) -> Pin<Box<dyn Future<Output = Result<Answer, Refused>> + Send>> + Send + Sync>;

    pub fn call(handler) -> Call;                        // a function of the request
    pub fn call_with_state(state: Arc<T>, handler) -> Call; // a method of a shared state: `Store::get_pet`
    pub fn mount<S: GetPet>(router: Router, api: &S) -> Router;
}
```

You implement the trait for your node and mount the contract:

```rust
impl GetPet for Shop {
    fn get_pet_handler(&self) -> Option<get_pet::Call> {
        Some(get_pet::call_with_state(self.0.clone(), Store::get_pet))   // async fn get_pet(self: Arc<Self>, Parts, get_pet::Input)
    }
}
// ... one impl per operation, then:
let app = petstore::mount(Router::new(), &shop);   // or `get_pet::mount` for one route
```

[`examples/pets`](examples/pets) is a complete server: `just serve`.

Also generated, per contract (namespace):

| | |
|---|---|
| `mount(router, &api)` | Mounts every route `api` serves. `router` is yours: start it with your layers and state. |
| `Operation` | One variant per operation, each holding its `Route { method, path, extensions }`; constants `Operation::GET_PET`, `Operation::ALL`; `AsRef<Route>`. Exhaustive `match` over the contract. |
| `document()` | The OpenAPI 3.2 `serde_json::Value`, from the same `#[utoipa::path]`s the handlers carry. |
| `ApiDoc` | The `utoipa::OpenApi` it comes from. |

Every `x-*` extension on an operation (`@extension("x-scope", "admin")`) is in its `Route::extensions` as `{ name, json }` and in the
document: the contract carries it, your server decides what it means (authorization, rate limits, ...).

## Files and forms

A request body can be a file or a form, read with axum's own extractors and under axum's own body limit.

| The contract | `Input::body` | Document |
|---|---|---|
| `@body body: bytes` (any `@header contentType`), or `@bodyRoot file: File` (or a model that extends it) | `axum::body::Bytes` (`Option<Bytes>` for `body?`) | `contentMediaType` for each media type |
| `@multipartBody body: { title: HttpPart<string>; meta: HttpPart<Meta>; doc: HttpPart<File>; photos: HttpPart<File>[]; ... }` | `Form`, a struct of the operation with a field for each part: `String`, a scalar parsed from the text, a model read as JSON, or `UploadFile`; an optional part is an `Option`, a part that is an array a `Vec` | an object schema with `encoding`, as `@typespec/openapi3` writes it |

- The media type is checked first: a body or a file part of a type the contract does not list is `415` (a file part that states no type is taken to be the contract's, as RFC 7578 allows; `*/*` and `image/*` allow any). A form is read by axum's `Multipart`, so a request that is not a form is the operation's listed refusal (`400`, `422`, `401`, as a JSON body that does not decode is), or axum's own answer when it lists none. A missing, repeated or unreadable part is the same. A body that cannot be read (too large) is axum's `413`.
- **The limit is axum's.** The body is limited by `DefaultBodyLimit` as for any axum handler: 2 MiB unless your application adds the layer. `max-upload-bytes` sets the layer on the routes of the operations that take a file or a form, which replaces the application's for them. Parts that are text or JSON are bounded by `max-form-field-bytes` and the number of parts by `max-form-parts`. A body is read into memory (up to the limit, for each request in flight), so bound the number of uploads at once (`tower`'s `ConcurrencyLimit`) too.
- `UploadFile` (in `types.rs`) holds `filename`, `content_type` and `contents: bytes::Bytes`; its `Debug` prints the length, not the bytes. The file name is the client's text: never use it as a path. A text part is read as UTF-8 whatever charset it states, and a file part is held whole, bounded only by the body's limit.
- The client has the same `Form` (and `bytes::Bytes` for a file) in `Request::body` and writes the `multipart/form-data` body itself (with its own `Content-Type`, so a `content_type` of the request is not sent), with a boundary no part holds; no feature of `reqwest` is needed.
- Not generated (the emit fails, saying why): `multipart/mixed`, a named model as the multipart body, a part with headers, a part that is a `File` with text contents, an optional form, irpc (a request is one message of at most 16 MiB there), and a file or `bytes` response. A part the contract does not list is read past.

## The client

`client: true` also writes `client.rs`: a client of the same contract, with no axum in it. It sends through a `Transport` you implement
(your HTTP client, a test double, or a router called in process); `client-reqwest: true` adds one over `reqwest` (`Reqwest`). It needs
`http`, `bytes`, `tokio-stream`, `serde_json`, `percent-encoding` and `form_urlencoded` (and `reqwest` with its `stream` feature).

```rust
let client = client::petstore::Client::new(Reqwest::default(), "http://localhost:3000");
let created = client.create_pet(create_pet::Request { body: new_pet }).await?;       // Answer { body, location, x_given_name }
match client.get_pet(get_pet::Request { id, x_request_id: None }).await {
    Err(Error::Refused(get_pet::Refusal::Status404(failure))) => { /* a refusal the contract lists, with its body */ }
    ..
}
let mut events = client.pet_events(pet_events::Request { id }).await?;                // a Stream of the contract's events
```

| Per operation (`client::<service>::<operation>`) | |
|---|---|
| `Request` | The parameters as text (the path ones, the query ones as `Option<String>` or `Vec<String>`, headers, cookies) and the body. |
| `Answer` | As on the server: one variant per success status, a struct where headers come with it, a stream (`<Events>Stream`) for server-sent events. |
| `Refusal` | One variant per error status the contract lists, with its body. `Error<Refusal>` also says the transport failed, the request could not be made, the response did not match the contract (`Decode`), or the status is not listed (`Unlisted`). |
| `request(base, &Request)`, `response(..)`, `send(&transport, base, &Request)` | The pieces: build the HTTP request (to sign or log it), read a response, or both. `Client<T>` has one method per operation that calls `send`. |

Each service also has an `Api` trait with a method per operation, which `Client<T>` implements: write against it and the transport (or irpc, below) can be swapped.
`Reqwest::default()` does not follow redirects, since a 3xx is an answer the contract may list. A stream of events is `<Events>Stream` (a `Stream` of
`Result<Event, StreamError>`); an event name the contract does not list is an `UnknownEvent` error.

What the client reads: a response body (or a line of an event stream) longer than `client-max-body-bytes` (16 MiB) is an error, not memory; events
end their lines with `\n`, `\r` or `\r\n` as the standard says, a byte order mark first is skipped, and an event with no data is not an event.
`Reqwest::default()` waits 10 s to connect and 60 s for bytes (a stream's keep-alives are bytes); there is no overall timeout, which a stream could not have, so wrap
the call in one, or give `Reqwest` a `reqwest::Client` of your own. The base address is `scheme://host[/prefix]`: a query or a fragment in it is refused.

What the client does with values: header and cookie values are bytes, read as UTF-8 (on the server too); a path parameter that is `.` or `..` is refused
(`Error::Request`), since a URL reads it as navigation whatever it is encoded as; a cookie holding `;` is refused; query and path values are percent-encoded, an array that is not
exploded is one pair with its values comma-separated. `Request`, `Refusal` and the events derive no `Clone`, since a type used only there need not have one; a `type-map` type inside a model must be `Debug`, `Clone`, `PartialEq`, `Serialize` and `Deserialize`, as the models derive them. Headers on an error
status, a second body shape of one status, and a literal non-ASCII segment of a route (which a client percent-encodes and a router matches raw) are not covered.

## The TypeScript client

```yaml
# tspconfig.yaml
emit:
  - "@martynovs/typespec-rust-api"
options:
  "@martynovs/typespec-rust-api":
    ts-output-dir: "{project-root}/web/src/api"   # schemas.ts, client.ts and utils.ts; no Rust files, as no rust-output-dir is given
    # rust-output-dir: "{project-root}/server/src/generated"   # the Rust files too, in a directory of their own
```

When only `ts-output-dir` is set, no Rust or C# is generated. To generate C# in the same compile, also set `cs-output-dir`.
With neither the emit is refused (a relative path is from the project root, and `{project-root}` and `{output-dir}` are filled in).

Targets support different contract features, and an error in one target stops the whole emit. For example, TypeScript refuses `@encode` and binary refusals. To generate Rust or C# independently of TypeScript, put `ts-output-dir` in a separate `tspconfig.yaml` and compile each configuration separately.

The generated files import [`zod`](https://zod.dev) (v4) and [`ky`](https://github.com/sindresorhus/ky) (v2), which the project installs: `npm install zod ky`.
They are plain ES modules (`erasableSyntaxOnly`-clean, strict-clean, nothing unused), written with `.js` import specifiers. They need TypeScript's `lib` of ES2022 or later
(`Error`'s `cause`) and the types of `fetch` (`Headers`, `Response`, `Blob`, `ReadableStream`, `crypto`: the DOM's, or Node's or Bun's). A request is sent as zod read it: a key
the schema does not list is not sent.

```ts
import { createApi, getPet, listPets, petEvents, isGetPetRefusal } from "./generated/client.js";
import { Pet } from "./generated/schemas.js";          // the schema; `Pet` is also the type

// The operations are functions of a ky instance, so a caller takes only what it calls, and any ky instance will do.
const api = createApi("https://pets.example.com/api");   // ky, with the address of the server (a prefix is kept)
const page = await listPets(api, { species: "dog", tag: ["good"], limit: 10 });   // a typed answer, read through zod
try {
  const pet = await getPet(api, { id: "p1" });                       // `Pet`
} catch (error) {
  if (isGetPetRefusal(error)) console.log(error.refusal.status, error.refusal.body.message);   // 404 and its `Failure`
}
for await (const event of await petEvents(api, { id: "p1" })) {       // `{ event: "changed", data: Pet } | { event: "gone", data: string }`
  if (event.event === "gone") break;                                  // leaving the loop gives the connection back
}
```

A caller that would rather hold an object has one: `PetStoreClient` has the same operations as methods, each calling the function of its operation with the ky
instance it holds (`client.api`), and implements `PetStoreApi`, so code can be written against the interface and given a fake.

```ts
const client = new PetStoreClient("https://pets.example.com/api");
const pet = await client.getPet({ id: "p1" });          // the same as getPet(client.api, { id: "p1" })
```

- **`schemas.ts`** has a `const` (the zod schema) and a `type` (`z.infer` of it) of the same name for every model, enum, union and scalar the contract declares and
  its operations name. A model that holds itself (or two that hold each other) does it through a getter, as zod 4 writes recursion.
- **`client.ts`** has `createApi(baseUrl, options)` and, per operation, a function `<op>(api, request, options)` with `<Op>Request`, `<Op>Answer` and, when it lists
  refusals, `<Op>Refusal` and `is<Op>Refusal(error)`; and per `@service` `<Service>Client` (a class that delegates to those functions) and `<Service>Api` (its interface, to program
  against and to fake). A request is checked against the contract before it is sent (a `RequestError`, and nothing on the wire); a response is read through its schema.
  It re-exports the errors and the option types, so one import serves. Operations are functions of one file, so two with one name (in one service or two) are refused.
- **`utils.ts`** has the errors the client throws (below) and what it writes requests and reads responses with: the ky instance, the path, query and
  cookie writers, the readers of JSON, text and headers, the `multipart/form-data` writer, the server-sent-events reader, and `CallOptions`, `ClientOptions`, `UploadFile`.
  It does not depend on the contract (it is the same for every one), so `client.ts` is only what the contract says and imports what it calls.
- **What an operation returns**: the body when there is one answer with no headers (`void` with no body); otherwise the answer says which it is, `{ status: 201, body, headers }`,
  one member for each status the contract lists. An event stream is an `AsyncGenerator` of `{ event, data }`; the connection stays open until it is read to its end or left
  (`break`, or `.return()`), so one that is not going to be read is to be closed with `.return()`.
- **What it throws**, all of them `ApiError`: `RequestError` (the request does not match the contract, or holds what HTTP cannot carry: a `.` path segment, a `;` in a cookie),
  `TransportError` (ky's `NetworkError`, `TimeoutError` or `ResponseSizeError`, as `cause`; a cancelled call throws the abort's own error), `RefusedError` (a status of 400 or more the contract lists, `refusal` holding its status and body only: the headers of a refusal, a `retry-after` say, are not read, and are not checked),
  `DecodeError` (a listed status whose body or header is not what the contract says; it keeps the `status`, and its message names the field or the header that does not match: never the body or the value of a header, since a failed test prints the error, and `cause` is zod's error, which names paths and expected values only), `UnlistedError` (a status the contract does not list; it has the `status` and no body) and, from a stream, `StreamError`.
  ky never throws on a status and never retries one: the contract says which are answers.
- **Options**: `createApi(baseUrl, { ky, maxResponseSize })` or `new XClient(baseUrl, { ky, maxResponseSize })` (`ky` is the instance to extend, with your hooks, headers, timeout and retry;
  `maxResponseSize` is `client-max-body-bytes`, 16 MiB by default; every body is counted as it is read, and each event of a stream by the same
  limit, where ky cannot count; a ky instance that `createApi` did not make, or that is made from one by `.extend()`, has the default), and `{ signal, headers, timeout, retry }` on each call. ky's own `timeout` of 10 s stays unless you change it (on the `ky` instance, or on a call with `timeout`, `false` for none): a large upload or a stream that is quiet for longer needs it.
  The operations work with any ky instance: they say on each call that ky is not to throw on a status.

| TypeSpec | zod / TypeScript |
|---|---|
| `string`, `boolean`, `int8` ... `uint32`, `float32`, `float64` | `z.string()`, `z.boolean()`, `z.int()` with the range, `z.int32()`, `z.uint32()`, `z.float32()`, `z.float64()` |
| `int64`, `uint64`, `integer` | a whole `number`: a JSON number is a double, so one beyond 2^53 is the nearest one (`bigint` would not be what `JSON.parse` gives) |
| `decimal`, `numeric`, `float` | `z.number()` |
| `bytes`, `url`, `utcDateTime`, `offsetDateTime`, `plainDate`, `plainTime`, `duration` | `z.base64()`, `z.url()`, `z.iso.datetime({ offset: true })`, `z.iso.date()`, `z.iso.time()`, `z.iso.duration()`: strings, checked, not turned into `Date`s |
| `@minValue`, `@maxValue`, `@minValueExclusive`, `@maxValueExclusive`, `@minLength`, `@maxLength`, `@pattern`, `@minItems`, `@maxItems`, `@format` (`uuid`, `email`, `uri`, `date-time`, `date`, `time`, `ipv4`, `ipv6`) | `.min`, `.max`, `.gt`, `.lt`, `.regex`, `z.guid()` ... on the type or on the property that states them; `@doc`, `@summary`, `@example` and `@deprecated` are JSDoc |
| `model` | `z.object` (properties of the models it extends included, in the base's order; a property with `@visibility` is left out of the schemas of the visibilities it is not visible to: a model that holds one is `Pet` for what a response carries and `PetCreate`, `PetUpdate`, `PetCreateOrUpdate` for what a request of that kind sends); `name?: T` is `.optional()`, `T \| null` is `.nullable()`; `@encodedName("application/json", ...)` is the key; `...Record<never>` is `z.strictObject`, `...Record<T>` is `.catchall(T)` |
| a model with no properties and `@extension`s that state a JSON Schema (`@extension("type", "string") @extension("maxLength", 32) model Unit32<_ = never> {}`) | that schema, where it stands, as the document inlines it: `type` (`string`, `integer`, `number`, `boolean`, `array`), `const`, `enum`, `format`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems`, `uniqueItems`, and `items` as a `$ref` to a type of the contract. It is a text for a header, a query parameter or a body, and a list for `array`. Any other keyword beside a `type` is refused |
| `model Envelope<T>` | one schema for each instance, named as the Rust types are (`EnvelopeOfPet`) |
| `enum`, a union of literals | `z.enum([...])` for text, a union of `z.literal`s for numbers; a member as a type is its literal |
| `union` | `z.union([...])` (flattened as the Rust enum is); `T \| null` is `T.nullable()`. A `@discriminated` union is `z.discriminatedUnion`: with `envelope: "none"` the variant is the model itself (the tag is added to a model that does not declare it), otherwise `{ <tag>: name, <envelope>: value }` |
| `T[]`, `Record<T>`, `[A, B]`, `{}` | `z.array`, `z.record(z.string(), T)`, `z.tuple`, `z.record(z.string(), z.unknown())` |
| `@path` / `@query` / `@header` / `@cookie` | typed properties of `<Op>Request`, named as the contract's property is, camelCased; sent under the wire name. An array query parameter is `a=1&a=2` when exploded and `a=1,2` when not; a header that can only be one text (`content-type: "multipart/form-data"`) is sent, not asked for |
| `@body` | `body`, sent as JSON (`body?` is left out when absent); a `bytes` or `File` body is a `Blob`, `Uint8Array` or `ArrayBuffer`; a `multipart/form-data` body is an object of its parts (`UploadFile` for a file: bytes, a `Blob`/`File`, or `{ data, filename?, contentType? }`) |
| `200..399` / `4xx..5xx` response | an answer / a `RefusedError`; a `text/*` body (`text/plain`, `text/csv`) is a `string`, and one of numbers and booleans is read as such; a body that is bytes (`bytes`, a `File`, a string with `@format("binary")`: an image, a PDF) is a `Blob` of the type the server said, whichever of the listed types; a status listed with two JSON bodies (`application/problem+json` and `application/json`) is read as either; a 3xx is an answer (redirects are not followed when the contract lists one); a range of statuses (`@minValue(400) @maxValue(499) @statusCode status: int32`) is any status of it, checked after the single ones, and its `status` is the number that was read; a header is a `string`, `string \| undefined` when optional, `string[]` when a list |
| `SSEStream<Events>` | `AsyncGenerator<Events>`, each event decoded and checked by the type of the variant that its name says |

It refuses what it cannot write faithfully, with a diagnostic that names it, as the Rust files do: `@encode`, a schema that holds itself with no
model's property between (`model Ids is Ids[]`: zod reads a list or a union where it is written, before the name it holds exists; a tree through a list or a union of the contract's, `model Tree { kids: Kids }` and
`model Kids is Tree[]`, or `model Branch { kids: Node[] }` and `union Node { Leaf, Branch }`, is written from the list or the union and works), a request body that is neither JSON, bytes nor a form (`text/plain`), a response that is not JSON (`+json` too), text, bytes or an event stream (XML), a refusal with a binary body, a parameter
or a response header that is not text, a number, a boolean, an enum or a list of them, an event of a union with no name, the default response (`@defaultResponse`), a range of statuses that holds answers and refusals both (`@minValue(300) @maxValue(499)`), an empty model standing for a string or a list (`model NoStore {}`), an untyped response (as `untyped-responses` says), and two operations,
types or streams that would take one name. An operation named like a reserved word (`delete`, `new`) is the function `deleteOp` and the method `delete`; one cannot be named `api`, or like a function of `utils.ts` (`send`, `validate`, `segment`, ...). With a cookie, the
`Cookie` header is the runtime's to send: a browser drops it.

A date in a header (`utcDateTime`, `offsetDateTime`) is an HTTP date, `Tue, 15 Nov 1994 08:12:31 GMT`, as TypeSpec's `rfc7231` says (and so is a header with `@encode("rfc7231")`):
a string checked as such, not an ISO 8601 one, which a query parameter and a body still are. A pattern JavaScript cannot read (`(?i)`, as the Rust `regex` crate does) is refused, and one is read as JavaScript reads it without the `u` flag (`\p{L}` is not a class).
On a browser a listed redirect cannot be read (`fetch` hides it), so use it on Node, Bun or Deno. The other bodies of an operation that streams are bounded where they are read.

Some things are approximate, by what the wire holds. A header that is a list is the values of one header line cut at its commas (a value with a comma in it is cut too). An event's size is
counted in characters, against `client-max-body-bytes`. A union of models is read as the first variant that takes the value, the ones with the most required properties first, and keeps
the keys that variant does not list. A model with `@discriminator` is its own properties only, as in the Rust types: a response typed as the base loses what a subtype has more.
`@format("uuid")` is `z.guid()`: any 8-4-4-4-12 hex text, not only RFC 9562's versions.

## The C# output

`cs-output-dir` writes C# for ASP.NET Core with [FastEndpoints](https://fast-endpoints.com): the types of the operations, and for each operation the request, the results it may answer with, and the endpoint base class that owns the route and the statuses. The application's endpoint inherits the base class and gives what the contract does not say (who may call it, the handler), so a change of the contract that the endpoint does not follow does not build.

```yaml
# tspconfig.yaml
emit:
  - "@martynovs/typespec-rust-api"
options:
  "@martynovs/typespec-rust-api":
    cs-output-dir: "{project-root}/src/Generated"
    cs-namespace-prefix: "MyApp.Contracts"
```

Run `npx tsp compile .` after installing the emitter and TypeSpec dependencies from [Quick start](#quick-start). This configuration generates only C#. The integration tests use .NET 10 and FastEndpoints 8.2.0.

Implement each endpoint by extending its generated base class and overriding `ConfigureAccess()` and `AnswerAsync()`. If your application exposes an OpenAPI document, register the generated transformers once:

```csharp
builder.Services.AddOpenApi(MyApp.Contracts.ContractsOpenApi.Configure);
```

If you customize `CreateSchemaReferenceId`, set it before calling `ContractsOpenApi.Configure` so the generated code can keep `Optional<T>` out of the OpenAPI components. The generated namespace `<cs-namespace-prefix>.Utils` (or `Contracts.Utils` without a prefix) is reserved: a contract type cannot use that fully qualified name.

When serializing a DTO directly with `System.Text.Json`, use a separate options instance for reference tracking across `Optional<T>` properties:

```csharp
var serializerOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web)
{
    ReferenceHandler = ReferenceHandler.IgnoreCycles,
};
MyApp.Contracts.Utils.Optional<object>.ConfigureReferenceTracking(serializerOptions);
var json = JsonSerializer.Serialize(dto, serializerOptions);
```

Do not install this modifier on ASP.NET Core's shared HTTP JSON options: generated responses and the built-in OpenAPI generator both use them. The modifier preserves tracking through ordinary object and collection properties, not through converters that start their own serializer call (including generated union converters).

Contracts can be compiled together (an entry file that imports them all) or one at a time into one directory: a type that is written twice is written the same, and the registry is the same file each time. One file for each type, `<namespace>/<Name>.cs`; a type that several contracts share (a namespace outside the `@service` one) keeps its own namespace and is written, the same, by each contract that uses it.

| Contract | C# |
|---|---|
| a model | `public sealed partial class`: `required` `init` members with `[JsonPropertyName]`; a model closed with `@extension("additionalProperties", false)` (or `...Record<never>`) is `[JsonUnmappedMemberHandling(Disallow)]`; `@minLength`, `@maxLength`, `@pattern`, `@minValue`, `@maxValue`, `@minItems`, `@maxItems` are the attributes of `System.ComponentModel.DataAnnotations` that ASP.NET Core writes into its document |
| `name: T \| null`, `name?: T` | `T?`; a required nullable field is written as `null`, and an optional non-nullable field with no value is left out |
| `name?: T \| null` | `Optional<T?>` from the generated `.Utils` namespace. `default` omits the field; `new(null)` sends JSON `null`; `new(value)` sends the value. Use `if (body.Name.TryGetValue(out var name))` to handle a supplied field, including `null`. No decorator is needed; OpenAPI describes the optional nullable wire field, not the C# wrapper. |
| an enum, a union of string literals | an `enum` with `[JsonStringEnumMemberName]` and a converter that refuses a number and a value it does not list |
| `T[]`, `Record<T>` | `IReadOnlyList<T>`, `IReadOnlyDictionary<string, T>` |
| a union of models | a sum type: an abstract record with a nested record for each variant, and a converter. A `@discriminated` union is read by its tag (envelope `none`, or `{tag, value}`); another is read as the one variant a value fits (a member a closed model does not list, mismatched literals and quoted numbers in numeric fields do not match; an open model accepts and ignores an unknown member, and its OpenAPI case stays open; a value that fits none or more than one is refused; a plain `string`, number or `boolean` takes the literals, enums and date-like scalars beside it, so `"a" | "b" | string` is a `string`, and two plain numbers such as `int32 | int64` take the same values and are refused). This does not change numeric coercion for standalone models. OpenAPI shows the wire cases as `oneOf`, with references for recursive edges. A union property, array item, or dictionary value accepts JSON `null` only if that use explicitly allows it |
| `@visibility` | a class for each visibility the model is used under: `Pet` for what a response holds, `PetCreate`, `PetUpdate`, `PetCreateOrUpdate` for requests |
| a scalar that extends nothing, with `@extension`s | the JSON Schema they state: `oneOf` of text formats is `string`, `oneOf` of types of the contract (with a `discriminator` and its `mapping`) a sum type, `allOf` a class that holds the properties of every part, `oneOf` of objects written in place a sum type told apart by their `const` property |
| an operation | `<Op>Request` (what FastEndpoints binds: `[RouteParam]`, `[QueryParam]`, `[FromHeader]`, `[FromBody]`; operations with no request members use `FastEndpoints.EmptyRequest`), `<Op>Result` (one variant for each status, a range of statuses and a binary answer too, and one for each media type when a status lists a body for each; `StatusCode`, `ToHttpResult()`), `<Op>EndpointBase` (the route, the OpenAPI description of its parameters, body, statuses and `x-*` extensions, `ConfigureAccess()`, `AnswerAsync()`, `SendAnswerAsync()`). The variant of a status has a member for each response header (a header with one fixed text is sent by the result itself, and is not one), and a `text/*` body is a `string`. |
| the program | `ContractsOpenApi.Configure(options)` in the `cs-namespace-prefix` namespace (`Contracts` when there is none): one schema transformer for every generated type, to register once with the application's `OpenApiOptions`; a type says itself which of its properties it takes the null from, with `[ContractsOpenApi.WithoutNull("name")]` |

`cs-namespace-prefix` (dot-separated C# names, none a keyword) is put before the namespace of a contract's own types. `cs-docs: false` leaves the descriptions of the contract out of the documentation comments. A template instance is named by its arguments (`PageOfFoo`; `BoxOfFooOrNull` for a union written in place), an argument from another namespace than the template's says it (`BoxOfAloneACommonItem`), and only an argument that is a model written in place (`Anon` and a hash of its shape), or a name past 120 characters, has a hash.

The limits of the contract (`@maxLength`, `@minValue`, `@pattern`, ...) are written as DataAnnotations attributes and as the schemas of the document. FastEndpoints validates with FluentValidation and does not enforce DataAnnotations, so the application checks them itself where it wants them checked.

A required literal request header is not a request DTO member. The endpoint checks for exactly one matching value before calling `AnswerAsync`; by default it sends a bodyless `400` on a mismatch. `Content-Type` is parsed: media tokens are case-insensitive, declared parameters must match, and additional legal parameters are accepted. Text literals use an ordinal comparison; numbers use JSON numeric syntax, and boolean literals take `true` or `false` case-insensitively. Override `OnInvalidFixedHeaderAsync` to send the contract's own bad-request result. OpenAPI describes the literal as a required header with a single allowed value, or as the request-body media type for `Content-Type`.

The endpoint also rejects, before `AnswerAsync`, a request that lacks a required query parameter or header (`OnMissingParameterAsync`), and one whose enum-typed or single-literal query parameter or header holds a value the contract does not list (`OnInvalidParameterAsync`, and `OnInvalidBodyAsync` for a body that does not match its literal; a value that does not parse as the type of a number, boolean or list parameter at all is answered by FastEndpoints itself, with its own `400`, before the endpoint; an enum parameter is bound as text, `<Name>Text`, because FastEndpoints binds an enum by the name of its member). Both are virtual and answer a bare `400`, unless the contract's `400` has a body: then they are abstract (as is `OnInvalidFixedHeaderAsync`) and the application sends the contract's answer with `SendAnswerAsync`.

A path parameter that is text with the format `uuid` is constrained in the generated route as `{id:guid}`, as an ASP.NET Core route is usually written (the document keeps `{id}`). A segment that ASP.NET Core does not read as a GUID does not match the route: the endpoint, its filters and its hooks do not run, and the request is a `404` unless another route matches it. The `guid` constraint reads the compact (`N`), braced and parenthesised forms of a GUID as well as the dashed one, and the endpoint receives the text that was sent; an application that wants only the dashed form checks it in the handler.

Discriminated bodies use JSON even when their payloads are scalars; explicitly declaring a non-JSON media type is refused. `@bodyRoot` bodies exclude the applicable HTTP metadata, and implicit PATCH optionality follows TypeSpec, leaving the fields of collection items required. A binary response must use a content type and body-bearing status allowed by the contract. The handler supplies any declared range headers; the generated result does not negotiate HTTP byte ranges. Repeated `Set-Cookie` values are sent as separate fields.

For both successes and refusals, media variants carry their own body and headers. OpenAPI lists the body under its media type and combines headers at the status level, since the document cannot tie a response header to one media type. A header is required there only when every form requires it. A nullable JSON result sends the JSON literal `null`. Ranged results reject statuses outside the range and those covered by a more specific variant; OpenAPI uses `nXX` for a full class and individual status keys for partial ranges.

Not generated yet, each refused with a diagnostic (and, with `skip-unsupported-operations`, left out with a warning that names the operation): a model that types the keys it does not list (`...Record<T>`), numeric enums, durations, cookies, files and forms, streams of events, and response headers that are dates, and lists that are not sent as repeated keys (`#{ explode: true }`).

## irpc

`irpc: true` (with `client`) also writes `irpc.rs`: each service as an [irpc](https://docs.rs/irpc) protocol, for the client and the server of it.
One generated file has both sides; the HTTP client's `Api` trait is what they share.

| | |
|---|---|
| `Protocol` | A call for each operation, answered with the `Answer` or how the call failed (`Failure`, a serializable `Error`). A stream is a server-streaming call: `Frame`s `Open`, then `Event`s and `Fault`s, then `End`. |
| `Remote(irpc::Client<Protocol>)` | **The client side.** It implements `Api`, as `Client<T>` (over HTTP) does, so the call sites do not change. |
| `handler(api)` | What a remote listener takes (`irpc::noq::listen`, iroh's). A request that does not decode (a `NaN` serializes as `null`) fails its own call and not the connection: with irpc's default handler it would close the connection and with it the other callers' calls and streams. |
| `serve(api, messages)`, `spawn(api)` | **The server side.** They answer the calls with any `Api`: an HTTP client (a proxy), in-process handlers, a test double. `spawn` does it on a task and returns the in-process `irpc::Client`. |

```rust
// The server: implement `Api` once (or put an HTTP client behind it), serve it over QUIC.
tokio::spawn(irpc::noq::listen::<irpc_api::petstore::Protocol>(endpoint, irpc_api::petstore::handler(Arc::new(my_pets))));   // or iroh's

// The client: the same `Api` as over HTTP.
let pets = irpc_api::petstore::Remote(irpc::Client::noq(client_endpoint, server_address));
let created = pets.create_pet(create_pet::Request { body: new_pet }).await?;
let mut events = pets.pet_events(pet_events::Request { id }).await?;                    // a Stream, as over HTTP

// Code written against the trait does not know which it has:
async fn adopt(api: &impl client::petstore::Api) { .. }
```

What to know:

- **The wire.** The types of a contract are written for JSON (untagged unions, absent fields), which the binary format of a remote irpc call (postcard)
  cannot carry. Requests and replies are `Wire<T>`: the value itself in process, the JSON of the contract between processes, so everything the HTTP
  client carries crosses unchanged. A body of a failure that has one (an unlisted status, a response that did not decode) is carried as hexadecimal text.
- **Limits.** irpc limits a message to 16 MiB: a request over it is an error of the call, a reply over it is a `Transport` error that does not say why.
  A float crosses as JSON; give `serde_json` its `float_roundtrip` feature or its last digit may change.
- **Streams.** The call returns once the other side has taken it, as over HTTP, not at the first event. What goes wrong in a stream keeps its kind
  (`UnknownEvent`, `Decode`), a stream cut off before its end is an error, and dropping the stream lets the serving side go. A stream with other answers
  or response headers is not in the protocol (the emit says so).
- **The server is not the axum server.** `serve` takes an `Api` (a request in, an `Answer` or `Refusal` out), not the handler traits of `axum.rs`; there is no
  bridge from one to the other, so serving the same logic over HTTP and irpc means implementing both (or `Api` over an HTTP client).
- **Versions.** Both sides need the same contract. A call is told by its place in `Protocol`, and the places are the operations by id, so adding an operation moves the
  ones after it; each call also carries its operation's id, which the server checks, so a client and a server of different contracts fail the call (`Request`: the
  caller's contract is not this server's) instead of answering another operation. Regenerate and deploy both sides together.
- **Connections.** noq allows 100 concurrent streams on a connection (its default): 100 held, unread streams make the next call wait. A server that went away is found out after the QUIC idle timeout, about 30 s.
- **Needs** `irpc` (features `derive`, `rpc`; `noq_endpoint_setup` for localhost QUIC in tests), `tokio` (features `rt`, `macros`, `sync`), `tokio-stream`, and `serde_json`.
  `client-path` (default `crate::client`) is where `client.rs` is. Tested over localhost QUIC (noq); iroh uses the same protocol.

## Several contracts

One compile writes one set of files with one set of options, for every `@service` it finds. To write a web API one way and an irpc API another, give each its
own project directory (a `main.tsp` and a `tspconfig.yaml`), as [`examples/split`](examples/split) does:

```
contracts/
  common/main.tsp          @service namespace Shop.Common   the models both share
  common/tspconfig.yaml    server: false                     -> generated/common/types.rs
  web/main.tsp             @service namespace Shop.Web       import "../common/main.tsp"
  web/tspconfig.yaml       document: none, type-map          -> types.rs, axum.rs   (a `type-map` also works with a document: see its row)
  rpc/main.tsp             @service namespace Shop.Rpc       import "../common/main.tsp"
  rpc/tspconfig.yaml       server: false, client, irpc       -> types.rs, client.rs, irpc.rs
```

```yaml
# rpc/tspconfig.yaml
emit: ["@martynovs/typespec-rust-api"]
output-dir: "{project-root}/../generated"
options:
  "@martynovs/typespec-rust-api":
    rust-output-dir: "{output-dir}/rpc"
    server: false                       # no axum in this one
    client: true
    irpc: true
    client-path: crate::rpc::client     # where the generated files sit in your crate
    types-path: crate::rpc::types
    type-map:                           # the models `common` wrote: named, not written again
      Item: crate::common::types::Item
      NewItem: crate::common::types::NewItem
```

```sh
tsp compile contracts/common && tsp compile contracts/web && tsp compile contracts/rpc
```

```rust
// src/lib.rs: the generated files are modules of your crate
#[path = "../generated/common"] pub mod common { pub mod types; }
#[path = "../generated/web"]    pub mod web    { pub mod types; #[path = "axum.rs"] pub mod api; }
#[path = "../generated/rpc"]    pub mod rpc    { pub mod types; pub mod client; #[path = "irpc.rs"] pub mod irpc_api; }
```

Without the `common` project each contract writes its own `Item` (two types of one shape in two modules), which is fine when they share nothing. `type-map` with a document (`derived` or `typespec`) needs
`utoipa::ToSchema` on the types it names (their schema is the application's, and a derive writes it), and they must derive `Debug`, `Clone`, `PartialEq`, `Serialize` and `Deserialize`, as the generated ones do. An `@service` with no
operations (`common`) writes the types its namespace declares. The `rpc` service implements the client's `Api` and is served with `irpc_api::shop_rpc::spawn`; the
`web` service implements the axum handler traits; both answer with the same `common::types::Item`.

## Constants

What the contract states is also a value Rust can read. Nothing is checked for you: whether to validate, and what a refusal looks like, is
your application's.

| Where | Constants |
|---|---|
| a model or scalar `Pet` | `Pet::DESCRIPTION` (`@doc`), `Pet::SUMMARY` (`@summary`), `Pet::EXAMPLE` (the first `@example`, as JSON text) |
| a field `age` of `Pet` | `Pet::AGE_DESCRIPTION`, `AGE_SUMMARY`, `AGE_EXAMPLE`, `AGE_MINIMUM`, `AGE_MAXIMUM`, `AGE_MIN_LENGTH`, `AGE_MAX_LENGTH`, `AGE_PATTERN` (each when stated) |
| a constrained scalar `PetId` | `PetId::MIN_LENGTH`, `MAX_LENGTH`, `PATTERN`, `MINIMUM`, `MAXIMUM` |
| an enum `Species` and its members | `Species::DESCRIPTION`; per member `Species::DOG_DESCRIPTION`, `DOG_SUMMARY` |
| a union `PetEvent` and its named variants, a container (`model X is Record<T>`) | the same: `PetEvent::DESCRIPTION`, `PetEvent::CHANGED_DESCRIPTION`; the `@events` enum of an operation's stream has them too (`petstore::PetEvent::GONE_DESCRIPTION`) |
| an operation `list_pets` | `list_pets::SUMMARY`, `list_pets::DESCRIPTION`; per parameter `list_pets::LIMIT_MAXIMUM`, `LIMIT_DESCRIPTION`, ... |

A bound has the Rust type of what it bounds (`LIMIT_MAXIMUM: u32`); a length is a `usize`; text is a `&'static str`.

## How TypeSpec maps

| TypeSpec | Rust |
|---|---|
| `model` | `struct` (`#[serde(rename = ...)]`, snake_case fields, `r#` for keywords); `name?: T` is `Option<T>` that is absent, never `null`; `name?: T \| null` is `Option<Option<T>>`, `None` for absent and `Some(None)` for `null`; `...Record<never>` closes a model (`#[serde(deny_unknown_fields)]`: a property it does not list is refused); `extends` copies the base's fields into the struct (the document lists them flat, where `@typespec/openapi3` writes `allOf`) |
| `model Envelope<T>` | one generic `struct Envelope<T>` and each instance `Envelope<Vec<Held>>`, with a document or without (the template's parameters are the types of its fields: `T`, `T[]`, `Record<T>`, or are not used by one; an instance whose argument may be `null`, a template that extends another, uses a parameter in a union or takes a value (`Refused<401>`) is a struct of its own for each instance, `EnvelopeOfArrayOfHeld`; so is the later of two instances that are one Rust type, `Envelope<string>` and `Envelope<utcDateTime>`). A generic struct derives no schema: with a document each instance has a small type in `types.rs` (`EnvelopeOfHeldSchema`) that says the schema, under the name the instance has as a struct of its own, and it is written in place where the instance is used, as `@typespec/openapi3` writes it |
| `enum` | string: `enum` with `rename`; numeric: `#[repr(i64)] enum` with the contract's numbers, `wire()` |
| `union` | `#[serde(untagged)] enum`; `T \| null` is `Option<T>`; a union that is a variant of another is flattened into it (`union B { A, int32 }` has the variants of `A` and `int32`), so no enum holds an enum (a named union of string literals is a string enum of its own, and a variant of a union that also has other types, or the same literals spread into one that has only literals); a union nothing names (`string \| int32`) is one too, numbered (`Anon3`); the document inlines it for a property and refers to it as a component everywhere else. A property typed as a string literal (`kind: "cat"`, or `"a" \| "b"`, with or without `?` and `\| null`) accepts only those values, so an untagged union of models picks its variant by it; a named union of string literals and `null` is a string enum in an `Option`. Numeric and boolean literals (`kind: 1`) are not checked |
| `decimal`, `decimal128` | `Decimal`, a newtype over `serde_json::Number` written as a JSON number (exact with serde_json's `arbitrary_precision` feature; a float without it); a component `Decimal` of the document |
| `scalar X extends string` | `struct X(pub String)`, so the document keeps the name |
| `T[]`, `Record<T>` | `Vec<T>`, `BTreeMap<String, T>` (a named `model X is Record<T>` is a newtype) |
| `int8` ... `uint64`, `float32/64` | `i8` ... `u64`, `f32/f64` (`format` kept: `uint32` stays `uint32` in the document) |
| `@minValue`, `@maxValue`, `@minLength`, `@maxLength`, `@pattern`, `@example`, `@doc`, `@summary` | in the document, and as [constants](#constants) |
| `@cookie` | an `Option<String>` of `Input`: the first cookie of that name in the request's `Cookie` headers, without quotes (an array is refused: a cookie holds one value) |
| `@path` / `@query` / `@header` | `Input` fields: `String` for a path parameter, `Option<String>` for the others, required ones included (whether one is missing is for the application to say); `Vec<String>` for an array: a query with `explode: true` is one pair per value, without it one comma-separated pair; a header array is every value of the header, comma-split |
| `@body` | `Input::body`, decoded as JSON (`Option<T>` for `body?`, absent when empty). The request must say it is JSON (`415` otherwise; see `require-json-content-type`). A body that does not decode is refused with the first of `400`, `422`, `401` the operation lists as a JSON answer, or with axum's own rejection when it lists none: a refusal with no body or a `text/plain` one declares no JSON answer, so it is not counted |
| `200..=399` response | a variant of `Answer`, with a struct for the headers it sets (`Option<String>` for an optional one, sent only when there is a value; a value HTTP cannot carry is answered `500`) |
| `4xx` / `5xx` response | documented, and a handler's `Err(Refused)`; never an `Answer` |
| `SSEStream<Events>` (`@typespec/sse`) | `Events`, a stream of axum `Event`s; the `@events` union becomes an enum with `From<_> for Event` |
| `@extension("x-*", v)` | `Route::extensions` and the document |

For a Rust `PATCH`, declare an explicit `@body` model with fields such as `name?: string | null`. The generated client and axum handler use `Option<Option<String>>`: `None` omits the field, `Some(None)` sends JSON `null`, and `Some(Some(value))` sends the new value. The handler decides how to apply the update.

Parameters are strings on purpose: parsing `"12"` into a number, and what to do when it is not one, is the handler's, and the contract
cannot say how a refusal looks. (`Input` is where a typed layer goes.)

## Names

A type has the name it has in the contract. Two different types of one name in different namespaces are two Rust types: the first keeps the name, the next
takes its namespace's name in front (`Shop.Item` is `Item`, `Depot.Item` is `DepotItem`). Two with one shape (a model each service declares for
itself) are one type.

## Several services

Each `@service` namespace is a Rust module of its own, with its own `mount`, `Operation` and `document()`. A route two services both declare is
written once, in the first, and only when they declare the same operation (the same name, tags, parameters, body and answers): the
second's `mount` and `Operation` leave it to the first, and its document lists it from there. Mount services that have a route of one
shape under different parameter names (`/pets/{id}` and `/pets/{petId}`) on routers of their own: one router refuses both.

## Options

| Option | Default | |
|---|---|---|
| `types-path` | `crate::types` | Rust path of the module that holds `types.rs`, from the crate (`crate::...`): `super::` and `self::` are refused, the modules sit at different depths. |
| `refusal-type` | one defined in `axum.rs` | Rust path of your own `Refused` (`IntoResponse`). The generated one wraps a `Response` and is `From<StatusCode>`. |
| `reject-with` | none | Rust path of `fn(StatusCode, &'static str) -> Refused` (or your `refusal-type`), which makes the refusal of a request that cannot be read: a body that does not decode, a body nested past `max-json-depth`, a query over a bound, a path parameter that is not UTF-8 (all with the first of `400`, `422`, `401` the operation lists as a JSON answer, else `400`) and a body that is not JSON (`415`). A body that does not decode on an operation that lists none of those statuses (a refusal with no body or a `text/plain` one does not count), and a body that cannot be read (too large, say), keep axum's own answer, with or without `reject-with`. Without it each of the others is a `text/plain` answer. |
| `derive-eq` | `false` | `true` adds `Eq` to every struct, container and union whose parts are all `Eq`: a type with a float (`float32`, `float64`) is left at `PartialEq`, and so is one made of such a type or of a type of the `type-map` whose entry does not say `eq: true` (`String` and the integers need no word). |
| `max-query-bytes` | `4096` | A longer query string is refused (see `reject-with`: `400` unless the operation lists another) before it is parsed. |
| `max-query-pairs` | `64` | So are more `&`-separated pairs. |
| `max-upload-bytes` | none (axum's `DefaultBodyLimit`) | The limit of a body on the routes that take a file or a form, set as axum's `DefaultBodyLimit` on each route. |
| `max-form-field-bytes` | `65536` | The longest part of a form that is text or JSON (a file part is bounded by the body's limit): `413` beyond it. |
| `max-form-parts` | `128` | The most parts a form may have: more is refused as a form that is not one. |
| `max-json-depth` | `32` (at most `128`) | A JSON body that nests deeper (`{` and `[` outside strings) is refused (see `reject-with`) before it is parsed. |
| `document` | `derived` | `derived`: the document is what utoipa's derives write. `typespec`: schemas written by hand to follow `@typespec/openapi3` more closely (enums as `oneOf` per member when `enum-strategy: annotated`, `format: uint8`, ...). `none`: no document: no `ApiDoc`, no `document()`, no `ToSchema`, no `#[utoipa::path]`, and the generated code does not use utoipa, so it is not a dependency. |
| `enum-strategy` | `default` | With `document: typespec`, how an enum is written, as `@typespec/openapi3`'s option of the name: `default`, one `enum` of its values; `annotated`, a `oneOf` of `const` members with their `@summary` as `title` and their doc as `description` (OpenAPI 3.1). utoipa holds no `const`, so an annotated enum is put into the finished document as it is, and the schema of the type itself stays a plain `enum`. |
| `rust-output-dir` | none | Where the Rust files go. Without it, Rust-only options are refused. |
| `cs-output-dir` | none | Where the C# files go. See [The C# output](#the-c-output). |
| `cs-namespace-prefix` | none | A dot-separated C# namespace prefix for service types. Requires `cs-output-dir`. |
| `cs-docs` | `true` | Set to `false` to omit contract prose from generated C# documentation comments. Requires `cs-output-dir`. |
| `skip-unsupported-operations` | `false` | With `ts-output-dir` or `cs-output-dir`: an operation the TypeScript or the C# writers cannot carry is left out, with a warning that names it and says why, instead of failing the emit (so one export or webhook does not block the rest of a contract). The types a left-out C# operation had begun are not written in that compile. The TypeScript and C# emitters do not reconcile old output files. For releases, emit all current inputs into a fresh staging directory, validate that tree, and replace only the generated-only tree you own. Compiling over old output can leave a skipped or removed C# endpoint in the build. |
| `ts-utils-dir` | beside `client.ts` | Where `utils.ts` (the errors and helpers every client imports: the same file for every contract) goes, so that contracts written to directories of their own share one: each `client.ts` imports it by a relative path (`../shared/utils.js`), and only this directory has the file. Needs `ts-output-dir`; use the same directory, and one version of the emitter, for every contract. |
| `ts-output-dir` | none | Where `schemas.ts`, `client.ts` and `utils.ts` go: setting it writes them (see [The TypeScript client](#the-typescript-client)). `client-max-body-bytes` and `untyped-responses` apply to it too. |
| `server` | `true` | `false` leaves out `axum.rs`: see [Choosing what is written](#choosing-what-is-written). |
| `client` | `false` | Also write `client.rs`: see [The client](#the-client). |
| `irpc` | `false` | With `client`: also write `irpc.rs`, the contract as an irpc protocol: see [irpc](#irpc). |
| `client-path` | `crate::client` | Where `client.rs` is, for `irpc.rs`. |
| `client-max-body-bytes` | `16777216` | With `client`: the most of a response body (or of one line of an event stream) it reads; more is an error. |
| `client-reqwest` | `false` | With `client`: a `Reqwest` transport in `client.rs`. |
| `type-map` | none | Types the application writes itself: a map from the contract's name (`Bounds`, or `Shop::Wire::Bounds`, the namespace in front with `::` (an option's name cannot hold a dot), when more than one namespace has a type of that name: a bare name that is ambiguous is an error) to a Rust path (`crate::wire::Bounds`), or to `{ path, eq, partial-eq, inline, schema }`. The emitter writes no type for it and every reference names the path. For a model, an enum or a scalar (`Instant: String`; a mapped scalar is taken to be `Display`, and a scalar that extends it is `Eq` as its entry says, with no `Hash`); not a union, which is flattened, and not a template. With a document (`derived` or `typespec`) each must implement `utoipa::ToSchema` (and `PartialSchema`; a derive writes both): the emitter writes no schema for it, so what the document says of it is the application's, and the document matches `@typespec/openapi3` only as far as the application's schema does. The document names a schema by the type's Rust name (so a mapped type may not share a name with a type the emitter writes, which is refused, and `#[schema(as = ..)]` is not followed), and a type of another crate cannot implement `ToSchema` for you: give the entry `inline: true` when the type has a `PartialSchema` (utoipa gives one to `uuid::Uuid` and the `chrono` and `time` types with its features: the schema is then written in place, in a field and in a body, with no component). `inline` is for a field (in a model, a list or optional) and for a required parameter; a body, an answer, an optional or list parameter, a field with a constraint or example, and a scalar over it are refused, since utoipa asks `ToSchema` of them (a list or a map of it, `model Tokens is Token[]`, is not: its schema is written by hand). A type of another crate that has neither (`webauthn_rs_proto::CreationChallengeResponse`) takes `schema: contract`: the document is written from the contract's model, enum or scalar of that name, by a type of `types.rs` that implements what utoipa asks, so the type needs no trait of utoipa, and it is a field, a list, a body, an answer or a parameter, required or not. `partial-eq: false` says the type is not `PartialEq` (these usually are not), and no type that holds it derives it either. With `schema: contract` (and `inline: true`), a scalar that extends such a type is refused, and with `schema: contract` so is an event that holds one; a list or a map of one (`model Tokens is Token[]`) works, and its schema is written by hand. Or wrap it in a type of your own (`#[serde(transparent)]`) and map that. A path that names no component (a primitive, `String`, a `std` type, a generic type) is written in place from its own `PartialSchema`, which it must implement (utoipa does for the primitives, `String`, `Vec`, maps, `Option` and `Box`; not for `IpAddr`, `Duration` or a `PathBuf`: wrap those); any other path is a component and needs `ToSchema`. A mapped model in an untagged union is the variant named by its type (`Limits`), not its path. With `document: none` no utoipa is used. An optional field of a mapped type is a plain `Option` of it. A name no type of the contract has is an error. |
| `extension-expr` | none | Extensions of an operation the application reads at compile time: an extension's name (`x-guard`) to `{ macro, type, const, accessor, required }`. Each operation that states it gets `pub const <const>: <type> = <macro>!(<its JSON>);` in its module, and `Operation` a `const fn <accessor>(&self)` returning a reference to it (`Option<&'static T>`, or `&'static T` when `required`: an operation without it fails the emit). The macro is yours: it matches the JSON as tokens (`"none"`, `{"scope": "read"}`), and a value it does not accept stops your build at that token. `Route::extensions` still carries the raw JSON. |
| `require-json-content-type` | `true` | A JSON body is read only from a request whose `Content-Type` is `application/json` or `+json` (else `415`), as axum's `Json` does. |
| `untyped-responses` | `forbid` | `allow` types a response with no named shape as `serde_json::Value` instead of failing the emit. |

## What it refuses to generate

The emit fails with a diagnostic naming the type or operation, for what it cannot do faithfully:

- a response with no named shape (`untyped-responses: forbid`), and a `text/plain` body that is not a string, a number, a boolean or a scalar;
- a path parameter that is not a whole segment (`/files/{name}.json`: axum's router, `matchit`, has no parameters followed by text in a segment), or a parameter whose field collides with a generated one (`body`, `unknown`);
- a response media type other than JSON, `text/plain` or SSE, and a response without a numeric status;
- a request body that is not JSON, a file (`bytes`, `File`) or `multipart/form-data` (`text/plain`, `x-www-form-urlencoded`, XML), and the multipart cases listed under "Files and forms";
- a path parameter written with an operator (`{+path}`, `{;id}`, `{id*}`: only a plain `{name}` segment is read), a field or parameter name with no ASCII letter or digit, two response headers that become one field;
- an `@events` union whose event has no named shape, or is `text/plain` but not a string, number, boolean or scalar;
- a contract with no `@service`, and a type named `Value` or `Object`;
- `@encode` (it changes how a value is written without changing its type, which the Rust type would not follow) and `@visibility` (a model with one shape for reading and another for writing needs a struct for each, and one struct serves every operation);
- a model with properties and `...Record<T>`;
- a type named like something `types.rs` uses (`Option`, `Result`, `Vec`, `String`, `Box`, `Some`, `Ok`, ...);
- a union that includes itself, however far down;
- two operations of one name or on one route (`@sharedRoute`), an operation named like a crate the generated code uses (`std`, `axum`, ...) or `operation`, and one named with a single letter;
- a numeric enum with a member that is not a whole number;
- `@info` entries the document cannot hold.

## Known differences from @typespec/openapi3

The document is built by utoipa from the generated types, so it is not byte-for-byte `@typespec/openapi3`'s. `document: typespec` closes most of the
gap and was checked on a 241-schema contract; these remain:

- A `extends` model lists its inherited fields flat, where `@typespec/openapi3` writes `allOf`.
- A plain `enum` is a `oneOf` per member under `document: typespec` (as `enum-strategy: annotated` writes it), whatever the strategy of the other emitter.
- `utcDateTime`, `plainDate`, `bytes` and the like are strings without a `format` or `contentEncoding`.
- Only the first `@example` of a type is written.
- A map whose values may be `null` and are a named type (`Record<Pet \| null>`) holds a `NullablePet`, a component of its own.
- A model keeps the properties it lists and drops any other when it reads a value (so an empty model writes back `{}`), where the schema leaves a model open.
- A union that mixes string literals with other types (`"latest" | int32`) takes any string; a property typed as the literals alone is checked.
- A value repeated among the literals of a union or enum (`("a" | "b") | ("b" | "c")`) is one value.
- A body that nests too deep gets `400` before the `Content-Type` is looked at.
- A recursive union of structs is read by trying its variants one after another, which can cost time that doubles with each level of nesting for a body that does not fit; `max-json-depth` bounds it. Give the structs a literal property to tell them apart and the wrong variant fails at once.
- serde reads a JSON array as the fields of a struct in order, and the generated handler does not refuse one; an untagged union tries its variants in order (lists first), so the first to take a value is the one.
- Under `document: derived` a property typed as a string literal is documented as a plain string, while the type holds it to the literal; `typespec` writes the literal.
- `unknown` (any JSON) is documented as an object, though the handler takes any value.
- A property typed as one member of an enum (`Color.red`) is the enum: any member is accepted.
- Two responses with one status and media (two error bodies) are documented by the first; `anyOf` is not written.
- An `@tag` on an interface or namespace and an `@operationId` are followed; a name is `Container_operation` for an operation in an interface or a namespace of its own.
- Parameter defaults and the schemas of response headers (always a string) are not written.
- `@useAuth`, `@server` and security schemes are not carried into the document; `@tag` and `#deprecated` are.

## Rust limitations

The Rust server target is axum: `Parts` and the handler traits are plain `http`, but `run` and `mount` are specific to axum. The Rust emitter does not treat `@discriminator` specially.

## Development

```sh
bun install
just test       # build, regenerate examples/pets, run its tests (needs rustfmt and cargo)
just typescript # the TypeScript client of the pet store and of a wide contract: type-checked (strict) and run against stand-in servers; what it refuses
just typescript-server # the same clients against the real servers of examples/pets and examples/forms, which also reads the forms and files they write (needs cargo)
just csharp     # check the generated C#, then test HTTP and OpenAPI against FastEndpoints (needs .NET 10)
just probes     # compile tests/probes: contracts that must be emitted and built, or refused with a named diagnostic
just check      # fail when the committed generated files are not what the emitter writes
just webauthn   # the real webauthn-rs-proto types as the bodies and answers of a generated server (needs the crate from crates.io)
just serve      # run the example
```

`examples/pets/generated` is committed so a change to the emitter shows what it does to the output.

## Changes

See [CHANGELOG.md](CHANGELOG.md).

## License

Licensed under either of [Apache License 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.
