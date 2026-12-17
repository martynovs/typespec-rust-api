using FastEndpoints.OpenApi;
using System.ComponentModel.DataAnnotations;
using System.Net;
using System.Text;
using System.Text.Json;
using FastEndpoints;
using Synthetic.Widgets;

static void Check(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
}

static void Reject<TException>(Action action) where TException : Exception
{
    try { action(); }
    catch (TException) { return; }
    throw new InvalidOperationException($"Expected {typeof(TException).Name}");
}

var strict = new JsonSerializerOptions();
var web = new JsonSerializerOptions(JsonSerializerDefaults.Web);
const string create = """{"sprig_id":"a","seed":"b","next":{"sprig_id":"c","seed":"d"}}""";
const string read = """{"sprig_id":"a","observed":"b","next":{"sprig_id":"c","observed":"d"}}""";
Check(typeof(ExchangeRequest).GetProperty("Body")!.PropertyType == typeof(GroveCreate), "request uses Create, including nested union");
Check(typeof(SaveInput).GetProperty("Body")!.PropertyType == typeof(SaveRequestCreate) && typeof(SaveRequest).GetProperty("Id") is not null,
    "SaveRequest is reserved for the read model, not the request DTO");
Check(typeof(PreviewInput2).GetProperty("PreviewInput") is not null && typeof(PreviewRequest).GetProperty("Rendered") is not null,
    "the request allocation reserves both the contract model and its own member");
Check(typeof(FilterInput).GetProperty("FilterRequest") is not null, "default request name cannot be a member of its own DTO");
Check(typeof(StableExchangeRequest).GetProperty("Body")!.PropertyType == typeof(StableGrove), "shape-equivalent request reuses the response model and union");
// The same optional nullable TypeSpec field has three states in C# and Rust.
var patchAbsent = JsonSerializer.Deserialize<ProfilePatchUpdate>("""{}""", strict)!;
Check(!patchAbsent.Name.HasValue && !patchAbsent.Count.HasValue, "an omitted field has no value");
var patchNull = JsonSerializer.Deserialize<ProfilePatchUpdate>("""{"name":null,"count":null}""", strict)!;
Check(patchNull.Name is { HasValue: true, Value: null } && patchNull.Count is { HasValue: true, Value: null },
    "a nullable reference and value type both track explicit null");
var patchSome = JsonSerializer.Deserialize<ProfilePatchUpdate>("""{"name":"new","count":2}""", strict)!;
Check(patchSome.Name.Value == "new" && patchSome.Count.Value == 2, "a supplied value is retained");
foreach (var (body, expected) in new[] { (patchAbsent, """{}"""), (patchNull, """{"name":null,"count":null}"""), (patchSome, """{"name":"new","count":2}""") })
{
    Check(System.Text.Json.Nodes.JsonNode.DeepEquals(JsonSerializer.SerializeToNode(body, strict), System.Text.Json.Nodes.JsonNode.Parse(expected)), "all three states round-trip");
    Check(System.ComponentModel.DataAnnotations.Validator.TryValidateObject(body, new System.ComponentModel.DataAnnotations.ValidationContext(body), null, true), "constraints accept missing, null, and a valid value");
}
foreach (var bad in new[] { new ProfilePatchUpdate { Name = new("n") }, new ProfilePatchUpdate { Name = new("42") } })
    Check(!System.ComponentModel.DataAnnotations.Validator.TryValidateObject(bad, new System.ComponentModel.DataAnnotations.ValidationContext(bad), null, true), "validation sees the underlying text");
Check(JsonSerializer.Deserialize<ExtendedProfileUpdate>("""{"name":null,"details":"x"}""", strict) is { Name: { HasValue: true, Value: null }, Details: "x" },
    "inherited optional nullable properties keep presence");
Check(JsonSerializer.Deserialize<ProfileWithLabelUpdate>("""{"name":null,"label":"x","viaRef":null}""", strict) is
    { Name: { HasValue: true, Value: null }, Label: "x", ViaRef: { HasValue: true, Value: null } },
    "allOf preserves optional nullable properties, including a nullable schema reference");
Check(JsonSerializer.Deserialize<ProfilePartUpdate>("""{"clearableBranch":null}""", strict) is { ClearableBranch: { HasValue: true, Value: null } },
    "a nullable union property accepts explicit null");
Check(JsonSerializer.Deserialize<ProfilePartUpdate>("""{"clearableBranch":{"length":1},"clearableBranches":[{"length":2}]}""", strict)
    is { ClearableBranch: { Value: BranchUpdate.Twig }, ClearableBranches: { Value: [BranchUpdate.Twig] } },
    "nullable unions and collections decode their underlying values");
Reject<JsonException>(() => JsonSerializer.Deserialize<ProfilePartUpdate>("""{"clearableBranches":[null]}""", strict));
Reject<JsonException>(() => JsonSerializer.Deserialize<ProfilePartUpdate>("""{"strict":[null]}""", strict));
Check(JsonSerializer.Deserialize<ProfilePartUpdate>("""{"loose":[null],"counts":[2]}""", strict) is { Loose.Value: [null], Counts.Value: [2] },
    "ordinary nullable collection entries remain distinct from strictly non-null entries");
Check(JsonSerializer.Deserialize<ProfileChoiceUpdate>("""{"name":null}""", web) is ProfileChoiceUpdate.Patch { Value.Name: { HasValue: true, Value: null } },
    "an untagged case accepts null for an optional nullable property");
Reject<JsonException>(() => JsonSerializer.Deserialize<ProfileChoiceUpdate>("""{"count":"2"}""", web));
var referenceOptions = new JsonSerializerOptions(strict)
{
    ReferenceHandler = System.Text.Json.Serialization.ReferenceHandler.IgnoreCycles,
    DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
};
Synthetic.Utils.Optional<object>.ConfigureReferenceTracking(referenceOptions);
var children = new List<ProfilePartUpdate?>();
var self = new ProfilePartUpdate { Children = new(children), Next = new(null) };
children.Add(self);
Check(JsonSerializer.Serialize(self, referenceOptions) == """{"next":null,"children":[null]}""", "reference tracking sees cycles across Optional without losing explicit null");
Check(JsonSerializer.Deserialize<ProfilePartUpdate>("""{"next":null}""", referenceOptions) is { Next: { HasValue: true, Value: null }, Children.HasValue: false },
    "reference-tracking metadata also distinguishes omission from null on read");
var preserveOptions = new JsonSerializerOptions(referenceOptions) { ReferenceHandler = System.Text.Json.Serialization.ReferenceHandler.Preserve };
var preserved = JsonSerializer.Deserialize<ProfilePartUpdate>(JsonSerializer.Serialize(self, preserveOptions), preserveOptions)!;
Check(ReferenceEquals(preserved, preserved.Children.Value!.Single()), "reference tracking preserves identity across Optional");
var requiredResolver = new System.Text.Json.Serialization.Metadata.DefaultJsonTypeInfoResolver();
requiredResolver.Modifiers.Add(info =>
{
    if (info.Type == typeof(ProfilePartUpdate)) info.Properties.Single(p => p.Name == "next").IsRequired = true;
});
var requiredOptions = new JsonSerializerOptions(strict) { TypeInfoResolver = requiredResolver };
Synthetic.Utils.Optional<object>.ConfigureReferenceTracking(requiredOptions);
Reject<JsonException>(() => JsonSerializer.Deserialize<ProfilePartUpdate>("""{}""", requiredOptions));
Check(JsonSerializer.Deserialize<ProfilePartUpdate>("""{"next":null}""", requiredOptions) is { Next: { HasValue: true, Value: null } },
    "reference tracking respects required properties set by the application's resolver");
var customOptionalOptions = new JsonSerializerOptions(strict);
customOptionalOptions.Converters.Add(new CustomOptionalProfileConverter());
Synthetic.Utils.Optional<object>.ConfigureReferenceTracking(customOptionalOptions);
Check(JsonSerializer.Serialize(new ProfilePartUpdate { Next = new(null) }, customOptionalOptions) == """{"next":"profile-id"}""",
    "reference tracking does not override a registered optional converter");
Check(JsonSerializer.Deserialize<SlotChoice>("""{"slot":"123"}""", web) is SlotChoice.Text { Value.Slot: "123" } &&
    JsonSerializer.Deserialize<SlotChoice>("""{"slot":123}""", web) is SlotChoice.Number { Value.Slot: 123 }, "a quoted number selects the text case only");
Check(JsonSerializer.Deserialize<NumericSlot>("""{"slot":"123"}""", web)?.Slot == 123, "standalone numeric model keeps Web coercion");
Reject<JsonException>(() => JsonSerializer.Deserialize<GroveCreate>("""{"branch":null,"nullableGauge":null}""", strict));
Reject<JsonException>(() => JsonSerializer.Deserialize<GroveCreate>("""{"branch":{"length":2},"nullableGauge":null,"gauged":null}""", strict));
Check(JsonSerializer.Deserialize<GroveCreate>("""{"branch":{"length":2},"nullableGauge":null}""", strict) is { Branch: BranchCreate.Twig, NullableGauge: null, Gauged: null },
    "an explicitly nullable union may be null and an optional non-nullable union may be omitted");
Reject<JsonException>(() => JsonSerializer.Deserialize<GroveCreate>("""{"branch":{"length":2},"nullableGauge":null,"branches":[null]}""", strict));
Reject<JsonException>(() => JsonSerializer.Deserialize<GroveCreate>("""{"branch":{"length":2},"nullableGauge":null,"branchByName":{"x":null}}""", strict));
Reject<JsonException>(() => JsonSerializer.Deserialize<GroveCreate>("""{"branch":{"length":2},"nullableGauge":null,"nested":{"x":[null]}}""", strict));
var nullableItems = JsonSerializer.Deserialize<GroveCreate>("""{"branch":{"length":2},"nullableGauge":null,"nullableBranches":[null],"nullableBranchByName":{"x":null},"nullableNested":{"x":[null],"y":null}}""", strict)!;
Check(nullableItems.NullableBranches is [null] && nullableItems.NullableBranchByName is { Count: 1 } map && map["x"] is null &&
    nullableItems.NullableNested is { Count: 2 } nested && nested["x"] is [null] && nested["y"] is null,
    "nullable union collection entries survive at any depth");
var changeable = new BranchCreate[] { new BranchCreate.Twig(new Twig { Length = 2 }) };
var groveWithList = new GroveCreate { Branch = changeable[0], NullableGauge = null, Branches = changeable };
changeable[0] = null!;
Reject<JsonException>(() => JsonSerializer.Serialize(groveWithList, strict));
Reject<JsonException>(() => new BranchesResult.Ok([null!]).ToHttpResult());
Reject<JsonException>(() => JsonSerializer.Deserialize<BranchBundle>("""{"kind":"list","value":[null]}""", strict));
Check(JsonSerializer.Deserialize<BranchBundle>("""{"kind":"map","value":{"x":null}}""", strict) is BranchBundle.Map { Value: var boxedMap } && boxedMap["x"] is null,
    "boxed collection payloads honor the element nullability of their case");
