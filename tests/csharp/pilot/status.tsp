import "@typespec/http";
import "@typespec/openapi";
import "./common.tsp";

using Http;
using OpenAPI;
using Example.Contracts.Common;

// A second service in the same program: its answer is a type the first service shares, written once.
@service(#{ title: "Link revision" })
@info(#{ version: "v1" })
namespace LinkRevision;

@extension("additionalProperties", false)
model TooManyRequests {
  code: string;
}

@route("/links/{publicId}/revision")
@get
op readRevision(@path publicId: string):
  | {
      @statusCode _: 200;
      @header("Cache-Control") cacheControl: "no-store";
      @header("X-Request-Id") requestId: string;
      @header("X-Hits") hits?: int32;
      @header("X-Tags") tags?: string[];
      @body body: PublicCheckoutRevisionHttpResponse;
    }
  | {
      @statusCode _: 429;
      @header("Retry-After") retryAfter: int32;
      @header contentType: "application/problem+json";
      @body body: TooManyRequests;
    };

// A text answer, a date in the query, a header that can only be "include", and a property that is only ever null.
model Screening {
  decision: "not_evaluated";
  provider: null;
}

@route("/links/{publicId}/export")
@get
op exportRevisions(
  @path publicId: string,
  @query since?: utcDateTime,
  @header("X-Mode") mode?: "include",
): { @statusCode _: 200; @header contentType: "text/csv"; @body body: string } | { @statusCode _: 202; @body body: Screening };

// Bytes with the type they are sent as, a body that may be null, and a range of statuses.
@route("/links/{publicId}/logo")
@get
op readLogo(@path publicId: string): { @statusCode _: 200; @header contentType: "image/png" | "image/jpeg"; @body body: bytes };

@route("/links/{publicId}/maybe")
@get
op readMaybe(@path publicId: string): { @statusCode _: 200; @body body: Screening | null };

@route("/links/{publicId}/accept")
@post
op accept(@path publicId: string): { @minValue(200) @maxValue(299) @statusCode status: int32 };

// A model that is read one way and written another: a class for what a response holds, one for what a request creates.
model Account {
  @visibility(Lifecycle.Read) id: string;
  @visibility(Lifecycle.Create, Lifecycle.Update) password?: string;
  name: string;
}

@route("/links/{publicId}/accounts")
@post
op createAccount(@path publicId: string, @body account: Account): { @statusCode _: 201; @body body: Account };

// Unions of models: one told by a tag, one that is the variant a value fits, and a union of an enum with literals.
model Card {
  kind: "card";
  last4: string;
}

model Bank {
  kind: "bank";
  iban: string;
}

@discriminated(#{ discriminatorPropertyName: "kind", envelope: "none" })
union Method {
  card: Card,
  bank: Bank,
}

@extension("additionalProperties", false)
model ByEmail {
  email: string;
}

@extension("additionalProperties", false)
model ByPhone {
  phone: string;
}

union Contact {
  ByEmail,
  ByPhone,
}

enum Base {
  one,
  two,
}

union Purpose {
  Base,
  "three",
}

model Payment {
  method: Method;
  contact: Contact;
  purpose: Purpose;
  rate: 1 | 2;
}

@route("/links/{publicId}/payments")
@post
op createPayment(@path publicId: string, @body payment: Payment): { @statusCode _: 201; @body body: Payment };

// Schemas TypeSpec cannot say, which a contract carries as the extensions of a scalar that extends nothing: a text that is one of two formats, a one-of over types of the
// contract told apart by a mapping, an all-of of a type and an object written in place, and objects written in place told apart by a constant.
@extension("oneOf", #[#{ type: "string", format: "ipv4" }, #{ type: "string", format: "ipv6" }])
scalar ExactIp;

@extension("oneOf", #[#{ $ref: "#/components/schemas/Card" }, #{ $ref: "#/components/schemas/Bank" }])
@extension("discriminator", #{ propertyName: "kind", mapping: #{ card: "#/components/schemas/Card", bank: "#/components/schemas/Bank" } })
scalar Instrument;

@extension(
  "allOf",
  #[
    #{ $ref: "#/components/schemas/Account" },
    #{ type: "object", required: #["state"], properties: #{ state: #{ type: "string", `enum`: #["open", "closed"] }, limit: #{ type: "integer", minimum: 0 } } }
  ]
)
scalar AccountWithState;

@extension(
  "oneOf",
  #[
    #{
      type: "object",
      additionalProperties: false,
      required: #["action", "reason"],
      properties: #{ action: #{ `const`: "close" }, reason: #{ type: "string", minLength: 1, maxLength: 100 }, until: #{ type: #["string", "null"], format: "date-time" } },
    },
    #{ type: "object", additionalProperties: false, required: #["action"], properties: #{ action: #{ `const`: "reopen" }, tags: #{ type: "array", items: #{ type: "string" } } } }
  ]
)
scalar SettlementCommand;

model Settlement {
  ip: ExactIp;
  instrument: Instrument;
  account: AccountWithState;
  command: SettlementCommand;
}

// A status that lists one body for each of two media types: a variant for each.
@route("/links/{publicId}/settlements")
@post
op createSettlement(@path publicId: string, @body settlement: Settlement):
  | { @statusCode _: 201; @body body: Settlement }
  | { @statusCode _: 409; @header contentType: "application/problem+json"; @body body: TooManyRequests }
  | { @statusCode _: 409; @header contentType: "application/json"; @body body: Screening };

// A response header that states one number or one boolean is sent as it is written: the handler does not give it.
@route("/links/{publicId}/literal-headers")
@get
op readLiteralHeaders(@path publicId: string): { @statusCode _: 200; @header("X-Version") version: 3; @header("X-Final") final: true; @body body: PublicCheckoutRevisionHttpResponse };

// A query parameter and a header the contract requires, an optional header of one literal, and a range of statuses with a body.
@route("/links/{publicId}/needs")
@get
op readNeeds(@path publicId: string, @query q: string, @header("X-Needed") needed: string): { @statusCode _: 200; @header("X-Opt") opt?: "yes"; @body body: PublicCheckoutRevisionHttpResponse }
  | { @minValue(200) @maxValue(299) @statusCode status: int32; @body body: PublicCheckoutRevisionHttpResponse };
