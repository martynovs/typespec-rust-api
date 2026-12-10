# Changes

**0.7.1**
- **Breaking:** C#: the schema transformer is one class, `ContractsOpenApi` in the `cs-namespace-prefix` namespace (`Contracts` when there is none), instead of `<Service>OpenApi` for each service: an application registers all generated contracts with one call, and a contract added later needs no change of it. A generated type says itself which of its properties the transformer takes the null away from (`[ContractsOpenApi.WithoutNull("note")]`), so the class is the same file for every compile: contracts compiled together or one at a time into one directory need no registering and do not overwrite each other.

**0.7.0**
- New options `cs-output-dir`, `cs-namespace-prefix` and `cs-docs`: C# for ASP.NET Core and FastEndpoints. The types of the operations (closed models, enums of text, nullable and optional members, problem bodies) and, for each operation, its request, its results, and an endpoint base class that owns the route, the statuses and the OpenAPI description of the parameters, the body and the `x-*` extensions. See [The C# output](README.md#the-c-output). Unions of models, `@visibility`, response headers and some bodies are refused for now.

**0.6.4**
- New option `ts-utils-dir`: where `utils.ts` goes when contracts written to directories of their own share it. It is written there only, and each `client.ts` imports it by a relative path, so a project of many contracts has one copy of the errors and helpers and not one for each.

**0.6.3**
- TypeScript client: a model closed with `@extension("additionalProperties", false)`, or that extends one, is `z.strictObject`: a key it does not list is a `DecodeError`, not dropped. It was an open `z.object`. A closed model stays closed as the variant of a union.
- **Breaking:** the errors of the TypeScript client carry the status and the place, never the response. `DecodeError.body` and `UnlistedError.body` are gone (a failed test prints the error, and a body can hold a token); the message of a decode error names the field or the header and not its value, and `cause` is a zod error only (never the `SyntaxError` of `JSON.parse`, which quotes the start of the text). `RefusedError` still carries the body the contract lists for the refusal, typed.

**0.6.2**
- TypeScript client: a status the contract lists as a range (`@minValue(400) @maxValue(499) @statusCode status: int32`) is any status of it, typed `status: number`.

**0.6.1**
- TypeScript client: a `text/*` response (`text/csv`) is a `string`; a response that is bytes (`bytes`, a `File`, a string with `@format("binary")`; an image, a PDF) is a `Blob`, whichever of the listed media types the server answers with; a status listed with two JSON bodies (`application/problem+json` and `application/json`) is read as either; `@discriminated` unions are `z.discriminatedUnion` (with `envelope: "none"` the variant is the model, the tag added when it does not declare it); `@visibility` is carried: a model that holds a property that is not visible to every visibility has a schema for each (`Pet` for responses, `PetCreate`, `PetUpdate`, `PetCreateOrUpdate` for requests).
- TypeScript client: a model with no properties whose `@extension`s state a JSON Schema (`type`, `const`, `minLength`, `items` as a `$ref`, ...) is that schema, as the document inlines it. It was an object that holds nothing, which a string does not match.
- New option `skip-unsupported-operations`: with `ts-output-dir`, an operation the TypeScript writers cannot carry is left out, with a warning, instead of failing the emit.

**0.6.0**
- **Breaking:** the files are written to `rust-output-dir` (the Rust files) and `ts-output-dir` (the TypeScript ones), each its own directory, and `emitter-output-dir` is not used: a `tspconfig.yaml` that had `emitter-output-dir: "{output-dir}/rust"` writes `rust-output-dir: "{output-dir}/rust"`, and an emit with neither is refused.
- A TypeScript client: `ts-output-dir` writes `schemas.ts` (the wire types as zod 4 schemas, with their types), `client.ts` (a ky 2 client with a typed method for each operation, request and response checked against the schemas, the refusals the contract lists thrown as typed errors, files, forms and event streams), and the `utils.ts` it imports (the errors it throws, and what it writes requests and reads responses with). `rust-output-dir` says where the Rust files go; with `ts-output-dir` alone there are none. See [The TypeScript client](README.md#the-typescript-client).

**0.5.0**
- A request body can be a file (`bytes`, `File`: `Input::body` is `Bytes`) or a `multipart/form-data` form (`Input::body` is a `Form` of the operation, read with axum's `Multipart`), in the server, the client and the document (written as `@typespec/openapi3` writes it). New options `max-upload-bytes`, `max-form-field-bytes`, `max-form-parts`; a contract with a form needs axum's `multipart` feature and the `bytes` crate. See "Files and forms". `UploadFile` is now a name a model of the contract may not take.

**0.4.0**
- With `document: typespec`, the document is closer to `@typespec/openapi3`'s: a nullable field or parameter is `anyOf` of its type and `null` (not a list of types), a `uint32` (or `uint8`, `uint64`) field or parameter has its exact format and its stated limits, literals of one kind are one `enum`, an enum follows the new `enum-strategy` option, a response header is required or a list as the contract says, and a template instance that holds itself refers to its own component.
- With `document: typespec`, what utoipa cannot hold is put into the finished document as the contract states it: a keyword beside `anyOf` or a `$ref` (a `minimum`, a `default`), a type of the application's whose schema is the contract's, an annotated enum, a closed model (`unevaluatedProperties: {not: {}}`), and an empty list of parameters. On Ruex's contract the Served documents then equal the independent `@typespec/openapi3` documents, which is what its comparison gate asks.
- `schema: contract` on a type of the `type-map` that is a primitive (`Instant: String`) keeps the primitive as the Rust type and gives the document the scalar's own component, which fields of it (a list, a nullable one) refer to.
- **Breaking:** with a document, a template is one generic struct, as it is without one (`Envelope<Pet>`), and each instance has its own schema type, so the application names `Envelope<T>` once under every `document`. 0.3.0 wrote a struct for each instance under a document (`EnvelopeOfPet`). The schema of an instance is written from the contract in `derived` mode too (nullable fields as `anyOf`, literals as `enum`), where the derive wrote it before.

**0.3.0**
- `type-map` works with a document (`derived` or `typespec`): each mapped type implements `utoipa::ToSchema`, or has `inline: true` and a `PartialSchema`, or has `schema: contract` and needs no trait of utoipa at all (a type of another crate, such as the WebAuthn ones). `partial-eq: false` for a type that is not `PartialEq`.
- **Breaking:** a type of the `type-map` that is a member of an untagged union is the variant named by its type (`Limits`), where it was named by its whole path (`CrateHandLimits`).

**0.2.1**
- A body that does not decode is refused with the first of `400`, `422`, `401` the operation lists as a JSON answer; a refusal with no body or a `text/plain` one is not counted.
