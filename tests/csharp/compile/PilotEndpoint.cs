using Example.Contracts.Common;
using Example.Api.Contracts.CheckoutRateQuote;

namespace Compile;

// A stand-in endpoint: it only has to compile against the generated base class.
public sealed class PilotEndpoint : CreateActiveRateQuoteEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();

    protected override Task<CreateActiveRateQuoteResult> AnswerAsync(CreateActiveRateQuoteRequest request, CancellationToken ct) =>
        Task.FromResult<CreateActiveRateQuoteResult>(request.Body is null
            ? new CreateActiveRateQuoteResult.BadRequest(new ActiveRateQuoteProblemDetailsHttpResponse
            {
                Type = "urn:test",
                Title = "Bad Request",
                Status = 400,
                Code = "http.400",
                TraceId = "t",
            })
            : new CreateActiveRateQuoteResult.Ok(new PublicCheckoutSnapshotHttpResponse
            {
                ServerTime = DateTimeOffset.UnixEpoch,
                Revision = new PublicCheckoutRevisionHttpResponse { InvoiceState = "a", PaymentSelection = "b", PaymentRecognition = "c" },
                ExpiresAt = DateTimeOffset.UnixEpoch,
                Merchant = new PublicMerchantHttpResponse { Code = "m", Name = "n" },
                Invoice = new PublicInvoiceHttpResponse { VersionNumber = 1, ExternalReference = "e", AssetCode = "USD", Amount = "1", Items = [] },
                Settlement = new PublicSettlementHttpResponse { InvoiceAmount = "1", CreditedAmount = "0", RemainingAmount = "1", OverpaidAmount = "0", Status = "s" },
                PaymentOptions = [],
                ActiveRateQuote = null,
                PaymentInstruction = null,
                Payments = [],
                PaymentsNextCursor = null,
                ObservedPayments = [],
                ObservedPaymentsNextCursor = null,
            }));
}