Check(JsonSerializer.Deserialize<BranchCreate>(create, strict) is BranchCreate.Sprig { Value.Next: BranchCreate.Sprig { Value.Seed: "d" } }, "recursive Create union");
Check(JsonSerializer.Deserialize<Branch>(read, strict) is Branch.Sprig { Value.Next: Branch.Sprig { Value.Observed: "d" } }, "recursive Read union");
Reject<JsonException>(() => JsonSerializer.Deserialize<Branch>(create, strict));
Reject<JsonException>(() => JsonSerializer.Deserialize<BranchCreate>(read, strict));
Check(JsonSerializer.Deserialize<SchemaGroveCreate>($$"""{"branch":{{create}}}""", strict)?.Branch is SchemaBranchCreate.Sprig, "extension union uses Create");
Check(JsonSerializer.Deserialize<SchemaGrove>($$"""{"branch":{{read}}}""", strict)?.Branch is SchemaBranch.Sprig, "extension union uses Read");
Reject<JsonException>(() => JsonSerializer.Deserialize<SchemaBranch>(create, strict));
Check(JsonSerializer.Deserialize<Branch>("""{"length":1,"extra":2}""", strict) is Branch.Twig { Value.Length: 1 }, "an open case accepts and ignores a member it does not list");
Reject<JsonException>(() => JsonSerializer.Deserialize<ClosedPair>("""{"left":"a","extra":1}""", strict));
Check(JsonSerializer.Deserialize<ClosedPair>("""{"left":"a"}""", strict) is ClosedPair.L { Value.Left: "a" }, "a closed case reads its own members");
// Open cases that overlap: a value that both take is refused, as any value two cases take is. Closing the models (additionalProperties false) or a discriminator keeps the older reading.
Reject<JsonException>(() => JsonSerializer.Deserialize<Overlap>("""{"id":"a","count":2}""", strict));
Check(JsonSerializer.Deserialize<Overlap>("""{"id":"a"}""", strict) is Overlap.Small, "an open case still takes a value only it fits");
Check(JsonSerializer.Deserialize<ClosedOverlap>("""{"id":"a","count":2}""", strict) is ClosedOverlap.Large { Value.Count: 2 }, "closing the overlapping models keeps the value on the case that lists every member");
Reject<JsonException>(() => JsonSerializer.Deserialize<Branch>("""{"length":1,"sprig_id":"a","observed":"b"}""", strict));
Check(JsonSerializer.Deserialize<Twig>("""{"length":1,"extra":2}""", strict)?.Length == 1, "standalone model remains open");
Check(JsonSerializer.Deserialize<Branch>("""{"SPRIG_ID":"a","OBSERVED":"b"}""", web) is Branch.Sprig, "case-insensitive option and encoded name");
Reject<JsonException>(() => JsonSerializer.Deserialize<Branch>("""{"SPRIG_ID":"a","OBSERVED":"b"}""", strict));
Check(JsonSerializer.Deserialize<Stamp>("""{"STAMP_ID":"north"}""", web) is Stamp.Value2, "case named value is disambiguated and the encoded literal is matched");
Check(JsonSerializer.Deserialize<Stamp>("""{"stamp_id":"south"}""", strict) is Stamp.Equals2, "extension scalar constant selects the second case");
Reject<JsonException>(() => JsonSerializer.Deserialize<Stamp>("""{"stamp_id":"South"}""", strict));
Check(JsonSerializer.Deserialize<Stamp>("""{"stamp_id":"north","extra":1}""", strict) is Stamp.Value2, "an open case accepts and ignores a member it does not list");
Check(JsonSerializer.Deserialize<MappedStamp>("""{"mode":"value","length":1}""", strict) is MappedStamp.Value2, "extension ref cases reserve Value");
Check(JsonSerializer.Deserialize<InlineStamp>("""{"mode":"equals","total":3}""", strict) is InlineStamp.Equals2, "extension inline cases reserve generated record members");
Reject<JsonException>(() => JsonSerializer.Deserialize<Gauge>("""{"tag":"count"}""", strict));
Check(JsonSerializer.Deserialize<GaugeOrEmpty>("""{"tag":"empty","amount":null}""", strict) is GaugeOrEmpty.Empty { Value: null }, "a present null payload is distinct from a missing payload");
Reject<JsonException>(() => JsonSerializer.Deserialize<GaugeOrEmpty>("""{"tag":"empty","amount":1}""", strict));
Check(JsonSerializer.Deserialize<Mixed>("""{"tag":"count","amount":8}""", strict) is Mixed.Gauge { Value: Gauge.Count { Value: 8 } }, "a tagged union stays boxed inside an untagged union");
Reject<JsonException>(() => JsonSerializer.Deserialize<Mixed>("""{"tag":"count","amount":"8"}""", web));
Check(JsonSerializer.Deserialize<Gauge>("""{"tag":"count","amount":"8"}""", web) is Gauge.Count { Value: 8 }, "an independently selected tagged case keeps Web coercion");
Check(JsonSerializer.Deserialize<Direction>("\"north\"", strict) is Direction.North && JsonSerializer.Deserialize<Direction>("\"south\"", strict) is Direction.South, "direct extension constants also select the case");
Reject<JsonException>(() => JsonSerializer.Deserialize<Direction>("\"other\"", strict));

Check(JsonSerializer.Deserialize<CodeChoice>("""{"code":1}""", web) is CodeChoice.First &&
    JsonSerializer.Deserialize<CodeChoice>("""{"code":2}""", web) is CodeChoice.Second, "number literals disambiguate same-shaped cases");
Reject<JsonException>(() => JsonSerializer.Deserialize<CodeChoice>("""{"code":"1"}""", web));
Reject<JsonException>(() => JsonSerializer.Deserialize<CodeChoice>("""{"code":3}""", web));
Reject<JsonException>(() => JsonSerializer.Deserialize<FirstCode>("""{"code":1.00000000000000001}""", web));
Check(JsonSerializer.Deserialize<FlagChoice>("""{"flag":true}""", web) is FlagChoice.Enabled &&
    JsonSerializer.Deserialize<FlagChoice>("""{"flag":false}""", web) is FlagChoice.Disabled, "boolean literals disambiguate same-shaped cases");
Check(JsonSerializer.Deserialize<MarkerChoice>("""{"marker":null}""", web) is MarkerChoice.None &&
    JsonSerializer.Deserialize<MarkerChoice>("""{"marker":"x"}""", web) is MarkerChoice.Text, "null-only property does not match non-null inputs");
Reject<JsonException>(() => JsonSerializer.Deserialize<NullMarker>("""{"marker":42}""", web));
Reject<JsonException>(() => _ = new NullMarker { Marker = 42 });
Reject<ArgumentException>(() => new NothingResult.Ok(42).ToHttpResult());
Check(JsonSerializer.Deserialize<TinyChoice>("{}", web) is TinyChoice.Empty &&
    JsonSerializer.Deserialize<TinyChoice>("""{"count":3}""", web) is TinyChoice.Full, "empty inline case matches only an empty object");
Reject<JsonException>(() => JsonSerializer.Deserialize<TinyChoice>("""{"extra":3}""", web));

Reject<ArgumentOutOfRangeException>(() => new RangesResult.Status4xx(201, new Fault { Message = "no" }, "invalid").ToHttpResult());
Reject<ArgumentOutOfRangeException>(() => new RangesResult.Status4xx(410, new Fault { Message = "no" }, "invalid").ToHttpResult());
Reject<ArgumentOutOfRangeException>(() => new RangesResult.Status410To419(413, new Fault { Message = "no" }, "invalid").ToHttpResult());
Reject<ArgumentException>(() => new BitsResult.Ok([], "x", "y", "video/mp4").ToHttpResult());

var builder = WebApplication.CreateBuilder(args);
builder.Logging.SetMinimumLevel(LogLevel.Warning);
builder.WebHost.UseUrls("http://127.0.0.1:0");
builder.Services.AddFastEndpoints();
builder.Services.AddOpenApi(Synthetic.ContractsOpenApi.Configure);
builder.Services.AddOpenApi("v30", ConfigureV30);
static void ConfigureV30(Microsoft.AspNetCore.OpenApi.OpenApiOptions options)
{
    options.OpenApiVersion = Microsoft.OpenApi.OpenApiSpecVersion.OpenApi3_0;
    options.CreateSchemaReferenceId = info => Microsoft.AspNetCore.OpenApi.OpenApiOptions.CreateDefaultSchemaReferenceId(info) is { } id
        ? "TypeSpec.OptionalValue.Custom." + id : null;
    Synthetic.ContractsOpenApi.Configure(options);
}
// An application that describes its endpoints through FastEndpoints.OpenApi gets a second document, made as that library makes it: it refuses a request type it cannot describe.
builder.Services.AddFastEndpoints().OpenApiDocument(options =>
{
    options.DocumentName = "fe";
    options.Title = "Synthetic widgets";
    options.Version = "v1";
    options.ConfigureOpenApi = Synthetic.ContractsOpenApi.Configure;
});
await using var app = builder.Build();
app.MapOpenApi();
app.UseFastEndpoints();
await app.StartAsync();
using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
foreach (var (payload, state) in new[] { ("""{}""", "absent"), ("""{"name":null}""", "null"), ("""{"name":"new"}""", "new") })
{
    using var patchedProfile = await client.PatchAsync("/profile", new StringContent(payload, Encoding.UTF8, "application/json"));
    Check(patchedProfile.StatusCode == HttpStatusCode.NoContent && patchedProfile.Headers.GetValues("X-Name-State").Single() == state,
        "the PATCH handler received the correct presence state");
}

async Task<HttpResponseMessage> Media(string form, params string[] mode)
{
    using var request = new HttpRequestMessage(HttpMethod.Get, "/media?form=" + form);
    if (mode.Length > 0) request.Headers.Add("X-Widget-Mode", mode);
    return await client.SendAsync(request);
}

async Task<HttpStatusCode> LiteralHeaders(string? count, string? ready)
{
    using var request = new HttpRequestMessage(HttpMethod.Get, "/fixed-primitives");
    if (count is not null) request.Headers.Add("X-Count", count);
    if (ready is not null) request.Headers.Add("X-Ready", ready);
    using var response = await client.SendAsync(request);
    return response.StatusCode;
}
Check(await LiteralHeaders("7e0", "TRUE") == HttpStatusCode.NoContent && await LiteralHeaders("8", "true") == HttpStatusCode.BadRequest &&
    await LiteralHeaders("7", "false") == HttpStatusCode.BadRequest && await LiteralHeaders("\"7\"", "true") == HttpStatusCode.BadRequest &&
    await LiteralHeaders(null, "true") == HttpStatusCode.BadRequest && await LiteralHeaders("7", null) == HttpStatusCode.BadRequest,
    "fixed number and boolean headers check the wire literals, including missing values");
using var saved = await client.PostAsync("/save", new StringContent("""{"name":"example"}""", Encoding.UTF8, "application/json"));
Check(saved.StatusCode == HttpStatusCode.OK && await saved.Content.ReadAsStringAsync() == """{"id":"assigned","name":"example"}""", "SaveInput binds Create and sends the distinct read model");
using var slotted = await client.PostAsync("/slots", new StringContent("""{"choice":{"slot":"123"},"standalone":{"slot":"123"}}""", Encoding.UTF8, "application/json"));
Check(slotted.StatusCode == HttpStatusCode.OK && await slotted.Content.ReadAsStringAsync() == """{"choice":{"slot":"123"},"standalone":{"slot":123}}""",
    "HTTP binder uses strict union selection and still accepts a quoted number in the standalone model");
using var branches = await client.PostAsync("/branches", new StringContent("""[{"length":2}]""", Encoding.UTF8, "application/json"));
using var badBranches = await client.PostAsync("/branches", new StringContent("[null]", Encoding.UTF8, "application/json"));
using var badMap = await client.PostAsync("/branch-map", new StringContent("""{"x":null}""", Encoding.UTF8, "application/json"));
using var nullableMap = await client.PostAsync("/nullable-branch-map", new StringContent("""{"x":null}""", Encoding.UTF8, "application/json"));
Check(branches.StatusCode == HttpStatusCode.OK && await branches.Content.ReadAsStringAsync() == """[{"length":2}]""" &&
    badBranches.StatusCode == HttpStatusCode.BadRequest && badMap.StatusCode == HttpStatusCode.BadRequest && nullableMap.StatusCode == HttpStatusCode.OK && await nullableMap.Content.ReadAsStringAsync() == """{"x":null}""",
    "top-level union collection bodies enforce their own element nullability");

using var missing = await Media("json");
using var wrong = await Media("json", "Sample");
using var duplicated = await Media("json", "sample", "sample");
Check(new[] { missing, wrong, duplicated }.All(r => r.StatusCode == HttpStatusCode.BadRequest), "fixed literal header rejects missing, wrong, and repeated values");
using var json = await Media("json", "sample");
Check(json.StatusCode == HttpStatusCode.OK && await json.Content.ReadAsStringAsync() == """{"count":3}""", "JSON success response");
Check(json.Headers.GetValues("X-JSON").Single() == "a\"b\\c<&" && !json.Headers.Contains("X-Text"), "enum header uses the literal wire value, not JSON escaping");
using var text = await Media("text", "sample");
Check(text.StatusCode == HttpStatusCode.OK && text.Content.Headers.ContentType?.MediaType == "text/plain" && await text.Content.ReadAsStringAsync() == "three" && text.Headers.GetValues("X-Text").Single() == "text", "text success with its own header");
using var problem = await Media("problem", "sample");
Check(problem.StatusCode == HttpStatusCode.Conflict && problem.Content.Headers.ContentType?.MediaType == "application/problem+json" && await problem.Content.ReadAsStringAsync() == """{"message":"problem"}""" && problem.Headers.Contains("X-Problem") && !problem.Headers.Contains("X-Other"), "first refusal body and headers");
using var other = await Media("other", "sample");
Check(other.StatusCode == HttpStatusCode.Conflict && other.Content.Headers.ContentType?.MediaType == "application/json" && await other.Content.ReadAsStringAsync() == """{"count":4}""" && other.Headers.Contains("X-Other") && !other.Headers.Contains("X-Problem"), "later refusal body and headers");
using var nullable = await client.GetAsync("/maybe");
var nullableText = await nullable.Content.ReadAsStringAsync();
Check(nullable.StatusCode == HttpStatusCode.OK && nullable.Content.Headers.ContentType?.MediaType == "application/vnd.widget+json" && nullableText == "null", $"nullable response is the JSON literal null ({nullable.StatusCode}, {nullable.Content.Headers.ContentType}, {nullableText})");
Check(await client.GetStringAsync("/number") == "null", "nullable value type response is the JSON literal null");
using var partial = await client.GetAsync("/ranges?code=410");
using var exact = await client.GetAsync("/ranges?code=413");
using var range = await client.GetAsync("/ranges?code=499");
Check((int)partial.StatusCode == 410 && partial.Headers.Contains("X-Partial") && !partial.Headers.Contains("X-First"), "partial range response");
Check((int)exact.StatusCode == 413 && exact.Headers.Contains("X-Exact") && !exact.Headers.Contains("X-Partial"), "exact response wins");
Check((int)range.StatusCode == 499 && range.Headers.Contains("X-First"), "full range response");
using var bits = await client.GetAsync("/bits");
Check((await bits.Content.ReadAsByteArrayAsync()).SequenceEqual(new byte[] { 1, 2, 3 }) && bits.Headers.Contains("X-Body") && bits.Headers.Contains("X-Content-Type") && bits.Content.Headers.ContentType?.MediaType == "image/png", "binary response and colliding header members");
using var ingestBody = new StringContent("""{"count":2}""", Encoding.UTF8, "Application/Vnd.Widget+Json");
using var goodIngest = await client.PostAsync("/ingest", ingestBody);
using var badIngest = await client.PostAsync("/ingest", new StringContent("""{"count":2}""", Encoding.UTF8, "application/json"));
Check(goodIngest.StatusCode == HttpStatusCode.NoContent && badIngest.StatusCode == HttpStatusCode.BadRequest, "fixed Content-Type accepts case differences and a legal charset parameter");

