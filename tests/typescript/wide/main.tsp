import "@typespec/http";
import "@typespec/openapi";
import "@typespec/events";
import "@typespec/streams";
import "@typespec/sse";
import "./lib.tsp";

using Http;
using Events;
using OpenAPI;
using SSE;

/** Everything the TypeScript writers have to carry that the pet store does not. */
@service(#{ title: "Wide" })
namespace Wide;

enum Level { low: 1, mid: 2, high: 3 }
enum Color { red, green }

scalar Money extends decimal;
@minValue(0) scalar Price extends Money;
@pattern("^[a-z]+$") scalar Slug extends string;

model Tree {
  name: string;
  children: Tree[];
  parent?: Tree;
}

model Left { right?: Right }
model Right { left?: Left }

model Envelope<T> {
  data: T;
  meta?: Record<string>;
}

model Everything {
  big: int64;
  small: int8;
  ratio: float64;
  at: utcDateTime;
  day: plainDate;
  blob: bytes;
  site: url;
  @minItems(1) @maxItems(3) items: string[];
  nick: string | null;
  mixed: string | int32;
  level: Level;
  color: Color;
  fixed: "a" | "b";
  tup: [string, int32];
  slug: Slug;
  price: Price;
  nested: { a: string; b?: int32 };
  any: {};
  @encodedName("application/json", "x-y") renamed: string;
}

model Strict {
  a: string;
  ...Record<never>;
}

model Open {
  a: string;
  ...Record<int32>;
}

@route("/everything") @get op everything(): Everything;
@route("/tree") @post op tree(@body tree: Tree): Envelope<Tree>;
@route("/ring") @get op ring(): Left;
@route("/strict") @post op strict(@body body: Strict): Open;
@route("/level/{level}") @get op byLevel(@path level: Level, @query(#{ explode: true }) levels?: Level[]): Level[];
@route("/text") @get op text(): { @header("content-type") ct: "text/plain"; @body body: int32 };
@route("/bytes") @put op bytesUp(@header contentType: "application/octet-stream", @body body: bytes): { @statusCode _: 204 };
@route("/bytes-maybe") @put op bytesMaybe(@header contentType: "application/octet-stream", @body body?: bytes): { @statusCode _: 204 };
@route("/gone") @get op gone(): { @statusCode _: 302; @header location: string } | { @statusCode _: 200; @body body: string };
@route("/null") @get op nullable(@query q?: string | null): Left | null;
@route("/many") @get op many(): { @statusCode _: 200; @body body: Left } | { @statusCode _: 202 } | { @statusCode _: 204; @header("set-cookie") cookies: string[]; @header etag?: string };

@route("/form") @post op form(@header contentType: "multipart/form-data", @multipartBody body: {
  title: HttpPart<string>;
  count: HttpPart<int32, #{ name: "n" }>;
  meta: HttpPart<Left>;
  file: HttpPart<File>;
  extras?: HttpPart<bytes>[];
  note?: HttpPart<string>;
}): { @statusCode _: 204 };

model ImageFile extends File<"image/png" | "image/jpeg"> {}
@route("/file") @post op fileAny(@bodyRoot file: File): { @statusCode _: 204 };
@route("/image") @put op image(@bodyRoot image: ImageFile): { @statusCode _: 204 };

@route("/ping") @get op ping(): { @statusCode _: 204 };

/** Two models of one name, the second with more: a value of the second must not be read as the first, which would cut what it has more. */
model Mouse { name: string }
model Hound { name: string; bark: boolean }
union Critter { small: Mouse, big: Hound }
@route("/critter") @post op critter(@body body: Critter): Critter;

/** Whole numbers of 64 bits in a path, a query and a body that no model holds, and a path parameter that may be empty. */
@route("/big/{id}") @post op big(@path id: int64, @query limit?: uint64, @body body: int64[]): Left;
@route("/seg/{name}") @get op seg(@path name: string): Left;

/** Operations named like reserved words, and like the parameters of the methods of the class. */
@route("/d/{id}") @delete op delete(@path id: string): Left;
@route("/o") @get op options(@query q?: string): Left;
@route("/r") @get op request(@query q?: string): Left;

/** A text body that is text: its quotes, if it has them, are its own. */
@route("/short") @get op short(): { @header("content-type") ct: "text/plain"; @body @maxLength(3) body: string };

/** A model that no operation uses and that the client cannot write is left out, and does not fail the rest. */
model Unused { @visibility(Lifecycle.Read) id: string }

/** Names of a language that is not English are names. */
@route("/utf") @get op utf(@query année?: int32, @query größe?: string): Left;

/** A tree of leaves and branches, a branch holding a list of the union: it says so through the branch's property. */
model Leaf { v: string }
model Branch { kids: Node[] }
union Node { leaf: Leaf, branch: Branch }
@route("/tree-of-nodes") @get op treeOfNodes(): Node;

/** A tree whose children are a list of its own name: the cycle is written from the list. */
model Tree2 { kids: Kids2 }
model Kids2 is Tree2[];
@route("/tree-of-kids") @get op treeOfKids(): Tree2;

/** A tree of a library's, asked for by its branch: the union that the branch holds is written first, and the branch after. */
@route("/twig") @get op twig(): Lib.Twig;

/** A body that is a union with a string in it is listed as JSON and text, and is JSON (the string is a JSON string). */
union Said { m: Mouse, s: string }
@route("/said") @post op said(@body body: Said): Said;

/** The same with the string first: the media are listed in that order, and the body is JSON all the same. */
union Said2 { string, Mouse }
@route("/said2") @post op saidFirst(@body body: Said2): { @statusCode _: 204 };

/** A model that holds itself, or nothing, in a map: TypeScript has to work out the type of the getter. */
model Pack { friends: Record<Pack | null>; ring: (Pack | null)[] }
@route("/pack") @get op pack(): Pack;

/** A pattern with a Unicode class is read as one. */
@pattern("^\\p{L}+$") scalar Word extends string;
@route("/word") @get op word(@query w: Word): Left;

/** A refusal with a header:the header is not given to the caller, and is not read. */
model Throttled { @statusCode _: 429; @header("retry-after") retryAfter: int32; @header("x-meta") meta: Mouse; @body body: Mouse }
@route("/busy") @get op busy(): Left | Throttled;

/** A whole number of 64 bits without a sign goes to 2^64, past what a signed one does. */
model Unsigned { n: uint64 }
@route("/unsigned") @get op unsigned(): Unsigned;

/** A path parameter whose name has a hyphen. */
@route("/user/{user-id}") @get op userOf(@path("user-id") id: string): Left;

/** A scalar of the contract that extends another and states its own format. */
scalar Plain extends string;
@format("email") scalar Mail extends Plain;
model Contact { @maxLength(12) mail: Mail }

/** A form whose body is a model of its own: it is taken apart, and has no schema. */
model Named { label: HttpPart<string>; blob: HttpPart<bytes>; }
@route("/named-form") @post op namedForm(@header contentType: "multipart/form-data", @multipartBody body: Named): { @statusCode _: 204 };
@route("/contact") @post op contact(@body body: Contact): Contact;

/** A union that names one type twice is text all the same. */
union Twice { x: Level, y: Level, z: int32 }
@route("/twice") @get op twice(@query q?: Twice): Left;

/** A list header the response must have, and an operation whose name begins with a digit. */
@route("/tagged") @get op tagged(): { @header("x-tags") tags: string[]; @body body: Left };
@route("/1x") @get op `1x`(): Left;

/** Two instances of one template that differ only in an anonymous model they are given are two schemas. */
model Wrap<T> { data: T }
model Both { a: Wrap<{ x: string }>; b: Wrap<{ y: int32 }> }
@route("/both") @get op both(): Both;

/** A number enum is read as the number it is sent as, wherever it is text: a header, a text body. */
@route("/level-header") @get op levelHeader(): { @header("x-out") out: Level; @body body: Left };
@route("/level-text") @get op levelText(): { @header("content-type") ct: "text/plain"; @body body: Level };

/** A list of its own with a limit a property states, a property named like the prototype, and an operation named `new`. */
model Tags is string[];
model Post {
  @minItems(1) @maxItems(2) tags: Tags;
  `__proto__`?: string;
}
@route("/post") @post op post(@body body: Post): Left;
@route("/new") @get op new(): Left;

/** A date in a header is an HTTP date, as HTTP writes it. */
@route("/dated") @get op dated(@header("if-modified-since") ims?: utcDateTime): { @header("last-modified") lm: utcDateTime; @body body: Left };

/** What `@format` says of a string is checked. */
model Formatted {
  @format("email") email: string;
  @format("uuid") id: string;
  @format("uri") site: string;
}
@route("/formatted") @post op formatted(@body body: Formatted): Formatted;

/** A 64-bit whole number as a body and as a header, and a name that begins with capitals. */
@route("/count") @get op count(): { @header("x-total") total: int64; @body body: int64 };
@route("/check") @get op HTTPCheck(@query ID?: string, @query uuid?: string): Left;

/** A model with nothing in it takes any object, so it is the last of the variants. */
model Nothing {}
union Maybe { empty: Nothing, mouse: Mouse }
@route("/maybe") @post op maybe(@body body: Maybe): Maybe;

/** A union that two models hold, one with a limit of its own: the limit is the property's, not the union's. */
union MaybeName { string, null }
model Limited { @maxLength(5) n: MaybeName }
model Free { n: MaybeName }
@route("/limited") @post op limited(@body body: Limited): Free;

/** Headers that are not text: a number, a boolean, a list of numbers. */
@route("/paged") @get op paged(): {
  @header("x-total") total: int32;
  @header("x-more") more?: boolean;
  @header("x-ids") ids?: int32[];
  @body body: Left;
};

model Problem { title: string }

/** A refusal in `application/problem+json`. */
@route("/problem") @get op problem(): Left | {
  @statusCode _: 404;
  @header("content-type") ct: "application/problem+json";
  @body body: Problem;
};

/** A stream whose name is the name of one of the client's own functions. */
@events
union Json {
  @contentType("text/plain") x: int32,
  y: string,
}
@route("/jsonstream") @get op jsonstream(): SSEStream<Json>;

/** A header with one value that may be left out is sent only when it is given. */
@route("/moded") @get op moded(@header("x-mode") mode?: "fast"): Free;

/** Numbers, as text. */
@events
union Ticks {
  @contentType("text/plain") tick: int32,
  @contentType("text/plain") note: string,
}
@route("/ticks") @get op ticks(): SSEStream<Ticks>;

/** Text of another kind than plain: a CSV export is the text it is. */
@route("/export.csv") @get op exportCsv(): { @header("content-type") ct: "text/csv"; @body body: string };

/** A tagged union whose variant is the model itself, the tag a property of it (declared by one variant, added to the other). */
@discriminated(#{ envelope: "none", discriminatorPropertyName: "kind" })
union Shape { circle: Circle, square: Square }
model Circle { kind: "circle"; radius: float64 }
model Square { side: float64 }
@route("/shape") @post op shape(@body body: Shape): Shape;

/** A tagged union with an envelope: `{ t: "n", v: 1 }`. */
@discriminated(#{ envelope: "object", discriminatorPropertyName: "t", envelopePropertyName: "v" })
union Boxed { n: int32, s: string }
@route("/boxed") @post op boxed(@body body: Boxed): Boxed;

/** A model that is read as it is and written as another: the server's `id` is not sent, the client's `password` is not read. */
model Account {
  @visibility(Lifecycle.Read) id: string;
  name: string;
  @visibility(Lifecycle.Create) password?: string;
}
model Accounts { items: Account[] }
@route("/accounts") @post op createAccount(@body body: Account): Account;
@route("/accounts") @get op listAccounts(): Accounts;

/** Bytes: a PDF the string of which the contract says is binary, and an image of one of several types. */
@format("binary") scalar Binary extends string;
@route("/invoice.pdf") @get op invoicePdf(): { @statusCode _: 200; @header contentType: "application/pdf"; @body body: Binary };
@route("/logo") @get op logo(): { @statusCode _: 200; @header contentType: "image/png" | "image/jpeg" | "image/webp"; @body body: bytes };

/** One status listed with two JSON bodies, `application/problem+json` and `application/json`: it is read as either. */
model Problem2 { title: string; status: int32 }
model Plain2 { error: string }
@route("/conflict") @post op conflict(): Left
  | { @statusCode _: 409; @header contentType: "application/problem+json"; @body body: Problem2 }
  | { @statusCode _: 409; @header contentType: "application/json"; @body body: Plain2 };

/** A model with no properties whose extensions state the JSON Schema: a string with limits, a constant, and a list of an enum. */
@extension("type", "string") @extension("minLength", 1) @extension("maxLength", 8)
model Cursor<_ = never> {}
@extension("type", "string") @extension("const", "no-store")
model NoStoreValue<_ = never> {}
enum Flag { on, off }
@extension("type", "array") @extension("items", #{ $ref: "#/components/schemas/Flag" }) @extension("minItems", 1) @extension("maxItems", 2) @extension("uniqueItems", true)
model FlagList<_ = never> {}
model Cursored { next: Cursor | null; items: string[] }
@route("/cursored") @get op cursored(@query(#{ explode: true }) flags?: FlagList): { @header("cache-control") cc: NoStoreValue; @body body: Cursored };

/** Statuses by range: a whole class of them, as a receiver of webhooks answers. */
model Accepted2 { @statusCode _: 202 }
model Retry5 { @minValue(500) @maxValue(599) @statusCode status: int32 }
model Moved3 { @minValue(300) @maxValue(399) @statusCode status: int32 }
model Rejected4 { @minValue(400) @maxValue(499) @statusCode status: int32; @body body: Mouse }
@route("/hook") @post op hook(@body body: Mouse): Accepted2 | Retry5 | Moved3 | Rejected4;

/** Models closed with an extension: a key they do not list is wrong, and a model that extends a closed one is closed too. */
@extension("additionalProperties", false) model ClosedItem { id: string }
@extension("additionalProperties", false) model ClosedBase { a: string }
model ClosedChild extends ClosedBase { b: string }
model OpenItem { id: string }
model ClosedPage { items: ClosedItem[]; child: ClosedChild; open: OpenItem }
@route("/closed") @get op closedPage(): ClosedPage;

/** Closed models that are the variants of a union: a value with a key one does not list is of the other. */
@extension("additionalProperties", false) model ClosedCat { name: string }
@extension("additionalProperties", false) model ClosedDog { name: string; bark: boolean }
union ClosedPet { cat: ClosedCat, dog: ClosedDog }
@route("/closed-pet") @post op closedPet(@body body: ClosedPet): ClosedPet;
