import "@typespec/http";
import "@typespec/openapi";
import "./utils.tsp";
using Http;
using OpenAPI;

@service(#{ title: "Synthetic Widget Wire Tests" })
namespace Widgets;

model Sprig {
  @encodedName("application/json", "sprig_id") id: string;
  @visibility(Lifecycle.Read) observed: string;
  @visibility(Lifecycle.Create) seed: string;
  next?: Branch;
}
model Twig { length: int32; }
union Branch { sprig: Sprig, twig: Twig }
@extension("additionalProperties", false) model ClosedLeft { left: string; }
@extension("additionalProperties", false) model ClosedRight { right: string; }
union ClosedPair { l: ClosedLeft, r: ClosedRight }
model OverlapSmall { id: string; }
model OverlapLarge { id: string; count: int32; }
union Overlap { small: OverlapSmall, large: OverlapLarge }
@extension("additionalProperties", false) model ClosedOverlapSmall { id: string; }
@extension("additionalProperties", false) model ClosedOverlapLarge { id: string; count: int32; }
union ClosedOverlap { small: ClosedOverlapSmall, large: ClosedOverlapLarge }
model Grove {
  branch: Branch;
  branches?: Branch[];
  branchByName?: Record<Branch>;
  nullableBranches?: (Branch | null)[];
  nullableBranchByName?: Record<Branch | null>;
  nested?: Record<Branch[]>;
  nullableNested?: Record<(Branch | null)[] | null>;
  bundle?: BranchBundle;
  twig?: Twig;
  gauged?: Gauge;
  nullableGauge: Gauge | null;
  emptyGauge?: GaugeOrEmpty;
  mixed?: Mixed;
  flat?: Flat;
  pair?: ClosedPair;
  overlap?: Overlap;
  closedOverlap?: ClosedOverlap;
}
@extension("oneOf", #[#{ `$ref`: "#/components/schemas/Sprig" }, #{ `$ref`: "#/components/schemas/Twig" }])
scalar SchemaBranch;
model SchemaGrove { branch: SchemaBranch; }
union StableBranch { twig: Twig, pebble: Pebble }
model Pebble { weight: int32; }
model StableGrove { branch: StableBranch; }

@route("/grove") @post op exchange(@body body: Grove): { @body body: Grove };
@route("/schema") @post op schemaExchange(@body body: SchemaGrove): { @body body: SchemaGrove };
@route("/stable") @post op stableExchange(@body body: StableGrove): { @body body: StableGrove };

model NumericSlot { slot: int32; }
model TextSlot { slot: string; }
union SlotChoice { number: NumericSlot, text: TextSlot }
model SlotPair { choice: SlotChoice; standalone: NumericSlot; }
@route("/slots") @post op slots(@body body: SlotPair): { @body body: SlotPair };
@route("/fixed-primitives") @get op fixedPrimitives(@header("X-Count") count: 7, @header("X-Ready") ready: true): NoContentResponse;

model SaveRequest { @visibility(Lifecycle.Read) id: string; name: string; }
@route("/save") @post op save(@body body: SaveRequest): { @body body: SaveRequest };
model PreviewRequest { rendered: string; }
@route("/preview") @get op preview(@query previewInput?: string): NoContentResponse;
@route("/filter") @get op filter(@query filterRequest?: string): NoContentResponse;
@route("/show-preview") @get op showPreview(): { @body body: PreviewRequest };
@route("/branches") @post op branches(@body body: Branch[]): { @body body: Branch[] };
@route("/branch-map") @post op branchMap(@body body: Record<Branch>): { @body body: Record<Branch> };
@route("/nullable-branch-map") @post op nullableBranchMap(@body body: Record<Branch | null>): { @body body: Record<Branch | null> };

@extension("const", "south") scalar South;
@extension("const", "north") scalar North;
union Direction { north: North, south: South }
model Compass { direction: Direction; }
@route("/compass") @get op compass(): { @body body: Compass };
model NorthernStamp { @encodedName("application/json", "stamp_id") stamp: "north"; }
model SouthernStamp { @encodedName("application/json", "stamp_id") stamp: South; }
union Stamp { value: NorthernStamp, equals: SouthernStamp }
model Stamped { item: Stamp; }
@route("/stamp") @post op stamp(@body body: Stamped): { @body body: Stamped };

@discriminated(#{ discriminatorPropertyName: "tag", envelopePropertyName: "amount" })
union Gauge { label: string, count: int32 }
@discriminated(#{ discriminatorPropertyName: "tag", envelopePropertyName: "amount" })
union GaugeOrEmpty { count: int32, empty: null }
@discriminated union BranchBundle { list: Branch[], map: Record<Branch | null> }
union Mixed { gauge: Gauge, twig: Twig }
@route("/gauge") @post op gauge(@body body: Gauge): { @body body: Gauge };

model FlatRound { @encodedName("application/json", "shape") tag: "round"; radius: int32; }
model FlatSquare { side: int32; }
@discriminated(#{ discriminatorPropertyName: "shape", envelope: "none" })
union Flat { round: FlatRound, square: FlatSquare }

@extension("oneOf", #[#{ `$ref`: "#/components/schemas/Twig" }, #{ `$ref`: "#/components/schemas/Pebble" }])
@extension("discriminator", #{ propertyName: "mode", mapping: #{ value: "#/components/schemas/Twig", equals: "#/components/schemas/Pebble" } })
scalar MappedStamp;
@extension("oneOf", #[
  #{ type: "object", properties: #{ mode: #{ `const`: "value", format: "mode-tag" }, message: #{ anyOf: #[#{ type: "string", format: "email" }, #{ type: "null" }] } }, required: #["mode", "message"], additionalProperties: false },
  #{ type: "object", properties: #{ mode: #{ `const`: "equals" }, total: #{ type: "integer", minimum: 0, exclusiveMinimum: 2, maximum: 6, exclusiveMaximum: 6 } }, required: #["mode", "total"], additionalProperties: false }
])
scalar InlineStamp;
model ExtensionStamps { mapped: MappedStamp; inline: InlineStamp; }
@route("/extension-stamps") @post op extensionStamps(@body body: ExtensionStamps): { @body body: ExtensionStamps };

enum Note { quoted: "a\"b\\c<&" }
model Widget { count: int32; }
model Fault { message: string; }
@route("/media") @get op api(@header("X-Widget-Mode") mode: "sample", @query form?: string):
    { @statusCode _: 200; @header("X-JSON") statusCode: Note; @header("X-Shared") shared: int32; @body body: Widget }
  | { @statusCode _: 200; @header contentType: "text/plain"; @header("X-Text") label: string; @header("X-Shared") shared?: string; @body body: string }
  | { @statusCode _: 409; @header contentType: "application/problem+json"; @header("X-Problem") problem: string; @body body: Fault }
  | { @statusCode _: 409; @header("X-Other") other: string; @body body: Widget };

@route("/maybe") @get op maybe(): { @header contentType: "application/vnd.widget+json" | "application/json"; @body body: Widget | null };
@route("/number") @get op maybeNumber(): { @body body: int32 | null };
@route("/ranges") @get op ranges(@query code: int32):
    { @statusCode _: 204 }
  | { @statusCode @minValue(400) @maxValue(499) code: int32; @header("X-First") firstStatus: string; @body body: Fault }
  | { @statusCode @minValue(410) @maxValue(419) code: int32; @header("X-Partial") status: string; @body body: Fault }
  | { @statusCode _: 413; @header("X-Exact") exact: string; @body body: Widget };

@route("/bits") @get op bits(): {
  @header contentType: "application/octet-stream" | "image/png";
  @header("X-Body") body: string;
  @header("X-Content-Type") content_type: string;
  @statusCode _: 200;
  @body payload: bytes;
};

@route("/ingest") @post op ingest(@header contentType: "application/vnd.widget+json", @body body: Widget): { @statusCode _: 204 };
@route("/range-only") @get op rangeOnly(): { @statusCode @minValue(410) @maxValue(419) code: int32; @body body: Fault };

model Parcel {
  @header("X-Parcel") parcelKey: string;
  message: string;
  @encodedName("application/json", "display_name") displayName?: string;
}
@route("/parcel") @post op parcel(@bodyRoot payload: Parcel): { @bodyRoot payload: Parcel };

model ProjectedValue {
  @encodedName("application/json", "wire_label") label: string;
  @visibility(Lifecycle.Create) writeNote: string;
  @visibility(Lifecycle.Read) readNote: string;
  @bodyIgnore ignored: string;
  @header("X-Example") transport?: string;
}
const projectedValue = #{ label: "demo", writeNote: "write-only-fixture", readNote: "read-only-fixture", ignored: "ignored-fixture" };
model WriteOnlySecret {
  label: string;
  @visibility(Lifecycle.Create) @secret token: string;
}
model ProjectedDefaults {
  direct?: ProjectedValue = #{ ...projectedValue, transport: "transport-only-fixture" };
  list?: ProjectedValue[] = #[projectedValue];
  map?: Record<ProjectedValue> = #{ primary: projectedValue };
  opaque?: unknown = projectedValue;
  writeOnlySecret?: WriteOnlySecret = #{ label: "public", token: "secret-default-fixture-hidden" };
}
@route("/projected-defaults") @post op projectedDefaults(@bodyRoot payload: ProjectedDefaults): { @bodyRoot payload: ProjectedDefaults };

model PatchPart { label: string; }
model PatchParcel { name: string; part: PatchPart; parts: PatchPart[]; }
#suppress "@typespec/http/deprecated-implicit-optionality" "Exercise the explicitly requested legacy PATCH behavior."
@route("/patch-parcel") @patch(#{ implicitOptionality: true }) op patchParcel(@body body: PatchParcel): NoContentResponse;
@route("/replace-parcel") @patch(#{ implicitOptionality: false }) op replaceParcel(@body body: PatchParcel): NoContentResponse;

model FirstCode { code: 1; }
@extension("const", 2) scalar Two;
model SecondCode { code: Two; }
union CodeChoice { first: FirstCode, second: SecondCode }
model TrueFlag { flag: true; }
model FalseFlag { flag: false; }
union FlagChoice { enabled: TrueFlag, disabled: FalseFlag }
model NullMarker { marker: null; }
model TextMarker { marker: string; }
union MarkerChoice { none: NullMarker, text: TextMarker }
union TinyChoice { empty: {}, full: Widget }
model CodeChoiceJsonConverter { detail: string; }
model LiteralSuite { code: CodeChoice; flag: FlagChoice; marker: MarkerChoice; tiny: TinyChoice; helper: CodeChoiceJsonConverter; }
@route("/literals") @post op literals(@body body: LiteralSuite): { @body body: LiteralSuite };
@route("/nothing") @get op nothing(): { @body body: null };
@route("/one") @post op one(@header contentType: "application/json", @body body: 1): { @header contentType: "application/json"; @body body: 1 };

@route("/partial-bytes") @get op partialBytes(): {
  @statusCode _: 206;
  @header contentType: "application/octet-stream";
  @header("Content-Range") contentRange: string;
  @header("Set-Cookie") cookies: string[];
  @body payload: bytes;
};

model Reading { n: int32 }

/** A query parameter and a header that the contract requires, and a header of one literal that the handler may leave out. */
@route("/needs") @get op needs(@query q: string, @header("X-Needed") needed: string): { @statusCode _: 200; @header("X-Opt") opt?: "yes"; @body body: Reading };

/** A range with a body: 204 and 205 cannot carry one. */
@route("/span") @get op span(@query pick: int32): { @minValue(200) @maxValue(299) @statusCode code: int32; @body body: Reading };


// Parameters that are enums: bound as text, checked against the wire values, read as the enum.
enum Phase { first: "in-progress", second: "done" }
@route("/phases/{phase}") @get op phases(
  @path phase: Phase,
  @query required: Phase,
  @query stage?: Phase,
  @query(#{ explode: true }) stages?: Phase[],
  @query level?: 3,
  @query(#{ explode: true }) tags?: "a"[],
  @header("X-Mode") mode?: "include",
): { @statusCode _: 200; @body body: string } | { @statusCode _: 400; @body body: Fault };

/** A path parameter of one literal, and `Accept` declared as a required header (the client's own header is not required of it). */
@route("/lit/{kind}") @get op lit(@path kind: "x", @header accept: string): { @statusCode _: 200; @body body: Reading };

/** Path parameters of one number and of one boolean literal. */
@route("/pathlit/{ver}/{on}") @get op pathLit(@path ver: 2, @path on: true): { @statusCode _: 200; @body body: Reading };

// Text with a format the contract states: C# has no type for it, so the schema of the property says it.
@format("uri") scalar UriText extends string;
@extension("type", "string") @extension("format", "uuid") scalar ExternalId;
@maxValue(1e21) scalar BoundedFloat extends float64;
@minValue(-100000000000000000000) @maxValue(100000000000000000000) scalar WideCounter extends integer;
@minValue(0) @maxValue(12) scalar MeterCount extends int32;
@minValue(0) scalar LongCount extends int64;
@minValueExclusive(-1) @maxValueExclusive(13) scalar LooseMeterCount extends int32;
model Ticket {
  @format("uuid") id: string;
  @format("uri") link?: string;
  @format("email") @maxLength(100) contact: string | null;
  home?: url;
  first?: url | string;
  second?: string | url;
  shared?: url | UriText;
  @format("navigation") overrideFormat?: url | string;
  externalId?: ExternalId | null;
  count: integer;
  small: int32;
  narrow8?: int8;
  narrow16?: int16;
  unsigned8?: uint8;
  unsigned16?: uint16;
  unsigned32?: uint32;
  unsigned64?: uint64;
  genericFloat?: float;
  genericNumeric?: numeric;
  single?: float32;
  double?: float64;
  decimal?: decimal;
  wideDecimal?: decimal128;
  bounded?: BoundedFloat | null;
  wideCounter?: WideCounter | null;
  @minValueExclusive(9007199254740993) clippedCounter?: WideCounter | null;
  @minValueExclusive(18446744073709551613) @maxValue(18446744073709551615) preciseUnsigned?: uint64;
  @minValueExclusive(3) @maxValueExclusive(9) measured?: MeterCount | null;
  @minValue(0) @maxValue(12) measuredInclusive?: LooseMeterCount | null;
  code: 409;
  exponent?: 1.25e21;
  smallFraction?: 1e-8;
  @maxLength(20) tag?: string;
  @minLength(0) @maxLength(20) explicitMin?: string;
  @maxLength(2147483647) maxClrLength?: string;
}
@route("/tickets") @post op ticket(@body body: Ticket): {
  @statusCode _: 200;
  @header("X-Ticket-Count") @minValueExclusive(3) @maxValueExclusive(9) filteredCount?: MeterCount;
  @body body: Ticket;
};

// An operation with no parameter and no body: its request is FastEndpoints' own empty one, which the document can describe.
@route("/ping") @get op ping(): { @statusCode _: 200; @body body: string };

// A parameter that states a default says it in the document.
@route("/pages") @get op pages(@query limit?: int32 = 50, @query kind?: "all" | "mine" = "all"): { @statusCode _: 200; @body body: string };

// Limits behind `T | null`, a nullable parameter, and a default of a property.
@format("cursor") @minLength(1) @maxLength(2048) scalar Cursor extends string;
model Threshold {
  @encodedName("application/json", "raw_limit") limit: int64;
  weights: decimal[];
}
namespace FixedNumbers {
  const tiny: float64 = 1.250e-8;
}
const tinyAlias = FixedNumbers.tiny;
@discriminated union TaggedDefault { item: Threshold, meter: Gauge }
@discriminated union OptionalReading { count: int32 | null, text: string }
@secret scalar Credential extends string;
scalar DerivedCredential extends Credential;
model ProtectedSettings {
  label: string;
  @secret token: string;
}
const protectedSettings = #{ label: "public", token: "secret-default-fixture-nested" };
model PublicSettings { label: string; token: string; }
@secret model HiddenSettings { label: string; token: string; }
model ExtraSetting { enabled: boolean; }
model PublicCombined { label: string; token: string; enabled: boolean; }
alias SecretIntersection = HiddenSettings & ExtraSetting;
model SecretComposition { ...SecretIntersection; }
model SecretProjection is SecretComposition;
const secretIntersection: SecretIntersection = #{ label: "public", token: "secret-default-fixture-intersection", enabled: true };
const secretProjection: SecretProjection = #{ label: "public", token: "secret-default-fixture-composition", enabled: true };
const typedProtected: ProtectedSettings = #{ label: "public", token: "secret-default-fixture-typed" };
const typedContainer: HiddenSettings = #{ label: "secret-default-fixture-container", token: "secret-default-fixture-container-token" };
const publicAlias: PublicSettings = typedProtected;
const typedRecord: Record<ProtectedSettings> = #{ primary: #{ label: "public", token: "secret-default-fixture-record" } };
const publicSettings: PublicSettings = #{ label: "public", token: "visible-fixture" };
const visibleAlias = publicSettings;
const shiftTime = plainTime.fromISO("12:34");
model Page {
  next: Cursor | null;
  flag?: boolean = false;
  @secret token?: string = "secret-default-fixture-property";
  credential?: DerivedCredential | null = "secret-default-fixture-scalar";
  protectedSettings?: ProtectedSettings = protectedSettings;
  protectedList?: ProtectedSettings[] = #[protectedSettings];
  protectedMap?: Record<ProtectedSettings> = #{ primary: protectedSettings };
  typedPublic?: PublicSettings = typedProtected;
  containerPublic?: PublicSettings = typedContainer;
  aliasedPublic?: PublicSettings = publicAlias;
  publicList?: PublicSettings[] = #[publicAlias];
  publicMap?: Record<PublicSettings> = typedRecord;
  publicSpread?: PublicSettings = #{ ...publicAlias };
  fromIntersection?: PublicCombined = secretIntersection;
  fromIntersectionSpread?: PublicCombined = #{ ...secretIntersection };
  fromComposition?: PublicCombined = secretProjection;
  fromCompositionSpread?: PublicCombined = #{ ...secretProjection };
  visiblePublic?: PublicSettings = visibleAlias;
  visibleList?: PublicSettings[] = #[visibleAlias];
  today?: plainDate = plainDate.now();
  date?: plainDate = plainDate.fromISO("2024-01-01");
  time?: plainTime = shiftTime;
  preciseTime?: plainTime = plainTime.fromISO("12:34:56.1234567");
  offsetTime?: plainTime = plainTime.fromISO("12:34:56+01:00");
  overpreciseTime?: plainTime = plainTime.fromISO("12:34:56.12345678");
  unencodedAt?: utcDateTime = utcDateTime.fromISO("2024-01-01T00:00:00Z");
  encodedAt?: utcDateTime = unixTimestamp32.fromISO("2024-01-01T00:00:00Z");
  amount?: decimal = 100000000000000000000;
  bigUnsigned?: uint64 = 18446744073709551615;
  bigSigned?: int64 = 9007199254740993;
  ratio?: decimal = 0.1234567890123456789012345678;
  exponentValue?: float64 = +1.250e-8;
  signedDecimal?: decimal = +0.1;
  paddedDecimal?: decimal = +0002.50;
  constantValue?: float64 = tinyAlias;
  nestedConstants?: Record<float64[]> = #{ values: #[tinyAlias, FixedNumbers.tiny] };
  unicode?: string = "ab c d";
  boxed?: TaggedDefault = #{ limit: 9007199254740993, weights: #[0.1] };
  gauge?: Gauge = 7;
  emptyGauge?: GaugeOrEmpty = null;
  nullablePayload?: OptionalReading = null;
  flat?: Flat = #{ side: 2 };
  declaredFlat?: Flat = #{ tag: "round", radius: 5 };
  nestedGauges?: Record<Gauge | null> = #{ first: 7, second: null };
  stage?: Phase | null = Phase.first;
  plainStage?: Phase = Phase.second;
  nullableText?: string | null = null;
  labels?: string[] = #["all"];
  nullableLiteral?: 3 | null;
  thresholds?: Threshold[] | null = #[#{ limit: 9007199254740993, weights: #[100000000000000000000, 0.1] }];
  settings?: Record<Threshold> = #{ primary: #{ limit: 9007199254740993, weights: #[0.1] } };
  preferred?: Threshold = #{ limit: 9007199254740993, weights: #[] };
  unconfigured?: Threshold;
}
@route("/pager") @get op pager(
  @query after?: string | null = null,
  @query @secret token?: string = "secret-default-fixture-query",
  @query narrow?: int16,
  @query genericFloat?: float,
  @query decimal?: decimal128,
  @query bounded?: BoundedFloat | null,
  @query @minValueExclusive(0) @maxValueExclusive(12) measured?: MeterCount | null,
  @query @minValueExclusive(9007199254740992) @maxValueExclusive(9007199254740994) precise?: LongCount,
  @query(#{ explode: true }) @maxItems(2147483647) maxClrItems?: int32[],
  @query today?: plainDate = plainDate.now(),
  @query time?: plainTime = plainTime.fromISO("12:34"),
  @query encodedAt?: utcDateTime = unixTimestamp32.fromISO("2024-01-01T00:00:00Z"),
  @query unicode?: string = "ab c d",
  @query tiny?: float64 = tinyAlias,
  @query stage?: Phase | null,
  @query text?: "all" | null,
  @query number?: 3 | null,
  @query big?: int64 = 9007199254740993,
  @query(#{ explode: true }) codes?: int32[] | null = #[1, 2],
  @query(#{ explode: true }) limits?: int64[] = #[9007199254740993],
): { @statusCode _: 200; @body body: Page };

@format("uuid") scalar HolderId extends string;
@maxLength(2147483648) @format("uuid") scalar LongHolderId extends string;
alias MaybeHolderIds = HolderId[] | null;
@discriminated(#{ discriminatorPropertyName: "kind", envelopePropertyName: "value" })
union HolderRefs { ids: HolderId[], keys: HolderId[] }
union NumberLists { strict: int32[], nullable: (int32 | null)[] }
union BranchLists { strict: Branch[], nullable: (Branch | null)[] }
model Holder {
  @visibility(Lifecycle.Read) id: string;
  @visibility(Lifecycle.Read, Lifecycle.Query) trace: string;
  @extension("writeOnly", true) key: string;
  @doc("Distinct holder ids.") @minItems(1) @extension("uniqueItems", true) ids: HolderId[];
  maybeIds?: HolderId[] | null;
  twice?: MaybeHolderIds | MaybeHolderIds;
  refs?: HolderRefs;
  nestedIds?: MaybeHolderIds | null;
  numbers?: NumberLists;
  branches?: BranchLists;
}
model HolderView {
  @visibility(Lifecycle.Read) id: string;
  @visibility(Lifecycle.Read, Lifecycle.Query) trace: string;
  ids: HolderId[];
  refs?: HolderRefs;
}
@doc("Stores a holder; the holder id of the route is a uuid.")
@route("/holders/{holderId}") @put op putHolder(@path holderId: HolderId, @body body: Holder): { @statusCode _: 200; @body body: HolderView };
@route("/holders") @get op listHolders(@query(#{ explode: true }) ids?: HolderId[], @query(#{ explode: true }) longIds?: LongHolderId[]): { @statusCode _: 200; @body body: string[] };
@route("/holder-kind") @get op holderKind(@doc("Fixes the kind of the holder.") @header("X-Holder-Kind") kind: "holder"): { @statusCode _: 204 };

model SharedMetadata { label: string; }
enum RevisionMode { standard, alternate }
model MetadataInput {
  @extension("writeOnly", true) submission: SharedMetadata;
  @extension("uniqueItems", true) ordinary: SharedMetadata;
}
model MetadataOutput {
  @doc("Original metadata.") @visibility(Lifecycle.Read) original: SharedMetadata;
  ordinary: SharedMetadata;
  @visibility(Lifecycle.Read) originalMode: RevisionMode;
  mode: RevisionMode;
}
@route("/metadata") @post op exchangeMetadata(@body body: MetadataInput): { @body body: MetadataOutput };

model ProfilePatchFields {
  @doc("The replacement name.")
  @extension("writeOnly", true)
  @minLength(2) @maxLength(5) @pattern("^[a-z]+$") name?: string | null;
}
@doc("A PATCH body whose members say whether the body carried them: an absent member leaves the value, a null one clears it.")
model ProfilePatch extends ProfilePatchFields {
  note?: string;
  count?: int32 | null;
  part?: ProfilePart;
}
model ProfilePart {
  clearableBranch?: Branch | null;
  @minItems(1) @maxItems(2) clearableBranches?: Branch[] | null;
  next?: ProfilePart | null;
  children?: (ProfilePart | null)[] | null;
  strict?: string[] | null;
  loose?: (string | null)[] | null;
  counts?: int32[] | null;
  cafe?: Café | null;
  details?: NullableDetails | null;
  history?: NullableDetails[] | null;
}
model NullableDetails {
  text: string | null;
  count: int32 | null;
  child: Café | null;
  strictChild: Café;
  list: string[] | null;
  branch: Branch | null;
  phase: Phase | null;
}
model Café { label: string; }
model ExtendedProfile extends ProfilePatch { details?: string; }
union ProfileChoice { patch: ProfilePatch, closed: ClosedLeft }
@route("/profile-choice") @patch op patchProfileChoice(@body body: ProfileChoice): { @statusCode _: 204 };
@extension("type", #["integer", "null"]) scalar MaybeCount;
@extension("allOf", #[
  #{ `$ref`: "#/components/schemas/ProfilePatch" },
  #{ type: "object", properties: #{ label: #{ type: "string" }, viaRef: #{ `$ref`: "#/components/schemas/MaybeCount" } } }
]) scalar ProfileWithLabel;
@route("/profile") @patch op patchProfile(@body body: ProfilePatch): { @statusCode _: 204; @header("X-Name-State") state: string };
@route("/profile-extended") @patch op patchExtendedProfile(@body body: ExtendedProfile): { @statusCode _: 204 };
@route("/profile-labelled") @patch op patchLabelledProfile(@header contentType: "application/json", @body body: ProfileWithLabel): { @statusCode _: 204 };