using var parcelRequest = new HttpRequestMessage(HttpMethod.Post, "/parcel")
{
    Content = new StringContent("""{"message":"a parcel","parcelKey":"not-transport"}""", Encoding.UTF8, "application/json"),
};
parcelRequest.Headers.Add("X-Parcel", "transport-only");
using var parcel = await client.SendAsync(parcelRequest);
Check(parcel.StatusCode == HttpStatusCode.OK && parcel.Headers.GetValues("X-Parcel").Single() == "transport-only" &&
    await parcel.Content.ReadAsStringAsync() == """{"message":"a parcel"}""", "bodyRoot projects headers out of request and response JSON");

using var patched = await client.PatchAsync("/patch-parcel", new StringContent("""{"name":"new","part":{}}""", Encoding.UTF8, "application/json"));
using var missingItem = await client.PatchAsync("/patch-parcel", new StringContent("""{"parts":[{}]}""", Encoding.UTF8, "application/json"));
using var replaced = await client.PatchAsync("/replace-parcel", new StringContent("""{"name":"new"}""", Encoding.UTF8, "application/json"));
Check(patched.StatusCode == HttpStatusCode.NoContent && missingItem.StatusCode == HttpStatusCode.BadRequest && replaced.StatusCode == HttpStatusCode.BadRequest,
    "PATCH optionality applies to nested objects, not collection items or an opt-out PATCH");

using var partialBytes = await client.GetAsync("/partial-bytes");
Check(partialBytes.StatusCode == HttpStatusCode.PartialContent && (await partialBytes.Content.ReadAsByteArrayAsync()).SequenceEqual(new byte[] { 4, 5 }) &&
    partialBytes.Content.Headers.ContentRange?.ToString() == "bytes 0-1/4", "non-200 binary result sends its declared status, body, and range header");
Check(partialBytes.Headers.GetValues("Set-Cookie").SequenceEqual(["a=1; Path=/", "b=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT"]), "Set-Cookie fields are not comma-joined");
Check(await client.GetStringAsync("/nothing") == "null", "a null-only response sends JSON null");
using var one = await client.PostAsync("/one", new StringContent("1", Encoding.UTF8, "application/json"));
using var quotedOne = await client.PostAsync("/one", new StringContent("\"1\"", Encoding.UTF8, "application/json"));
Check(one.StatusCode == HttpStatusCode.OK && await one.Content.ReadAsStringAsync() == "1" && quotedOne.StatusCode == HttpStatusCode.BadRequest,
    "literal request checks raw JSON without coercing a quoted number");

using var goodGauge = await client.PostAsync("/gauge", new StringContent("""{"tag":"count","amount":4}""", Encoding.UTF8, "application/json"));
var gaugeJson = await goodGauge.Content.ReadAsStringAsync();
Check(goodGauge.StatusCode == HttpStatusCode.OK && goodGauge.Content.Headers.ContentType?.MediaType == "application/json" &&
    gaugeJson == """{"tag":"count","amount":4}""", $"implicit scalar union media are JSON on the wire ({goodGauge.StatusCode}, {goodGauge.Content.Headers.ContentType}, {gaugeJson})");
using var badGauge = await client.PostAsync("/gauge", new StringContent("""{"tag":"count"}""", Encoding.UTF8, "application/json"));
Check(badGauge.StatusCode == HttpStatusCode.BadRequest, "missing boxed payload yields a client error");

// A query parameter and a header the contract requires are checked before the handler; a header of one literal is the handler's to send or to leave out.
using var needsOk = new HttpRequestMessage(HttpMethod.Get, "/needs?q=a");
needsOk.Headers.Add("X-Needed", "v");
using var needsOkResponse = await client.SendAsync(needsOk);
Check(needsOkResponse.StatusCode == HttpStatusCode.OK && needsOkResponse.Headers.TryGetValues("X-Opt", out var sentOpt) && sentOpt.Single() == "yes",
    "a request with what the contract requires is answered, and the literal header the handler gave is sent");
using var needsLeftOut = new HttpRequestMessage(HttpMethod.Get, "/needs?q=left-out");
needsLeftOut.Headers.Add("X-Needed", "v");
using var needsLeftOutResponse = await client.SendAsync(needsLeftOut);
Check(needsLeftOutResponse.StatusCode == HttpStatusCode.OK && !needsLeftOutResponse.Headers.Contains("X-Opt"), "an optional literal header the handler leaves out is not sent");
using var needsNoQuery = new HttpRequestMessage(HttpMethod.Get, "/needs");
needsNoQuery.Headers.Add("X-Needed", "v");
using var needsNoQueryResponse = await client.SendAsync(needsNoQuery);
Check(needsNoQueryResponse.StatusCode == HttpStatusCode.BadRequest, "a missing required query parameter is a 400 before the handler");
using var needsNoHeaderResponse = await client.GetAsync("/needs?q=a");
Check(needsNoHeaderResponse.StatusCode == HttpStatusCode.BadRequest, "a missing required header is a 400 before the handler");
Reject<ArgumentException>(() => new NeedsResult.Ok(new Reading { N = 1 }, "no").ToHttpResult());
Check(new NeedsResult.Ok(new Reading { N = 1 }, "yes").ToHttpResult() is not null && new NeedsResult.Ok(new Reading { N = 1 }).ToHttpResult() is not null,
    "the literal header is what the contract states, or left out");
// A range with a body cannot be answered with a status that has none.
Check(new SpanResult.Status2xx(201, new Reading { N = 1 }).ToHttpResult() is not null, "a status of the range that can have a body is answered");
Reject<ArgumentOutOfRangeException>(() => new SpanResult.Status2xx(204, new Reading { N = 1 }).ToHttpResult());
Reject<ArgumentOutOfRangeException>(() => new SpanResult.Status2xx(205, new Reading { N = 1 }).ToHttpResult());

var openApiFirst = await client.GetStringAsync("/openapi/v1.json");
// The schema transformers change the schemas they are given: asked again (a client, a cache, a second request), the document must not grow or change.
var openApiAgain = await client.GetStringAsync("/openapi/v1.json");
var openApiThird = await client.GetStringAsync("/openapi/v1.json");
Check(openApiFirst == openApiAgain && openApiAgain == openApiThird, "the OpenAPI document is the same each time it is asked for");
using var doc = JsonDocument.Parse(openApiFirst);
var paths = doc.RootElement.GetProperty("paths");
var api = paths.GetProperty("/media").GetProperty("get");
Check(api.GetProperty("operationId").GetString() == "api", "operation id reserved only in TS");
var fixedHeader = api.GetProperty("parameters").EnumerateArray().Single(p => p.GetProperty("name").GetString() == "X-Widget-Mode");
Check(fixedHeader.GetProperty("required").GetBoolean() && fixedHeader.GetProperty("schema").GetProperty("enum")[0].GetString() == "sample", "fixed header schema");
var responses = api.GetProperty("responses");
Check(!responses.TryGetProperty("400", out _), "the document does not invent a 400 the contract does not list");
var declaredBadRequest = paths.GetProperty("/phases/{phase}").GetProperty("get").GetProperty("responses").GetProperty("400");
Check(declaredBadRequest.GetProperty("description").GetString() == "Bad Request" &&
    declaredBadRequest.GetProperty("content").GetProperty("application/json").TryGetProperty("schema", out _),
    "the declared 400 keeps its JSON body without invented request-validation prose");
var ok = responses.GetProperty("200");
Check(ok.GetProperty("content").EnumerateObject().Select(p => p.Name).ToHashSet().SetEquals(["application/json", "text/plain"]), "both success media in OpenAPI");
var okHeaders = ok.GetProperty("headers");
Check(okHeaders.TryGetProperty("X-JSON", out _) && okHeaders.TryGetProperty("X-Text", out _) && okHeaders.GetProperty("X-Shared").GetProperty("schema").GetProperty("anyOf").GetArrayLength() == 2, "OpenAPI merges media-specific success headers");
Check(!okHeaders.GetProperty("X-Shared").TryGetProperty("required", out var required) || !required.GetBoolean(), "a header required for only one media type is optional in OpenAPI");
var conflict = responses.GetProperty("409");
Check(conflict.GetProperty("content").EnumerateObject().Count() == 2 && conflict.GetProperty("headers").TryGetProperty("X-Problem", out _) && conflict.GetProperty("headers").TryGetProperty("X-Other", out _), "OpenAPI lists both refusal bodies and headers");
foreach (var (path, media) in new[] { ("/maybe", "application/vnd.widget+json"), ("/maybe", "application/json"), ("/number", "application/json") })
{
    var schema = paths.GetProperty(path).GetProperty("get").GetProperty("responses").GetProperty("200").GetProperty("content").GetProperty(media).GetProperty("schema");
    Check(schema.GetProperty("anyOf").EnumerateArray().Any(s => s.TryGetProperty("type", out var t) &&
        (t.ValueKind == JsonValueKind.Array ? t.EnumerateArray().Any(v => v.GetString() == "null") : t.GetString() == "null")),
        "OpenAPI includes the JSON null type: " + schema.GetRawText());
}
var ranges = paths.GetProperty("/ranges").GetProperty("get").GetProperty("responses");
Check(!ranges.TryGetProperty("410-419", out _), "no nonstandard range status in OpenAPI");
foreach (var (key, header) in new[] { ("4XX", "X-First"), ("410", "X-Partial"), ("419", "X-Partial"), ("413", "X-Exact") })
{
    var response = ranges.GetProperty(key);
    Check(response.GetProperty("headers").EnumerateObject().Single().Name == header && response.GetProperty("content").TryGetProperty("application/json", out _), $"OpenAPI puts headers and body on {key}");
}
var rangeOnly = paths.GetProperty("/range-only").GetProperty("get").GetProperty("responses");
Check(rangeOnly.EnumerateObject().Select(p => p.Name).ToHashSet().SetEquals(Enumerable.Range(410, 10).Select(n => n.ToString())), "range-only operation does not get a phantom 200: " + rangeOnly.GetRawText());
var ingest = paths.GetProperty("/ingest").GetProperty("post").GetProperty("requestBody").GetProperty("content");
Check(ingest.EnumerateObject().Single().Name == "application/vnd.widget+json", "fixed Content-Type is documented in requestBody");
var schemas = doc.RootElement.GetProperty("components").GetProperty("schemas");
JsonElement Resolve(JsonElement schema) => ResolveIn(schema, schemas);
static JsonElement ResolveIn(JsonElement schema, JsonElement components)
{
    // Resolve only the immediate alias; a child may safely link back to the same component.
    for (var links = 0; links < 10; links++)
    {
        if (schema.TryGetProperty("$ref", out var reference))
            schema = components.GetProperty(reference.GetString()!.Split('/')[^1]);
        else if (schema.TryGetProperty("allOf", out var allOf) && allOf.GetArrayLength() == 1)
            schema = allOf[0];
        else return schema;
    }
    throw new InvalidOperationException("Cyclic OpenAPI aliases");
}
JsonElement JsonResponse(string path) => paths.GetProperty(path).GetProperty("post").GetProperty("responses").GetProperty("200")
    .GetProperty("content").GetProperty("application/json").GetProperty("schema");
