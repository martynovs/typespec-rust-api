import "@typespec/http";
import "@typespec/openapi";

using Http;
using OpenAPI;

// A snapshot shared by two contracts: the answer of a GET of it and of a POST of a quote. One declaration serves both
// contracts, so a field the application adds reaches both at once.
namespace Example.Contracts.Common;

@extension("additionalProperties", false)
@friendlyName("PublicMerchantHttpResponse")
model PublicMerchantHttpResponse {
  code: string;
  name: string;
}

@extension("additionalProperties", false)
@friendlyName("PublicInvoiceItemHttpResponse")
model PublicInvoiceItemHttpResponse {
  position: int32;
  description: string;
  amount: string;
}

@extension("additionalProperties", false)
@friendlyName("PublicInvoiceHttpResponse")
model PublicInvoiceHttpResponse {
  versionNumber: int32;
  externalReference: string;
  assetCode: string;
  amount: string;
  items: PublicInvoiceItemHttpResponse[];
}

@extension("additionalProperties", false)
@friendlyName("PublicSettlementHttpResponse")
model PublicSettlementHttpResponse {
  invoiceAmount: string;
  creditedAmount: string;
  remainingAmount: string;
  overpaidAmount: string;
  status: string;
}

@extension("additionalProperties", false)
@friendlyName("PublicPaymentOptionHttpResponse")
model PublicPaymentOptionHttpResponse {
  assetCode: string;
  assetName: string;
  networkCode: string;
  networkName: string;
  destinationAvailable: boolean;
}

@extension("additionalProperties", false)
@friendlyName("PublicRoutingHttpResponse")
model PublicRoutingHttpResponse {
  kind: "memo" | "destination_tag";
  value: string;
}

@extension("additionalProperties", false)
@friendlyName("PublicActiveRateQuoteHttpResponse")
model PublicActiveRateQuoteHttpResponse {
  assetCode: string;
  networkCode: string;
  destination: string;
  routing: PublicRoutingHttpResponse | null;
  payerRate: string;
  amount: string;
  expiresAt: utcDateTime;
}

@extension("additionalProperties", false)
@friendlyName("PublicPaymentQrHttpResponse")
model PublicPaymentQrHttpResponse {
  kind: string;
  payload: string | null;
}

@extension("additionalProperties", false)
@friendlyName("PublicPaymentInstructionHttpResponse")
model PublicPaymentInstructionHttpResponse {
  invoiceVersionNumber: int32;
  assetCode: string;
  networkCode: string;
  destination: string;
  routing: PublicRoutingHttpResponse | null;
  amount: string;
  valuationKind: string;
  @doc("The number of decimal places of the chosen asset and network. The server sends it only in an instruction whose valuationKind is identity. When it is absent or null, the amount of an identity instruction must equal the exact remainder.")
  @minValue(0) @maxValue(28) technicalScale?: int32 | null;
  expiresAt: utcDateTime | null;
  paymentQr: PublicPaymentQrHttpResponse | null;
}

@extension("additionalProperties", false)
@friendlyName("PublicPaymentHttpResponse")
model PublicPaymentHttpResponse {
  transactionReference: string;
  transactionHash?: string | null;
  assetCode: string;
  networkCode: string;
  networkName: string;
  amount: string;
  recognizedAt: utcDateTime;
  appliedAmount: string;
  overpaidAmount: string;
  valuationState: string;
}

@extension("additionalProperties", false)
@friendlyName("PublicObservedPaymentHttpResponse")
model PublicObservedPaymentHttpResponse {
  transactionHash: string;
  amount: string;
  assetCode: string;
  networkCode: string;
  networkName: string;
  state: string;
}

@extension("additionalProperties", false)
@friendlyName("PublicCheckoutRevisionHttpResponse")
model PublicCheckoutRevisionHttpResponse {
  invoiceState: string;
  paymentSelection: string;
  paymentRecognition: string;
}

@extension("additionalProperties", false)
@friendlyName("PublicCheckoutSnapshotHttpResponse")
model PublicCheckoutSnapshotHttpResponse {
  serverTime: utcDateTime;
  revision: PublicCheckoutRevisionHttpResponse;
  expiresAt: utcDateTime;
  merchant: PublicMerchantHttpResponse;
  invoice: PublicInvoiceHttpResponse;
  settlement: PublicSettlementHttpResponse;
  paymentOptions: PublicPaymentOptionHttpResponse[];
  activeRateQuote: PublicActiveRateQuoteHttpResponse | null;
  paymentInstruction: PublicPaymentInstructionHttpResponse | null;
  /** Up to 50 newest recognized payments ordered by (recognizedAt DESC, recognitionOrder DESC, eventId DESC). */
  @maxItems(50) payments: PublicPaymentHttpResponse[];
  paymentsNextCursor: string | null;
  /** Up to 50 newest observed payments, newest first. */
  @maxItems(50) observedPayments: PublicObservedPaymentHttpResponse[];
  observedPaymentsNextCursor: string | null;

  @doc("Present, and true, only for a cancelled invoice. Such a snapshot has no payment options, quote or instruction: the page shows the cancellation message only.")
  cancelled?: boolean;
}
