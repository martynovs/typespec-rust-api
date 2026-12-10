import "@typespec/http";
import "@typespec/openapi";
import "./common.tsp";
import "./status.tsp";

using Http;
using OpenAPI;
using Example.Contracts.Common;

@service(#{ title: "Checkout active Rate Quote" })
@info(#{ version: "v1" })
namespace CheckoutRateQuote;

@extension("additionalProperties", false)
model CreateActiveRateQuoteBody {
  @minLength(1) @maxLength(100) paymentAsset: string;
  @minLength(1) @maxLength(100) network: string;
}

@error
@extension("additionalProperties", false)
model ActiveRateQuoteProblemDetailsHttpResponse {
  type: string;
  title: string;
  status: int32;
  code: string;
  traceId: string;
  retryable?: boolean;
}

model RateQuoteSuccess {
  @statusCode _: 200;
  @body body: PublicCheckoutSnapshotHttpResponse;
}

model BadRequest {
  @statusCode _: 400;
  @header contentType: "application/problem+json";
  @body body: ActiveRateQuoteProblemDetailsHttpResponse;
}

model Forbidden {
  @statusCode _: 403;
  @header contentType: "application/problem+json";
  @body body: ActiveRateQuoteProblemDetailsHttpResponse;
}

model NotFound {
  @statusCode _: 404;
  @header contentType: "application/problem+json";
  @body body: ActiveRateQuoteProblemDetailsHttpResponse;
}

model Conflict {
  @statusCode _: 409;
  @header contentType: "application/problem+json";
  @body body: ActiveRateQuoteProblemDetailsHttpResponse;
}

model UnsupportedMediaType {
  @statusCode _: 415;
  @header contentType: "application/problem+json";
  @body body: ActiveRateQuoteProblemDetailsHttpResponse;
}

model UnprocessableEntity {
  @statusCode _: 422;
  @header contentType: "application/problem+json";
  @body body: ActiveRateQuoteProblemDetailsHttpResponse;
}

model ServiceUnavailable {
  @statusCode _: 503;
  @header contentType: "application/problem+json";
  @body body: ActiveRateQuoteProblemDetailsHttpResponse;
}

model GatewayTimeout {
  @statusCode _: 504;
  @header contentType: "application/problem+json";
  @body body: ActiveRateQuoteProblemDetailsHttpResponse;
}

@tag("Checkout Links")
@extension("x-error-codes", #[
  "auth.csrf_invalid",
  "http.400",
  "checkout_link_unavailable",
  "idempotency.conflict",
  "invoice_not_collecting",
  "payment_option_unavailable",
  "checkout.customer_unavailable",
  "rate_unavailable",
  "payment_destination_timeout",
  "payment_destination_unavailable",
  "payment_destination_unknown",
  "http.415"
])
@route("/links/{publicId}/rate-quotes")
@post
@summary("Create or reuse the active Rate Quote")
op createActiveRateQuote(
  @format("uuid") @pattern("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$") @path publicId: string,
  @header("Idempotency-Key")
  @minLength(1)
  @maxLength(255)
  @pattern("^(?!\\s*transfer:)(?=.*\\S).*$")
  idempotencyKey: string,
  /** A list parameter: `?expand=a&expand=b`, bound to a list of its element. */
  @query(#{ explode: true }) expand?: string[],
  @body body: CreateActiveRateQuoteBody,
): RateQuoteSuccess | BadRequest | Forbidden | NotFound | Conflict | UnsupportedMediaType | UnprocessableEntity | ServiceUnavailable | GatewayTimeout;