JsonElement JsonRequest(string path) => paths.GetProperty(path).GetProperty("post").GetProperty("requestBody")
    .GetProperty("content").GetProperty("application/json").GetProperty("schema");
var readGrove = Resolve(JsonResponse("/grove")).GetProperty("properties");
var createGrove = Resolve(JsonRequest("/grove")).GetProperty("properties");
foreach (var (properties, visible) in new[] { (readGrove, "observed"), (createGrove, "seed") })
{
    var branch = Resolve(properties.GetProperty("branch"));
    var cases = branch.GetProperty("oneOf").EnumerateArray().ToArray();
    Check(cases.Length == 2 && cases.All(c => !c.TryGetProperty("additionalProperties", out var open) || open.GetBoolean()), "untagged case schemas of open models stay open");
    var closedPair = Resolve(properties.GetProperty("pair")).GetProperty("oneOf").EnumerateArray().ToArray();
    Check(closedPair.Length == 2 && closedPair.All(c => !c.GetProperty("additionalProperties").GetBoolean()), "untagged case schemas of closed models are closed");
    var sprig = cases.Select(c => c.GetProperty("properties")).Single(p => p.TryGetProperty("sprig_id", out _));
    Check(sprig.TryGetProperty(visible, out _) && Resolve(sprig.GetProperty("next")).GetRawText() == branch.GetRawText(), "recursive union references its visibility-specific wire schema");
    Check(Resolve(properties.GetProperty("branches").GetProperty("items")).GetRawText() == branch.GetRawText(), "array items reference the union wire schema");
    Check(Resolve(properties.GetProperty("branchByName").GetProperty("additionalProperties")).GetRawText() == branch.GetRawText(), "dictionary values reference the union wire schema");
    var standalone = Resolve(properties.GetProperty("twig"));
    Check(!standalone.TryGetProperty("additionalProperties", out var openness) || openness.GetBoolean(), "OpenAPI standalone model remains open");
}
JsonElement NullableValue(JsonElement schema)
{
    var choices = Resolve(schema).GetProperty("anyOf").EnumerateArray().ToArray();
    Check(choices.Length == 2 && choices.Count(s => s.TryGetProperty("type", out var type) && type.GetRawText().Contains("\"null\"", StringComparison.Ordinal)) == 1,
        "nullable collection entries include a null schema");
    return Resolve(choices.Single(s => !s.TryGetProperty("type", out var type) || !type.GetRawText().Contains("\"null\"", StringComparison.Ordinal)));
}
foreach (var properties in new[] { readGrove, createGrove })
{
    var branch = Resolve(properties.GetProperty("branch"));
    var nullableArray = Resolve(properties.GetProperty("nullableBranches")).GetProperty("items");
    var nullableDictionary = Resolve(properties.GetProperty("nullableBranchByName")).GetProperty("additionalProperties");
    var nullableNested = NullableValue(Resolve(properties.GetProperty("nullableNested")).GetProperty("additionalProperties"));
    Check(NullableValue(nullableArray).GetRawText() == branch.GetRawText() && NullableValue(nullableDictionary).GetRawText() == branch.GetRawText() &&
        NullableValue(nullableNested.GetProperty("items")).GetRawText() == branch.GetRawText(), "nullable items share the same union cases, without making other collections nullable");
}
foreach (var schema in new[] { JsonRequest("/branches"), JsonResponse("/branches") })
    Check(Resolve(Resolve(schema).GetProperty("items")).TryGetProperty("oneOf", out _), "top-level non-nullable arrays link directly to the sum type");
foreach (var schema in new[] { JsonRequest("/nullable-branch-map"), JsonResponse("/nullable-branch-map") })
    Check(NullableValue(Resolve(schema).GetProperty("additionalProperties")).TryGetProperty("oneOf", out _), "top-level nullable dictionary wraps the sum type");
var bundleSchemas = Resolve(readGrove.GetProperty("bundle")).GetProperty("oneOf").EnumerateArray().Select(c => c.GetProperty("properties"));
var boxedMapSchema = bundleSchemas.Single(c => c.GetProperty("kind").GetProperty("enum")[0].GetString() == "map").GetProperty("value");
Check(NullableValue(Resolve(boxedMapSchema).GetProperty("additionalProperties")).TryGetProperty("oneOf", out _), "boxed dictionary payload schema preserves nullable entries");
var flatCases = Resolve(readGrove.GetProperty("flat")).GetProperty("oneOf").EnumerateArray().ToArray();
Check(flatCases.Length == 2 && flatCases.All(c => c.GetProperty("required").EnumerateArray().Any(n => n.GetString() == "shape")) &&
    flatCases.Select(c => c.GetProperty("properties").GetProperty("shape").GetProperty("enum")[0].GetString()).ToHashSet().SetEquals(["round", "square"]),
    "flat tags are required whether held by the model or added by the converter");
var gaugeSchema = Resolve(JsonResponse("/gauge"));
Check(Resolve(JsonRequest("/gauge")).GetRawText() == gaugeSchema.GetRawText() && Resolve(readGrove.GetProperty("gauged")).GetRawText() == gaugeSchema.GetRawText(), "boxed union is JSON at root and nested");
var nullableGauge = readGrove.GetProperty("nullableGauge").GetProperty("oneOf").EnumerateArray().ToArray();
Check(nullableGauge.Length == 2 && nullableGauge.Any(s => s.TryGetProperty("type", out var t) && t.GetString() == "null") &&
    nullableGauge.Any(s => Resolve(s).GetRawText() == gaugeSchema.GetRawText()), "a nullable use retains the named boxed schema and allows JSON null");
var gaugeCases = gaugeSchema.GetProperty("oneOf").EnumerateArray().ToDictionary(c => c.GetProperty("properties").GetProperty("tag").GetProperty("enum")[0].GetString()!);
Check(gaugeCases["label"].GetProperty("properties").GetProperty("amount").GetProperty("type").GetString() == "string" &&
    gaugeCases["count"].GetProperty("properties").GetProperty("amount").GetProperty("format").GetString() == "int32" &&
    gaugeCases.Values.All(c => c.GetProperty("required").EnumerateArray().Select(n => n.GetString()).ToHashSet().SetEquals(["tag", "amount"])),
    "boxed schemas require the correct tag and payload per case");
var emptyCase = Resolve(readGrove.GetProperty("emptyGauge")).GetProperty("oneOf").EnumerateArray()
    .Single(c => c.GetProperty("properties").GetProperty("tag").GetProperty("enum")[0].GetString() == "empty");
Check(emptyCase.GetProperty("properties").GetProperty("amount").GetProperty("type").GetString() == "null", "a null payload stays inside the boxed schema");
var mixedCases = Resolve(readGrove.GetProperty("mixed")).GetProperty("oneOf");
var nestedGauge = mixedCases.EnumerateArray().Select(Resolve).Single(s => s.TryGetProperty("oneOf", out _));
var nestedCount = nestedGauge.GetProperty("oneOf").EnumerateArray().Select(s => s.GetProperty("properties"))
    .Single(p => p.GetProperty("tag").GetProperty("enum")[0].GetString() == "count").GetProperty("amount");
Check(nestedCount.GetProperty("type").GetString() == "integer" && gaugeCases["count"].GetProperty("properties").GetProperty("amount").GetProperty("type").ValueKind == JsonValueKind.Array,
    "untagged case narrows quoted numeric tokens even in a nested tagged union without narrowing its standalone schema");
var stampCases = Resolve(Resolve(JsonResponse("/stamp")).GetProperty("properties").GetProperty("item")).GetProperty("oneOf");
Check(stampCases.EnumerateArray().Select(c => c.GetProperty("properties").GetProperty("stamp_id").GetProperty("enum")[0].GetString()).ToHashSet().SetEquals(["north", "south"]),
    "closed case schemas retain both native and extension literal constraints");
void CheckRange(JsonElement schema, int lower, int upper, bool exclusive)
{
    var lowerKeyword = exclusive ? "exclusiveMinimum" : "minimum";
    var upperKeyword = exclusive ? "exclusiveMaximum" : "maximum";
    Check(schema.TryGetProperty(lowerKeyword, out var min) && min.GetInt32() == lower &&
        schema.TryGetProperty(upperKeyword, out var max) && max.GetInt32() == upper &&
        !schema.TryGetProperty(exclusive ? "minimum" : "exclusiveMinimum", out _) &&
        !schema.TryGetProperty(exclusive ? "maximum" : "exclusiveMaximum", out _), "schema uses only the effective numeric bounds: " + schema.GetRawText());
}
var extensionProperties = Resolve(JsonResponse("/extension-stamps")).GetProperty("properties");
var inlineValue = Resolve(extensionProperties.GetProperty("inline")).GetProperty("oneOf").EnumerateArray()
    .Select(c => c.GetProperty("properties")).Single(p => p.GetProperty("mode").GetProperty("enum")[0].GetString() == "value");
Check(inlineValue.GetProperty("mode").GetProperty("format").GetString() == "mode-tag" &&
    inlineValue.GetProperty("message").GetProperty("format").GetString() == "email", "inline nullable properties and discriminators retain their formats");
var inlineEquals = Resolve(extensionProperties.GetProperty("inline")).GetProperty("oneOf").EnumerateArray()
    .Select(c => c.GetProperty("properties")).Single(p => p.GetProperty("mode").GetProperty("enum")[0].GetString() == "equals");
CheckRange(inlineEquals.GetProperty("total"), 2, 6, exclusive: true);
foreach (var key in new[] { "mapped", "inline" })
{
    var alternatives = Resolve(extensionProperties.GetProperty(key)).GetProperty("oneOf");
    Check(alternatives.EnumerateArray().Select(c => c.GetProperty("properties").GetProperty("mode").GetProperty("enum")[0].GetString()).ToHashSet().SetEquals(["value", "equals"]),
        $"extension {key} schemas use their wire tags");
}
foreach (var (schema, note, excluded) in new[]
    {
        (JsonRequest("/projected-defaults"), "writeNote", "read-only-fixture"),
        (JsonResponse("/projected-defaults"), "readNote", "write-only-fixture"),
    })
{
    var properties = Resolve(schema).GetProperty("properties");
    var direct = properties.GetProperty("direct").GetProperty("default");
    var list = properties.GetProperty("list").GetProperty("default")[0];
    var entry = properties.GetProperty("map").GetProperty("default").GetProperty("primary");
    foreach (var value in new[] { direct, list, entry })
        Check(value.EnumerateObject().Select(p => p.Name).ToHashSet().SetEquals(["wire_label", note]) && value.GetProperty("wire_label").GetString() == "demo",
            "defaults use the visibility, HTTP projection and encoded names of the DTO: " + value.GetRawText());
    Check(!properties.GetRawText().Contains(excluded, StringComparison.Ordinal) &&
        !properties.GetProperty("opaque").TryGetProperty("default", out _), "an excluded value is not disclosed, even when its projection is unknown");
    var hasProjectedDefault = properties.GetProperty("writeOnlySecret").TryGetProperty("default", out var projectedDefault);
    Check(excluded == "read-only-fixture" ? !hasProjectedDefault : hasProjectedDefault &&
        projectedDefault.EnumerateObject().Single().Value.GetString() == "public", "omit a default containing a visible secret, but keep the projected default when the secret is not present");
}
void CheckDefaultMetadata<T>(string excluded)
{
    foreach (var property in typeof(T).GetProperties())
    {
        var defaults = property.GetCustomAttributes(typeof(Synthetic.ContractsOpenApi.DefaultJsonAttribute), inherit: false)
            .Cast<Synthetic.ContractsOpenApi.DefaultJsonAttribute>();
        Check(defaults.All(d => !d.Json.Contains(excluded, StringComparison.Ordinal) && !d.Json.Contains("ignored-fixture", StringComparison.Ordinal) &&
            !d.Json.Contains("transport-only-fixture", StringComparison.Ordinal)), "excluded values never reach generated default metadata");
    }
}
CheckDefaultMetadata<ProjectedDefaultsCreate>("read-only-fixture");
CheckDefaultMetadata<ProjectedDefaults>("write-only-fixture");
var projected = Resolve(JsonResponse("/parcel"));
var projectedProperties = projected.GetProperty("properties");
Check(!projectedProperties.TryGetProperty("parcelKey", out _) && !Resolve(JsonRequest("/parcel")).GetProperty("properties").TryGetProperty("parcelKey", out _), "bodyRoot docs do not put transport metadata in JSON");
var display = projectedProperties.GetProperty("display_name");
Check(display.GetProperty("type").GetString() == "string" && !projected.GetProperty("required").EnumerateArray().Any(n => n.GetString() == "display_name"), "optional encoded property is not nullable in OpenAPI");

JsonElement PatchSchema(string path) => Resolve(paths.GetProperty(path).GetProperty("patch").GetProperty("requestBody")
    .GetProperty("content").GetProperty("application/json").GetProperty("schema"));
var patchSchema = PatchSchema("/patch-parcel");
var patchItems = Resolve(Resolve(patchSchema.GetProperty("properties").GetProperty("parts")).GetProperty("items"));
Check(!patchSchema.TryGetProperty("required", out _) && patchItems.GetProperty("required")[0].GetString() == "label" &&
    PatchSchema("/replace-parcel").GetProperty("required").GetArrayLength() == 3, "OpenAPI PATCH optionality preserves required collection items");

var literalProperties = Resolve(JsonResponse("/literals")).GetProperty("properties");
JsonElement[] Cases(string name) => Resolve(literalProperties.GetProperty(name)).GetProperty("oneOf").EnumerateArray().ToArray();
Check(Cases("code").Select(s => s.GetProperty("properties").GetProperty("code").GetProperty("enum")[0].GetInt32()).ToHashSet().SetEquals([1, 2]), "numeric case schemas preserve exact literals");
Check(Cases("flag").Select(s => s.GetProperty("properties").GetProperty("flag").GetProperty("enum")[0].GetBoolean()).ToHashSet().SetEquals([true, false]), "boolean case schemas preserve exact literals");
Check(Cases("marker").Any(s => s.GetProperty("properties").GetProperty("marker").GetProperty("type").GetString() == "null"), "null-only case schema stays null-only");
Check(Cases("tiny").Any(s => (!s.TryGetProperty("properties", out var ps) || !ps.EnumerateObject().Any()) && !s.GetProperty("additionalProperties").GetBoolean()), "empty object case is closed in OpenAPI");
Check(Resolve(JsonRequest("/one")).GetProperty("enum")[0].GetInt32() == 1 && Resolve(JsonResponse("/one")).GetProperty("enum")[0].GetInt32() == 1, "root literal request and response schemas");
Check(paths.GetProperty("/partial-bytes").GetProperty("get").GetProperty("responses").GetProperty("206").GetProperty("content").GetProperty("application/octet-stream").GetProperty("schema").GetProperty("format").GetString() == "binary", "binary schema is on 206");
var slots = Resolve(JsonResponse("/slots")).GetProperty("properties");
var slotTypes = Resolve(slots.GetProperty("choice")).GetProperty("oneOf").EnumerateArray()
    .Select(c => Resolve(c.GetProperty("properties").GetProperty("slot")).GetProperty("type").GetString());
Check(slotTypes.ToHashSet().SetEquals(["integer", "string"]) &&
    Resolve(Resolve(slots.GetProperty("standalone")).GetProperty("properties").GetProperty("slot")).GetProperty("type").ValueKind == JsonValueKind.Array,
    "only the untagged numeric arm excludes numeric strings in OpenAPI");
var literalHeaderSchemas = paths.GetProperty("/fixed-primitives").GetProperty("get").GetProperty("parameters").EnumerateArray()
    .ToDictionary(p => p.GetProperty("name").GetString()!, p => p);
Check(literalHeaderSchemas.Values.All(p => p.GetProperty("required").GetBoolean()) &&
    literalHeaderSchemas["X-Count"].GetProperty("schema").GetProperty("enum")[0].GetInt32() == 7 &&
    literalHeaderSchemas["X-Ready"].GetProperty("schema").GetProperty("enum")[0].GetBoolean(), "fixed primitive header schemas keep their JSON types and literal enums");
async Task<(HttpStatusCode Status, string Body)> Phases(string path)
{
    using var response = await client.GetAsync(path);
    return (response.StatusCode, await response.Content.ReadAsStringAsync());
}
var phased = await Phases("/phases/in-progress?required=done&stage=done&stages=in-progress&stages=done");
Check(phased.Status == HttpStatusCode.OK && phased.Body == "InProgress|Done|Done|InProgress,Done", "an enum parameter is read by its wire value: " + phased.Body);
var omitted = await Phases("/phases/done?required=in-progress");
Check(omitted.Status == HttpStatusCode.OK && omitted.Body == "Done||InProgress|", "a parameter left out is null: " + omitted.Body);
Check((await Phases("/phases/InProgress?required=done")).Status == HttpStatusCode.BadRequest, "the name of the member is not a wire value (path)");
Check((await Phases("/phases/done?required=Done")).Status == HttpStatusCode.BadRequest, "the name of the member is not a wire value (query)");
Check((await Phases("/phases/done?required=done&stage=other")).Status == HttpStatusCode.BadRequest, "a value the contract does not list is refused");
Check((await Phases("/phases/done?required=done&stages=done&stages=nope")).Status == HttpStatusCode.BadRequest, "one bad entry of a list is refused");
Check((await Phases("/phases/done")).Status == HttpStatusCode.BadRequest, "a required enum parameter that is missing is refused");
Check((await Phases("/phases/done?required=done&level=3")).Status == HttpStatusCode.OK, "a literal query parameter that matches is accepted");
Check((await Phases("/phases/done?required=done&level=4")).Status == HttpStatusCode.BadRequest, "a literal query parameter with another value is refused");
Check((await Phases("/phases/done?required=done&tags=a&tags=a")).Status == HttpStatusCode.OK, "a list of one literal that matches is accepted");
Check((await Phases("/phases/done?required=done&tags=a&tags=zzz")).Status == HttpStatusCode.BadRequest, "an entry of a list of one literal that differs is refused");
Check((await Phases("/lit/x")).Status == HttpStatusCode.OK, "a request with no Accept is not refused for it");
Check((await Phases("/lit/y")).Status == HttpStatusCode.BadRequest, "a path parameter of one literal is checked");
Check((await Phases("/pathlit/2/true")).Status == HttpStatusCode.OK, "path parameters of a number and a boolean literal that match are accepted");
Check((await Phases("/pathlit/3/true")).Status == HttpStatusCode.BadRequest && (await Phases("/pathlit/2/false")).Status == HttpStatusCode.BadRequest, "path parameters of a literal that differ are refused");
using var wrongMode = new HttpRequestMessage(HttpMethod.Get, "/phases/done?required=done");
wrongMode.Headers.Add("X-Mode", "exclude");
Check((await client.SendAsync(wrongMode)).StatusCode == HttpStatusCode.BadRequest, "an optional literal header with another value is refused");
var ticket = schemas.EnumerateObject().Single(item => item.Name.EndsWith("Ticket", StringComparison.Ordinal)).Value.GetProperty("properties");
Check(ticket.GetProperty("id").GetProperty("format").GetString() == "uuid" && ticket.GetProperty("link").GetProperty("format").GetString() == "uri" &&
    ticket.GetProperty("contact").GetProperty("format").GetString() == "email" && ticket.GetProperty("contact").GetProperty("maxLength").GetInt32() == 100,
    "a property that is text with a format says the format in its schema, with the limits it has");
Check(ticket.GetProperty("home").GetProperty("format").GetString() == "uri", "a url is text with the format uri");
Check(!ticket.GetProperty("first").TryGetProperty("format", out _) && !ticket.GetProperty("second").TryGetProperty("format", out _) &&
    ticket.GetProperty("shared").GetProperty("format").GetString() == "uri" && ticket.GetProperty("overrideFormat").GetProperty("format").GetString() == "navigation" &&
    ticket.GetProperty("externalId").GetProperty("format").GetString() == "uuid", "union formats are shared or explicitly declared, not chosen by order");
string NumberType(JsonElement schema) => schema.GetProperty("type").ValueKind == JsonValueKind.Array ? schema.GetProperty("type").EnumerateArray().Select(item => item.GetString()!).Single(name => name is not ("string" or "null")) : schema.GetProperty("type").GetString()!;
Check(!ticket.GetProperty("count").TryGetProperty("format", out _) && NumberType(ticket.GetProperty("count")) == "integer",
    "an integer the contract gives no format has none, though the C# type is a long");
foreach (var (property, format) in new[]
    {
        ("small", "int32"), ("narrow8", "int8"), ("narrow16", "int16"), ("unsigned8", "uint8"), ("unsigned16", "uint16"),
        ("unsigned32", "uint32"), ("unsigned64", "uint64"), ("single", "float"), ("double", "double"), ("decimal", "decimal"), ("wideDecimal", "decimal128"),
    })
    Check(ticket.GetProperty(property).GetProperty("format").GetString() == format, "property " + property + " uses TypeSpec's numeric format");
Check(!ticket.GetProperty("genericFloat").TryGetProperty("format", out _) && !ticket.GetProperty("genericNumeric").TryGetProperty("format", out _),
    "the generic float and numeric scalars do not take the CLR format");
Check(ticket.GetProperty("bounded").GetProperty("maximum").GetDouble() == 1e21, "the large bound of a nullable scalar is emitted and compiles");
var wideCounter = ticket.GetProperty("wideCounter");
Check(wideCounter.GetProperty("minimum").GetDouble() == -1e20 && wideCounter.GetProperty("maximum").GetDouble() == 1e20,
    "inherited integer bounds beyond the CLR integer range still compile and appear in the schema");
RangeAttribute AttributeRange<T>(string property) => (RangeAttribute)typeof(T).GetProperty(property)!
    .GetCustomAttributes(typeof(RangeAttribute), inherit: false).Single();
const ulong exactUnsignedLower = ulong.MaxValue - 2;
var unsignedAttribute = AttributeRange<Ticket>(nameof(Ticket.PreciseUnsigned));
var unsignedSchema = ticket.GetProperty("preciseUnsigned");
Check(!unsignedAttribute.IsValid(exactUnsignedLower) && unsignedAttribute.IsValid(exactUnsignedLower + 1) && unsignedAttribute.IsValid(ulong.MaxValue) &&
    unsignedSchema.GetProperty("exclusiveMinimum").GetUInt64() == exactUnsignedLower && unsignedSchema.GetProperty("maximum").GetUInt64() == ulong.MaxValue,
    "an unsigned body bound beyond double precision is exact in validation and the schema");
var clippedAttribute = AttributeRange<Ticket>(nameof(Ticket.ClippedCounter));
var clippedSchema = ticket.GetProperty("clippedCounter");
Check(!clippedAttribute.IsValid(9007199254740993L) && clippedAttribute.IsValid(9007199254740994L) && clippedAttribute.IsValid(long.MaxValue) &&
    clippedSchema.GetProperty("exclusiveMinimum").GetInt64() == 9007199254740993L && clippedSchema.GetProperty("maximum").GetDecimal() == 100000000000000000000m,
    "a redundant out-of-domain bound is clipped only for CLR validation, not in the schema");
CheckRange(ticket.GetProperty("measured"), 3, 9, exclusive: true);
CheckRange(ticket.GetProperty("measuredInclusive"), 0, 12, exclusive: false);
var ticketHeader = paths.GetProperty("/tickets").GetProperty("post").GetProperty("responses").GetProperty("200")
    .GetProperty("headers").GetProperty("X-Ticket-Count").GetProperty("schema");
CheckRange(ticketHeader, 3, 9, exclusive: true);
Check(NumberType(ticket.GetProperty("code")) == "integer" && !ticket.GetProperty("code").TryGetProperty("format", out _) &&
    ticket.GetProperty("code").GetProperty("enum")[0].GetInt32() == 409, "a whole-number literal is an integer, with no format");
Check(NumberType(ticket.GetProperty("exponent")) == "integer" && ticket.GetProperty("exponent").GetProperty("enum")[0].GetDouble() == 1.25e21 &&
    NumberType(ticket.GetProperty("smallFraction")) == "number", "exponent notation does not determine whether a literal is an integer");
Check(!ticket.GetProperty("tag").TryGetProperty("minLength", out _) && ticket.GetProperty("tag").GetProperty("maxLength").GetInt32() == 20 &&
    ticket.GetProperty("explicitMin").GetProperty("minLength").GetInt32() == 0 && ticket.GetProperty("explicitMin").GetProperty("maxLength").GetInt32() == 20,
    "an absent minimum differs from an explicit zero");
Check(ticket.GetProperty("maxClrLength").GetProperty("maxLength").GetInt32() == int.MaxValue, "the largest representable property length is accepted");
var pageParameters = paths.GetProperty("/pages").GetProperty("get").GetProperty("parameters").EnumerateArray().ToDictionary(item => item.GetProperty("name").GetString()!);
Check(pageParameters["limit"].GetProperty("schema").GetProperty("default").GetInt32() == 50 && pageParameters["kind"].GetProperty("schema").GetProperty("default").GetString() == "all",
    "a parameter that states a default says it in the document");
var pager = paths.GetProperty("/pager").GetProperty("get").GetProperty("parameters").EnumerateArray()
    .ToDictionary(item => item.GetProperty("name").GetString()!, item => item.GetProperty("schema"));
void NullableType(JsonElement schema, string type) => Check(schema.GetProperty("type").EnumerateArray().Select(item => item.GetString()).ToHashSet().SetEquals(["null", type]),
    "the schema allows null and " + type + ": " + schema.GetRawText());
void NullableEnum(JsonElement schema, string type, params string[] values)
{
    NullableType(schema, type);
    Check(schema.GetProperty("enum").EnumerateArray().Select(item => item.GetRawText()).ToHashSet().SetEquals([..values, "null"]),
        "the enum also allows null: " + schema.GetRawText());
}
Check(pager["narrow"].GetProperty("format").GetString() == "int16" && pager["decimal"].GetProperty("format").GetString() == "decimal128" &&
    !pager["genericFloat"].TryGetProperty("format", out _) && pager["bounded"].GetProperty("maximum").GetDouble() == 1e21,
    "query schemas share numeric formats and can carry an inherited exponent bound");
Check(pager["maxClrItems"].GetProperty("maxItems").GetInt32() == int.MaxValue, "the largest representable query item count is accepted");
CheckRange(pager["measured"], 0, 12, exclusive: true);
var preciseAttribute = AttributeRange<PagerRequest>(nameof(PagerRequest.Precise));
var preciseSchema = pager["precise"];
Check(!preciseAttribute.IsValid(9007199254740992L) && preciseAttribute.IsValid(9007199254740993L) && !preciseAttribute.IsValid(9007199254740994L) &&
    preciseSchema.GetProperty("exclusiveMinimum").GetInt64() == 9007199254740992L && preciseSchema.GetProperty("exclusiveMaximum").GetInt64() == 9007199254740994L &&
    !preciseSchema.TryGetProperty("minimum", out _) && !preciseSchema.TryGetProperty("maximum", out _),
    "the exact signed query range accepts its one interior integer and excludes both edges in validation and the schema");
foreach (var name in new[] { "token", "today", "encodedAt" })
    Check(!pager[name].TryGetProperty("default", out _), "the query does not advertise an unsafe or unrepresentable default: " + name);
NullableType(pager["after"], "string");
// Microsoft.OpenApi 2.0 cannot distinguish a null JsonNode default from no default when writing the document.
Check(!pager["after"].TryGetProperty("default", out var nullQueryDefault) || nullQueryDefault.ValueKind == JsonValueKind.Null,
    "an explicit query null default is never written as a string or another value");
NullableType(pager["codes"], "array");
NullableEnum(pager["stage"], "string", "\"in-progress\"", "\"done\"");
NullableEnum(pager["text"], "string", "\"all\"");
NullableEnum(pager["number"], "integer", "3");
Check(pager["big"].GetProperty("default").GetInt64() == 9007199254740993 && pager["codes"].GetProperty("default").GetArrayLength() == 2 &&
    pager["limits"].GetProperty("default")[0].GetInt64() == 9007199254740993, "query defaults keep exact numbers and arrays");
var page = schemas.EnumerateObject().Single(item => item.Name.EndsWith("Page", StringComparison.Ordinal)).Value.GetProperty("properties");
var pageNext = page.GetProperty("next");
Check(pageNext.GetProperty("minLength").GetInt32() == 1 && pageNext.GetProperty("maxLength").GetInt32() == 2048 && pageNext.GetProperty("format").GetString() == "cursor",
    "the limits and format of a scalar behind T | null are kept: " + pageNext.GetRawText());
NullableEnum(Resolve(page.GetProperty("stage")), "string", "\"in-progress\"", "\"done\"");
NullableEnum(page.GetProperty("nullableLiteral"), "integer", "3");
JsonElement Default(string property) => page.GetProperty(property).GetProperty("default");
foreach (var name in new[] { "token", "credential", "protectedSettings", "protectedList", "protectedMap", "typedPublic", "containerPublic", "aliasedPublic",
    "publicList", "publicMap", "publicSpread", "fromIntersection", "fromIntersectionSpread", "fromComposition", "fromCompositionSpread",
    "today", "encodedAt", "offsetTime", "overpreciseTime" })
    Check(!page.GetProperty(name).TryGetProperty("default", out _), "the property does not advertise an unsafe or unrepresentable default: " + name);
Check(!openApiFirst.Contains("secret-default-fixture-", StringComparison.Ordinal), "no secret fixture value reaches OpenAPI");
Check(Default("date").Deserialize<DateOnly>() == new DateOnly(2024, 1, 1) &&
    Default("unencodedAt").GetDateTimeOffset() == new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero), "ordinary static dates have ISO text defaults");
Check(Default("time").Deserialize<TimeOnly>() == new TimeOnly(12, 34) && pager["time"].GetProperty("default").Deserialize<TimeOnly>() == new TimeOnly(12, 34) &&
    Default("preciseTime").Deserialize<TimeOnly>() == new TimeOnly(12, 34, 56).Add(TimeSpan.FromTicks(1234567)),
    "advertised minute-only and fractional times can be deserialized by .NET");
Check(Default("visiblePublic").Deserialize<PublicSettings>() is { Token: "visible-fixture" } &&
    Default("visibleList")[0].Deserialize<PublicSettings>() is { Token: "visible-fixture" }, "known public constant aliases still advertise their defaults");
Check(!Default("flag").GetBoolean() && Default("labels")[0].GetString() == "all" && Default("stage").GetString() == "in-progress" &&
    Default("plainStage").GetString() == "done", "defaults preserve booleans, arrays and enum wire values");
Check(!page.GetProperty("nullableText").TryGetProperty("default", out var nullPropertyDefault) || nullPropertyDefault.ValueKind == JsonValueKind.Null,
    "an explicit property null default is never written as a string or another value");
Check(Default("amount").GetDecimal() == 100000000000000000000m && Default("bigUnsigned").GetUInt64() == ulong.MaxValue && Default("bigSigned").GetInt64() == 9007199254740993 &&
    Default("ratio").GetRawText() == "0.1234567890123456789012345678" && Default("exponentValue").GetDouble() == 1.25e-8, "property defaults keep exact JSON numeric tokens");
const string unicodeDefault = "a\u0085b\u2028c\u2029d";
Check(Default("unicode").GetString() == unicodeDefault && pager["unicode"].GetProperty("default").GetString() == unicodeDefault,
    "property and query defaults retain Unicode line separators without breaking C# quoting");
Check(Default("signedDecimal").GetDecimal() == 0.1m && Default("paddedDecimal").GetDecimal() == 2.5m &&
    Default("constantValue").GetDouble() == 1.25e-8 && pager["tiny"].GetProperty("default").GetDouble() == 1.25e-8 &&
    Default("nestedConstants").GetProperty("values").EnumerateArray().All(item => item.GetDouble() == 1.25e-8),
    "numeric defaults normalize TypeSpec spellings and retain the original value of referenced constants");
Check(Default("boxed").Deserialize<TaggedDefault>(web) is TaggedDefault.Item { Value.Limit: 9007199254740993 } &&
    Default("gauge").Deserialize<Gauge>(web) is Gauge.Count { Value: 7 } &&
    Default("emptyGauge").Deserialize<GaugeOrEmpty>(web) is GaugeOrEmpty.Empty { Value: null } &&
    Default("nullablePayload").Deserialize<OptionalReading>(web) is OptionalReading.Count { Value: null },
    "boxed defaults deserialize as their tagged object, scalar and nullable cases");
Check(Default("flat").Deserialize<Flat>(web) is Flat.Square { Value.Side: 2 } &&
    Default("declaredFlat").Deserialize<Flat>(web) is Flat.Round { Value.Radius: 5 }, "unboxed defaults add the tag only when the payload does not already declare it");
var nestedGauges = Default("nestedGauges").Deserialize<Dictionary<string, Gauge?>>(web);
Check(nestedGauges is not null && nestedGauges["first"] is Gauge.Count { Value: 7 } && nestedGauges["second"] is null,
    "nested nullable union defaults distinguish a tagged payload from a whole null value");
var threshold = Default("thresholds")[0];
Check(threshold.GetProperty("raw_limit").GetInt64() == 9007199254740993 && threshold.GetProperty("weights")[0].GetDecimal() == 100000000000000000000m &&
    threshold.GetProperty("weights")[1].GetDecimal() == 0.1m && Default("settings").GetProperty("primary").GetProperty("raw_limit").GetInt64() == 9007199254740993,
    "nested default values keep encoded names and exact numbers");
Check(Default("preferred").GetProperty("raw_limit").GetInt64() == 9007199254740993 && !Resolve(page.GetProperty("unconfigured")).TryGetProperty("default", out _),
    "a default belongs to its property, not the shared schema");
Check(JsonSerializer.Deserialize<Page>("""{"next":null}""", web) is { Flag: null, Amount: null, Stage: { HasValue: false }, Labels: null }, "schema defaults do not initialize DTOs");
Check(JsonSerializer.Deserialize<Page>("""{"next":null,"nullableLiteral":3,"stage":"done"}""", web) is { NullableLiteral: { HasValue: true, Value: 3 }, Stage: { HasValue: true, Value: Phase.Done } },
    "optional nullable literal numbers and enums keep their converters");
Check(JsonSerializer.Deserialize<Page>("""{"next":null,"nullableLiteral":null,"stage":null}""", web) is { NullableLiteral: { HasValue: true, Value: null }, Stage: { HasValue: true, Value: null } },
    "explicit null is tracked by literal and enum properties");
Reject<JsonException>(() => JsonSerializer.Deserialize<Page>("""{"next":null,"nullableLiteral":"3"}""", web));
using var paged = await client.GetAsync("/pager");
Check(paged.IsSuccessStatusCode, "schema defaults do not initialize omitted query values");

// A uuid path parameter is constrained in the route (a segment that is not a uuid is a 404 of the route); the document keeps the contract's path.
using (var notUuid = await client.PutAsJsonAsync("/holders/not-a-guid", new { key = "k", ids = new[] { "11111111-1111-4111-8111-111111111111" } }))
{
    Check(notUuid.StatusCode == System.Net.HttpStatusCode.NotFound, "a path segment that is not a uuid is a 404 of the route: " + (int)notUuid.StatusCode);
}
using (var uuid = await client.PutAsJsonAsync("/holders/11111111-1111-4111-8111-111111111111", new { key = "k", ids = new[] { "11111111-1111-4111-8111-111111111111" } }))
{
    Check(uuid.StatusCode == System.Net.HttpStatusCode.OK, "a uuid segment reaches the endpoint: " + (int)uuid.StatusCode);
}
Check(paths.TryGetProperty("/holders/{holderId}", out var holderPath), "the document names the route without its constraint");
Check(holderPath.GetProperty("put").GetProperty("description").GetString() == "Stores a holder; the holder id of the route is a uuid.", "the @doc of the operation is its description");
var holderOperation = holderPath.GetProperty("put");
var holderIn = Resolve(holderOperation.GetProperty("requestBody").GetProperty("content").GetProperty("application/json").GetProperty("schema")).GetProperty("properties");
var holderOut = Resolve(holderOperation.GetProperty("responses").GetProperty("200").GetProperty("content").GetProperty("application/json").GetProperty("schema")).GetProperty("properties");
Check(holderIn.GetProperty("key").GetProperty("writeOnly").GetBoolean(), "writeOnly of a property is in its schema");
Check(holderOut.GetProperty("id").GetProperty("readOnly").GetBoolean(), "a property visible only on read is readOnly");
Check(!holderOut.GetProperty("trace").TryGetProperty("readOnly", out _), "a property a client may also send as a query is not readOnly");
Check(holderIn.GetProperty("ids").GetProperty("uniqueItems").GetBoolean() && holderIn.GetProperty("ids").GetProperty("items").GetProperty("format").GetString() == "uuid", "a list says its items are uuid and distinct");
Check(holderIn.GetProperty("maybeIds").GetProperty("items").GetProperty("format").GetString() == "uuid", "a list that may be null says its items are uuid");
Check(holderIn.GetProperty("nestedIds").GetProperty("items").GetProperty("format").GetString() == "uuid", "a list that is a nullable alias that may be null again says its items are uuid");
Check(Resolve(holderIn.GetProperty("refs")).GetProperty("oneOf").EnumerateArray().Count(branch => branch.GetProperty("properties").GetProperty("value").GetProperty("items").GetProperty("format").GetString() == "uuid") == 2, "each array case of a tagged union keeps the item format");
Check(holderIn.GetProperty("twice").GetProperty("items").GetProperty("format").GetString() == "uuid", "two branches that resolve to the same list keep the item format");
Check(holderIn.GetProperty("ids").GetProperty("description").GetString() == "Distinct holder ids.", "the @doc of a property is its description");
var holdersQuery = paths.GetProperty("/holders").GetProperty("get").GetProperty("parameters").EnumerateArray().Single(parameter => parameter.GetProperty("name").GetString() == "ids");
Check(holdersQuery.GetProperty("schema").GetProperty("items").GetProperty("format").GetString() == "uuid", "the items of an exploded query list say they are uuid");
var longQuery = paths.GetProperty("/holders").GetProperty("get").GetProperty("parameters").EnumerateArray().Single(parameter => parameter.GetProperty("name").GetString() == "longIds");
Check(longQuery.GetProperty("schema").GetProperty("items").GetProperty("format").GetString() == "uuid", "a list item scalar with a length too large for the output is not refused when only its format is asked");
var kindHeader = paths.GetProperty("/holder-kind").GetProperty("get").GetProperty("parameters").EnumerateArray().Single(parameter => parameter.GetProperty("name").GetString() == "X-Holder-Kind");
Check(kindHeader.GetProperty("description").GetString() == "Fixes the kind of the holder.", "the @doc of a fixed request header is its description");
using (var compact = await client.PutAsJsonAsync("/holders/11111111111141118111111111111111", new { key = "k", ids = new[] { "11111111-1111-4111-8111-111111111111" } }))
{
    // The route constraint is ASP.NET Core's `guid`, which reads the compact form of a GUID too; a segment it does not read does not match the route.
    Check(compact.StatusCode == System.Net.HttpStatusCode.OK, "the guid route constraint admits the compact form of a GUID: " + (int)compact.StatusCode);
}
Check(JsonSerializer.Deserialize<NumberLists>("[null]", web) is NumberLists.Nullable { Value: [null] },
    "CLR Nullable<int> distinguishes nullable items from strict integer items");
Check(JsonSerializer.Deserialize<BranchListsCreateOrUpdate>("[null]", web) is BranchListsCreateOrUpdate.Nullable { Value: [null] },
    "the generated union-item guard distinguishes nullable items from strict union items");
foreach (var kind in new[] { "ids", "keys" })
{
    // Cases of one C# type are told apart by the tag, so each is read and written as the case it is.
    using var tagged = await client.PutAsJsonAsync("/holders/11111111-1111-4111-8111-111111111111", new { key = "k", ids = new[] { "11111111-1111-4111-8111-111111111111" }, refs = new { kind, value = new[] { "22222222-2222-4222-8222-222222222222" } } });
    Check(tagged.StatusCode == System.Net.HttpStatusCode.OK, "a tagged union case " + kind + " with a list is read: " + (int)tagged.StatusCode);
    var answer = JsonDocument.Parse(await tagged.Content.ReadAsStringAsync()).RootElement;
    Check(!answer.TryGetProperty("key", out _), "a property the client only writes is not in the answer, whose model does not have it: " + answer);
    var echoed = answer.GetProperty("refs");
    Check(echoed.GetProperty("kind").GetString() == kind && echoed.GetProperty("value")[0].GetString() == "22222222-2222-4222-8222-222222222222", "the case " + kind + " is written back as itself: " + echoed);
}
void CheckPropertyFlags(JsonElement document)
{
    var components = document.GetProperty("components").GetProperty("schemas");
    var operation = document.GetProperty("paths").GetProperty("/metadata").GetProperty("post");
    var input = ResolveIn(operation.GetProperty("requestBody").GetProperty("content").GetProperty("application/json").GetProperty("schema"), components).GetProperty("properties");
    var output = ResolveIn(operation.GetProperty("responses").GetProperty("200").GetProperty("content").GetProperty("application/json").GetProperty("schema"), components).GetProperty("properties");
    var original = output.GetProperty("original");
    Check(original.GetProperty("description").GetString() == "Original metadata.", "@doc stays on the read-only property itself");
    if (original.TryGetProperty("allOf", out var reference))
        Check(!reference[0].TryGetProperty("description", out _), "@doc is not duplicated on the wrapped reference");
    Check(!ResolveIn(original, components).TryGetProperty("description", out _), "@doc does not change the reused component");
    var ordinaryInput = input.GetProperty("ordinary");
    Check(!ordinaryInput.TryGetProperty("uniqueItems", out _) && !ResolveIn(ordinaryInput, components).TryGetProperty("uniqueItems", out _),
        "uniqueItems is ignored on a non-array property and its component");
    var hasReferencedProperty = false;
    foreach (var (site, plain, flag) in new[]
    {
        (input.GetProperty("submission"), input.GetProperty("ordinary"), "writeOnly"),
        (output.GetProperty("original"), output.GetProperty("ordinary"), "readOnly"),
        (output.GetProperty("originalMode"), output.GetProperty("mode"), "readOnly"),
    })
    {
        Check(site.TryGetProperty(flag, out var marked) && marked.GetBoolean(), flag + " is on the property use: " + site);
        var ordinary = ResolveIn(plain, components);
        Check(!plain.TryGetProperty(flag, out _) && !ordinary.TryGetProperty(flag, out _),
            flag + " does not change an unmarked property or its component: " + ordinary);
        var underlying = ResolveIn(site, components);
        if (site.TryGetProperty("$ref", out _) || site.TryGetProperty("allOf", out _))
        {
            hasReferencedProperty = true;
            Check(!underlying.TryGetProperty(flag, out _), flag + " does not change the referenced schema: " + underlying);
        }
        var shape = underlying.TryGetProperty("enum", out _) ? "enum" : "properties";
        Check(JsonElement.DeepEquals(underlying.GetProperty(shape), ordinary.GetProperty(shape)),
            flag + " use still describes the same underlying type");
    }
    Check(hasReferencedProperty, "this fixture exercises a flagged property that references a component");
}
Check(!typeof(MetadataInput).GetProperty(nameof(MetadataInput.Ordinary))!.IsDefined(typeof(Synthetic.ContractsOpenApi.UniqueItemsAttribute), false),
    "non-array properties do not get a UniqueItems attribute");
void CheckProfileSchema(JsonElement document)
{
    var components = document.GetProperty("components").GetProperty("schemas");
    var schema = document.GetProperty("paths").GetProperty("/profile").GetProperty("patch")
        .GetProperty("requestBody").GetProperty("content").GetProperty("application/json").GetProperty("schema");
    var body = ResolveIn(schema, components);
    var properties = body.GetProperty("properties");
    Check(properties.EnumerateObject().Select(p => p.Name).Order().SequenceEqual(new[] { "count", "name", "note", "part" }) && !body.TryGetProperty("required", out _),
        "presence does not add fields or make a property required");
    foreach (var (name, type) in new[] { ("name", "string"), ("count", "integer") })
    {
        var types = ResolveIn(properties.GetProperty(name), components).GetProperty("type").EnumerateArray().Select(t => t.GetString()).ToArray();
        Check(types.Contains(type) && types.Contains("null"), name + " is the wire type or null");
    }
    var nameProperty = ResolveIn(properties.GetProperty("name"), components);
    Check(nameProperty.GetProperty("description").GetString() == "The replacement name." && nameProperty.GetProperty("minLength").GetInt32() == 2 &&
        nameProperty.GetProperty("maxLength").GetInt32() == 5 && nameProperty.GetProperty("pattern").GetString() == "^[a-z]+$" && nameProperty.GetProperty("writeOnly").GetBoolean(),
        "optional text keeps its constraints, use-site metadata, and description");
    var part = ResolveIn(properties.GetProperty("part"), components).GetProperty("properties");
    var list = ResolveIn(part.GetProperty("clearableBranches"), components);
    Check(list.GetProperty("minItems").GetInt32() == 1 && list.GetProperty("maxItems").GetInt32() == 2 && !list.TryGetProperty("minLength", out _),
        "optional arrays keep item count bounds");
    CheckOptionalDetails(part, components);
    var strictItems = ResolveIn(part.GetProperty("strict"), components).GetProperty("items");
    var looseItems = ResolveIn(part.GetProperty("loose"), components).GetProperty("items");
    Check(strictItems.GetProperty("type").GetString() == "string" && looseItems.GetProperty("type").EnumerateArray().Any(t => t.GetString() == "null"),
        "nullable string items have a distinct schema from non-nullable string items");
    var recursive = ResolveIn(part.GetProperty("next"), components).GetProperty("anyOf");
    Check(ResolveIn(recursive[0], components).GetProperty("properties").TryGetProperty("next", out _), "the optional wrapper does not truncate recursive schemas");
    var unicode = ResolveIn(part.GetProperty("cafe"), components).GetProperty("anyOf")[0];
    Check(ResolveIn(unicode, components).GetProperty("properties").TryGetProperty("label", out _) &&
        System.Text.RegularExpressions.Regex.IsMatch(unicode.GetProperty("$ref").GetString()!.Split('/')[^1], "^[a-zA-Z0-9._-]+$"),
        "optional schema references for Unicode types use valid component keys");
}
static void CheckOptionalDetails(JsonElement part, JsonElement components, bool openApi30 = false)
{
    JsonElement ValueOf(string name) => ResolveIn(ResolveIn(part.GetProperty(name), components).GetProperty("anyOf")[0], components);
    bool DeclaresNull(JsonElement schema)
    {
        if (!schema.TryGetProperty("type", out var type)) return false;
        if (!openApi30) return type.GetRawText().Contains("\"null\"", StringComparison.Ordinal);
        return type.ValueKind == JsonValueKind.String && type.GetString() is "string" or "number" or "integer" or "boolean" or "object" or "array" &&
            schema.TryGetProperty("nullable", out var nullable) && nullable.GetBoolean();
    }
    bool OnlyNull(JsonElement schema) => DeclaresNull(schema) &&
        (schema.GetProperty("type").GetRawText() == "\"null\"" || schema.TryGetProperty("enum", out var values) &&
            values.GetArrayLength() == 1 && values[0].ValueKind == JsonValueKind.Null);
    bool HasAlternative(JsonElement site, Func<JsonElement, bool> predicate)
    {
        var value = ResolveIn(site, components);
        return predicate(value) || new[] { "anyOf", "oneOf" }.Any(key => value.TryGetProperty(key, out var choices) &&
            choices.EnumerateArray().Any(choice => HasAlternative(choice, predicate)));
    }
    bool AllowsNull(JsonElement site) => DeclaresNull(ResolveIn(site, components)) || HasAlternative(site, OnlyNull);
    foreach (var details in new[] { ValueOf("details"), ResolveIn(ValueOf("history").GetProperty("items"), components) })
    {
        var fields = details.GetProperty("properties");
        foreach (var name in new[] { "text", "count", "child", "list", "branch", "phase" })
        {
            var field = fields.GetProperty(name);
            Check(details.GetProperty("required").EnumerateArray().Any(r => r.GetString() == name) && AllowsNull(field),
                $"required {name} inside an Optional value remains nullable: {field}");
        }
        if (openApi30) CheckWebNumber30(ResolveIn(fields.GetProperty("count"), components));
        Check(HasAlternative(fields.GetProperty("child"), s => s.TryGetProperty("properties", out var p) && p.TryGetProperty("label", out _)),
            "restoring null keeps the object alternative");
        foreach (var member in new[] { "length", "sprig_id" })
            Check(HasAlternative(fields.GetProperty("branch"), s => s.TryGetProperty("properties", out var p) && p.TryGetProperty(member, out _)),
                "restoring null keeps the union alternative with " + member);
        Check(!AllowsNull(fields.GetProperty("strictChild")), "adding null at one use does not make the shared child schema nullable");
    }
}
static void CheckWebNumber30(JsonElement number)
{
    var choices = number.GetProperty("anyOf").EnumerateArray().ToArray();
    Check(choices.Length == 3 && choices.Any(s => s.GetProperty("type").GetString() == "integer") &&
        choices.Any(s => s.GetProperty("type").GetString() == "string" && s.TryGetProperty("pattern", out _)) &&
        choices.Any(s => s.GetProperty("type").GetString() == "string" && s.TryGetProperty("nullable", out var nullable) && nullable.GetBoolean() &&
            s.GetProperty("enum")[0].ValueKind == JsonValueKind.Null), "OpenAPI 3.0 keeps typed numeric, quoted numeric and null alternatives");
}
CheckPropertyFlags(doc.RootElement);
CheckProfileSchema(doc.RootElement);
using (var feResponse = await client.GetAsync("/openapi/fe.json"))
{
    var feText = await feResponse.Content.ReadAsStringAsync();
    Check(feResponse.IsSuccessStatusCode && feText.Contains("\"/ping\"", StringComparison.Ordinal), "the FastEndpoints.OpenApi document describes every operation, including one with no parameter and no body: " + (int)feResponse.StatusCode);
    Check(!feText.Contains("secret-default-fixture-", StringComparison.Ordinal), "no secret fixture value reaches FastEndpoints.OpenApi");
    using var feDocument = JsonDocument.Parse(feText);
    CheckPropertyFlags(feDocument.RootElement);
    CheckProfileSchema(feDocument.RootElement);
}
using (var v30 = JsonDocument.Parse(await client.GetStringAsync("/openapi/v30.json")))
{
    var document = v30.RootElement;
    var components = document.GetProperty("components").GetProperty("schemas");
    Check(components.EnumerateObject().Any(c => c.Name.StartsWith("TypeSpec.OptionalValue.Custom.", StringComparison.Ordinal)),
        "custom component IDs are honored without disabling completion");
    var patch = document.GetProperty("paths").GetProperty("/profile").GetProperty("patch");
    var body = ResolveIn(patch.GetProperty("requestBody").GetProperty("content").GetProperty("application/json").GetProperty("schema"), components);
    var properties = body.GetProperty("properties");
    CheckWebNumber30(ResolveIn(properties.GetProperty("count"), components));
    var part = ResolveIn(properties.GetProperty("part"), components).GetProperty("properties");
    CheckOptionalDetails(part, components, openApi30: true);
    var branch = ResolveIn(part.GetProperty("clearableBranch"), components);
    var nullCase = branch.GetProperty("anyOf").EnumerateArray().Single(s => s.TryGetProperty("nullable", out var n) && n.GetBoolean());
    Check(nullCase.GetProperty("type").GetString() == "string" && nullCase.GetProperty("enum")[0].ValueKind == JsonValueKind.Null,
        "an optional complex property has a null-only branch in OpenAPI 3.0");
}

Console.WriteLine("wire and OpenAPI regressions passed");

public sealed class CustomOptionalProfileConverter : System.Text.Json.Serialization.JsonConverter<Synthetic.Utils.Optional<ProfilePartUpdate?>>
{
    public override Synthetic.Utils.Optional<ProfilePartUpdate?> Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        => reader.GetString() == "profile-id" ? new(null) : throw new JsonException();

    public override void Write(Utf8JsonWriter writer, Synthetic.Utils.Optional<ProfilePartUpdate?> value, JsonSerializerOptions options)
        => writer.WriteStringValue("profile-id");
}

public sealed class PatchProfileEndpoint : PatchProfileEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PatchProfileResult> AnswerAsync(PatchProfileRequest request, CancellationToken ct)
    {
        var state = request.Body!.Name.TryGetValue(out var name) ? name ?? "null" : "absent";
        return Task.FromResult<PatchProfileResult>(new PatchProfileResult.NoContent(state));
    }
}

public sealed class NeedsEndpoint : NeedsEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<NeedsResult> AnswerAsync(NeedsRequest request, CancellationToken ct) => Task.FromResult<NeedsResult>(request.Q == "left-out"
        ? new NeedsResult.Ok(new Reading { N = 1 })
        : new NeedsResult.Ok(new Reading { N = 1 }, "yes"));
}

public sealed class MediaEndpoint : ApiEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<ApiResult> AnswerAsync(ApiRequest request, CancellationToken ct) => Task.FromResult<ApiResult>(request.Form switch
    {
        "json" => new ApiResult.OkJson(new Widget { Count = 3 }, Note.ABC, 7),
        "text" => new ApiResult.OkTextPlain("three", "text"),
        "problem" => new ApiResult.ConflictProblemJson(new Fault { Message = "problem" }, "first"),
        _ => new ApiResult.ConflictJson(new Widget { Count = 4 }, "last"),
    });
}

public sealed class NullableEndpoint : MaybeEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<MaybeResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<MaybeResult>(new MaybeResult.OkVndWidgetJson(null));
}

public sealed class NullableNumberEndpoint : MaybeNumberEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<MaybeNumberResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<MaybeNumberResult>(new MaybeNumberResult.Ok(null));
}

public sealed class RangeEndpoint : RangesEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task OnMissingParameterAsync(string location, string name, CancellationToken ct) =>
        SendAnswerAsync(new RangesResult.Status4xx(400, new Fault { Message = $"missing {location} {name}" }, "missing"));
    protected override Task<RangesResult> AnswerAsync(RangesRequest request, CancellationToken ct) => Task.FromResult<RangesResult>(request.Code switch
    {
        413 => new RangesResult.PayloadTooLarge(new Widget { Count = 1 }, "exact"),
        >= 410 and <= 419 => new RangesResult.Status410To419(request.Code.Value, new Fault { Message = "partial" }, "partial"),
        >= 400 and <= 499 => new RangesResult.Status4xx(request.Code.Value, new Fault { Message = "range" }, "range"),
        _ => new RangesResult.NoContent(),
    });
}

public sealed class BinaryEndpoint : BitsEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<BitsResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<BitsResult>(new BitsResult.Ok([1, 2, 3], "bytes", "png", "image/png"));
}

public sealed class GroveEndpoint : ExchangeEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<ExchangeResult> AnswerAsync(ExchangeRequest request, CancellationToken ct) => throw new NotSupportedException();
}

public sealed class GaugeEndpoint : GaugeEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<GaugeResult> AnswerAsync(GaugeRequest request, CancellationToken ct) => Task.FromResult<GaugeResult>(new GaugeResult.Ok(request.Body!));
}

public sealed class StampEndpoint : StampEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<StampResult> AnswerAsync(StampRequest request, CancellationToken ct) => throw new NotSupportedException();
}

public sealed class ExtensionStampEndpoint : ExtensionStampsEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<ExtensionStampsResult> AnswerAsync(ExtensionStampsRequest request, CancellationToken ct) => throw new NotSupportedException();
}

public sealed class ParcelEndpoint : ParcelEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<ParcelResult> AnswerAsync(ParcelRequest request, CancellationToken ct) => Task.FromResult<ParcelResult>(new ParcelResult.Ok(request.Body!, request.ParcelKey!));
}

public sealed class PatchParcelEndpoint : PatchParcelEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PatchParcelResult> AnswerAsync(PatchParcelRequest request, CancellationToken ct) => Task.FromResult<PatchParcelResult>(new PatchParcelResult.NoContent());
}

public sealed class ReplaceParcelEndpoint : ReplaceParcelEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<ReplaceParcelResult> AnswerAsync(ReplaceParcelRequest request, CancellationToken ct) => Task.FromResult<ReplaceParcelResult>(new ReplaceParcelResult.NoContent());
}

public sealed class LiteralsEndpoint : LiteralsEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<LiteralsResult> AnswerAsync(LiteralsRequest request, CancellationToken ct) => throw new NotSupportedException();
}

public sealed class NothingEndpoint : NothingEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<NothingResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<NothingResult>(new NothingResult.Ok(null));
}

public sealed class PartialBytesEndpoint : PartialBytesEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PartialBytesResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<PartialBytesResult>(
        new PartialBytesResult.PartialContent([4, 5], "bytes 0-1/4", ["a=1; Path=/", "b=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT"]));
}

public sealed class OneEndpoint : OneEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<OneResult> AnswerAsync(OneRequest request, CancellationToken ct) => Task.FromResult<OneResult>(new OneResult.Ok(request.Body!.Value));
}

public sealed class SlotsEndpoint : SlotsEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<SlotsResult> AnswerAsync(SlotsRequest request, CancellationToken ct) => Task.FromResult<SlotsResult>(new SlotsResult.Ok(request.Body!));
}

public sealed class SaveEndpoint : SaveEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<SaveResult> AnswerAsync(SaveInput request, CancellationToken ct) => Task.FromResult<SaveResult>(new SaveResult.Ok(new SaveRequest { Id = "assigned", Name = request.Body!.Name }));
}

public sealed class FixedPrimitivesEndpoint : FixedPrimitivesEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<FixedPrimitivesResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<FixedPrimitivesResult>(new FixedPrimitivesResult.NoContent());
}

public sealed class BranchesEndpoint : BranchesEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<BranchesResult> AnswerAsync(BranchesRequest request, CancellationToken ct) => Task.FromResult<BranchesResult>(
        new BranchesResult.Ok([new Branch.Twig(new Twig { Length = 2 })]));
}

public sealed class BranchMapEndpoint : BranchMapEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<BranchMapResult> AnswerAsync(BranchMapRequest request, CancellationToken ct) => Task.FromResult<BranchMapResult>(
        new BranchMapResult.Ok(new Dictionary<string, Branch>()));
}

public sealed class NullableBranchMapEndpoint : NullableBranchMapEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<NullableBranchMapResult> AnswerAsync(NullableBranchMapRequest request, CancellationToken ct) => Task.FromResult<NullableBranchMapResult>(
        new NullableBranchMapResult.Ok(new Dictionary<string, Branch?> { ["x"] = request.Body!["x"] is null ? null : new Branch.Twig(new Twig { Length = 2 }) }));
}

public sealed class RangeOnlyEndpoint : RangeOnlyEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<RangeOnlyResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<RangeOnlyResult>(new RangeOnlyResult.Status410To419(410, new Fault { Message = "partial" }));
}

public sealed class IngestEndpoint : IngestEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<IngestResult> AnswerAsync(IngestRequest request, CancellationToken ct) => Task.FromResult<IngestResult>(new IngestResult.NoContent());
}


public sealed class PhasesEndpoint : PhasesEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PhasesResult> AnswerAsync(PhasesRequest request, CancellationToken ct) => Task.FromResult<PhasesResult>(
        new PhasesResult.Ok($"{request.Phase}|{request.Stage}|{request.Required}|{string.Join(",", request.Stages ?? [])}"));
    protected override Task OnMissingParameterAsync(string location, string name, CancellationToken ct) => SendAnswerAsync(new PhasesResult.BadRequest(new Fault { Message = "missing " + name }));
    protected override Task OnInvalidParameterAsync(string location, string name, CancellationToken ct) => SendAnswerAsync(new PhasesResult.BadRequest(new Fault { Message = "invalid " + name }));
}

public sealed class LitEndpoint : LitEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<LitResult> AnswerAsync(LitRequest request, CancellationToken ct) => Task.FromResult<LitResult>(new LitResult.Ok(new Reading { N = 1 }));
}

public sealed class PathLitEndpoint : PathLitEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PathLitResult> AnswerAsync(PathLitRequest request, CancellationToken ct) => Task.FromResult<PathLitResult>(new PathLitResult.Ok(new Reading { N = 1 }));
}

public sealed class TicketEndpoint : TicketEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<TicketResult> AnswerAsync(TicketRequest request, CancellationToken ct) => Task.FromResult<TicketResult>(new TicketResult.Ok(request.Body!));
}

public sealed class PutHolderEndpoint : PutHolderEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PutHolderResult> AnswerAsync(PutHolderRequest request, CancellationToken ct) => Task.FromResult<PutHolderResult>(new PutHolderResult.Ok(request.Body!.Refs is { } refs ? new HolderView { Id = "h", Trace = "t", Ids = request.Body.Ids, Refs = refs } : new HolderView { Id = "h", Trace = "t", Ids = request.Body.Ids }));
}

public sealed class ListHoldersEndpoint : ListHoldersEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<ListHoldersResult> AnswerAsync(ListHoldersRequest request, CancellationToken ct) => Task.FromResult<ListHoldersResult>(new ListHoldersResult.Ok([]));
}

public sealed class HolderKindEndpoint : HolderKindEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<HolderKindResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<HolderKindResult>(new HolderKindResult.NoContent());
}

public sealed class ExchangeMetadataEndpoint : ExchangeMetadataEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<ExchangeMetadataResult> AnswerAsync(ExchangeMetadataRequest request, CancellationToken ct) =>
        Task.FromResult<ExchangeMetadataResult>(new ExchangeMetadataResult.Ok(new MetadataOutput
        {
            Original = request.Body!.Ordinary,
            Ordinary = request.Body.Ordinary,
            OriginalMode = RevisionMode.Standard,
            Mode = RevisionMode.Alternate,
        }));
}

public sealed class PingEndpoint : PingEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PingResult> AnswerAsync(global::FastEndpoints.EmptyRequest request, CancellationToken ct) => Task.FromResult<PingResult>(new PingResult.Ok("pong"));
}

public sealed class PagesEndpoint : PagesEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PagesResult> AnswerAsync(PagesRequest request, CancellationToken ct) => Task.FromResult<PagesResult>(new PagesResult.Ok("page"));
}

public sealed class ProjectedDefaultsEndpoint : ProjectedDefaultsEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<ProjectedDefaultsResult> AnswerAsync(ProjectedDefaultsRequest request, CancellationToken ct) => throw new NotSupportedException();
}

public sealed class PagerEndpoint : PagerEndpointBase
{
    protected override void ConfigureAccess() => AllowAnonymous();
    protected override Task<PagerResult> AnswerAsync(PagerRequest request, CancellationToken ct)
    {
        if (request.Big is not null) throw new InvalidOperationException("The omitted query parameter was initialized.");
        return Task.FromResult<PagerResult>(new PagerResult.Ok(new Page { Next = null }));
    }
}
