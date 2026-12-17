/** Writes the C# endpoint skeleton of each operation: the request FastEndpoints binds, the results a handler may answer with, and the base class that owns the route and the answers. */
import { getDoc, getSummary, getTags, type Namespace, type Program, type Type } from "@typespec/compiler";
import { resolveRequestVisibility, Visibility, type HttpOperation, type HttpPayloadBody, type HttpService } from "@typespec/http";
import { getExtensions } from "@typespec/openapi";
import { Refusal } from "../config.js";
import { binaryBody, elementType, encodeIsTheHeaders, isArray, operationIdOf, readBody, readParameters } from "../typescript/contract.js";
import { invalidUnionItems, isNullable, literalMismatch, literalOf, listModelOf, unionItems, type CSharpWriter, type Limits, type Ref } from "./types.js";
import { member, q, xmlDoc } from "./names.js";
import { isTaggedUnion } from "./discriminator.js";
import { writeUtils } from "./utils.js";

const FE = "global::FastEndpoints";
const OA = "global::Microsoft.OpenApi";

/** A parameter of the operation as the document states it. */
/** The format of the items of a list parameter (`Uuid[]`, also when it may be null), read from the type of the parameter. */
function itemFormatOf(writer: CSharpWriter, type: Type, ref: Ref): string | undefined {
  if (ref.kind !== "array" || !ref.item) return undefined;
  const list = listModelOf(type);
  const item = list?.indexer?.key.name === "integer" ? list.indexer.value : undefined;
  return item ? writer.formatOf(item) ?? ref.item.json?.format : undefined;
}

interface ParamSpec { name: string; location: "Path" | "Query" | "Header"; required: boolean; schema: string; description?: string; /** A path parameter that is a text with the format `uuid` (read from the type, not from the schema text): its route segment is constrained. */ uuid?: boolean }

/** The OpenApiSchema of a parameter, as C# code: its type, its format and the limits the contract states. */
function schemaCode(ref: Ref, l: Limits, where: string, defaultJson?: string, nullable = false, itemFormat?: string): string {
  const fields: string[] = [];
  const nullType = nullable ? ` | ${OA}.JsonSchemaType.Null` : "";
  const nullEnum = nullable ? ", null!" : "";
  if (defaultJson !== undefined) fields.push(`Default = global::System.Text.Json.Nodes.JsonNode.Parse(${q(defaultJson)})`);
  if (ref.kind === "array" && ref.item) {
    fields.push(`Type = ${OA}.JsonSchemaType.Array${nullType}`, `Items = ${schemaCode(ref.item, itemFormat ? { format: itemFormat } : {}, where)}`);
    if (l.minItems !== undefined) fields.push(`MinItems = ${l.minItems}`);
    if (l.maxItems !== undefined) fields.push(`MaxItems = ${l.maxItems}`);
  } else {
    const j = ref.json;
    if (!j) throw new Refusal(`${where}: a parameter of the type ${ref.code} is not generated to C# yet: only text, numbers, booleans, enums and lists of them`);
    fields.push(`Type = ${OA}.JsonSchemaType.${j.type[0].toUpperCase()}${j.type.slice(1)}${nullType}`);
    const format = l.format ?? j.format;
    if (format) fields.push(`Format = ${q(format)}`);
    if (j.values) fields.push(`Enum = [${j.values.map((v) => `global::System.Text.Json.Nodes.JsonValue.Create(${q(v)})!`).join(", ")}${nullEnum}]`);
    else if (ref.literal !== undefined) fields.push(`Enum = [global::System.Text.Json.Nodes.JsonNode.Parse(${q(JSON.stringify(ref.literal))})!${nullEnum}]`);
    if (l.minLength !== undefined) fields.push(`MinLength = ${l.minLength}`);
    if (l.maxLength !== undefined) fields.push(`MaxLength = ${l.maxLength}`);
    if (l.pattern !== undefined) fields.push(`Pattern = ${q(l.pattern)}`);
    if (l.lower) fields.push(`${l.lower.exclusive ? "ExclusiveMinimum" : "Minimum"} = ${q(String(l.lower.value))}`);
    if (l.upper) fields.push(`${l.upper.exclusive ? "ExclusiveMaximum" : "Maximum"} = ${q(String(l.upper.value))}`);
  }
  return `new ${OA}.OpenApiSchema { ${fields.join(", ")} }`;
}

/** The name of each status a variant is called after; any other is `Status<number>`. */
const STATUS_NAMES: Record<number, string> = {
  200: "Ok", 201: "Created", 202: "Accepted", 204: "NoContent", 206: "PartialContent", 400: "BadRequest", 401: "Unauthorized", 403: "Forbidden", 404: "NotFound", 405: "MethodNotAllowed",
  406: "NotAcceptable", 408: "RequestTimeout", 409: "Conflict", 410: "Gone", 412: "PreconditionFailed", 413: "PayloadTooLarge", 415: "UnsupportedMediaType",
  422: "UnprocessableEntity", 423: "Locked", 428: "PreconditionRequired", 429: "TooManyRequests", 500: "InternalServerError", 501: "NotImplemented",
  502: "BadGateway", 503: "ServiceUnavailable", 504: "GatewayTimeout",
};

/** A header a status sends: the member of the variant, how its value is written, and how the document states it. */
interface HeaderSpec { name: string; prop: string; type: string; optional: boolean; repeated: boolean; json: Ref["json"]; schema: string; value: string; /** The text the contract fixes for the header: it is not the handler's to give. */ fixed?: string }

/** Whether a response media type is JSON (`+json` too) or text (`text/csv`, `text/plain`), which the C# writes. */
const mediaKind = (media: string) => media.split(";")[0].trim().toLowerCase();
const isJson = (media: string) => mediaKind(media) === "application/json" || mediaKind(media).endsWith("+json");
/** The texts a type of literals says: a literal, a union of them, an enum. */
function literalTexts(t: Type): string[] {
  if (t.kind === "String") return [t.value];
  if (t.kind === "Union") return [...t.variants.values()].flatMap((v) => literalTexts(v.type));
  if (t.kind === "Enum") return [...t.members.values()].map((m) => String(m.value ?? m.name));
  return [];
}

const isText = (media: string) => mediaKind(media).startsWith("text/") && mediaKind(media) !== "text/event-stream";
const canSendBody = (status: number) => status >= 200 && ![204, 205, 304].includes(status);

/** A discriminated union is an object on the wire, even when TypeSpec infers the media of its scalar variants. */
function csharpMedia(body: HttpPayloadBody, where: string): string[] {
  const type = body.type;
  if (type.kind !== "Union" || !isTaggedUnion(type)) return body.contentTypes;
  if (!body.contentTypeProperty) return ["application/json"];
  const other = body.contentTypes.find((m) => !isJson(m));
  if (other) throw new Refusal(`${where}: a discriminated union is a JSON object; the declared media type ${other} is not JSON`);
  return body.contentTypes;
}

/** A header of a response, as the contract reader gives it. */
interface HeaderInput { name: string; field: string; optional: boolean; repeated: boolean; type: Type; target: Type }

/** What a header of a status is in C#: the member of the variant, the text it is sent as, and its schema in the document. */
function headerSpec(writer: CSharpWriter, route: string, status: number, hint: string, h: HeaderInput, prop: string): HeaderSpec {
  const where = `${route}: the response header ${h.name} of the status ${status}`;
  const ref = writer.ref(h.type, h.target, `${hint}${prop}`);
  // A header whose type states one text says what is sent: the variant does not take it.
  if (ref.constant !== undefined && !h.repeated && !h.optional) {
    return { name: h.name, prop, type: "string", optional: false, repeated: false, json: ref.json, value: q(ref.constant), schema: schemaCode(ref, {}, where), fixed: ref.constant };
  }
  // So does one that states one number or one boolean (`@header("X-N") n: 3`): it is sent as it is written, and the handler does not give it.
  if ((typeof ref.literal === "number" || typeof ref.literal === "boolean") && !h.repeated && !h.optional) {
    const text = String(ref.literal);
    return { name: h.name, prop, type: "string", optional: false, repeated: false, json: ref.json, value: q(text), schema: schemaCode(ref, writer.limits(h.target, ref, where), where), fixed: text };
  }
  const j = ref.json;
  // (A date in a header is an HTTP date, which is not what the body's ISO text says.)
  if (j && j.type === "string" && (j.format === "date-time" || j.format === "date" || j.format === "time")) throw new Refusal(`${where} is a date, which a header holds as an HTTP date: not generated to C# yet`);
  if (!j) throw new Refusal(`${where} is of the type ${ref.code}, which is not generated to C# yet: only text, numbers and booleans, or lists of them`);
  const csType = h.repeated ? `global::System.Collections.Generic.IReadOnlyList<${ref.code}>` : ref.code;
  const one = (v: string) => (j.values ? `global::System.Text.Json.JsonSerializer.SerializeToElement(${v}).GetString()!` : j.type === "string" ? v : j.type === "boolean" ? `${v}.ToString().ToLowerInvariant()` : `${v}.ToString(global::System.Globalization.CultureInfo.InvariantCulture)`);
  const optionalOne = (v: string) => (j.values ? `${v} is null ? null : ${one(v)}` : j.type === "string" ? v : j.type === "boolean" ? `${v}?.ToString()?.ToLowerInvariant()` : `${v}?.ToString(global::System.Globalization.CultureInfo.InvariantCulture)`);
  const v = `answer.${prop}`;
  const select = `global::System.Linq.Enumerable.Select(${v}, item => ${one("item")})`;
  // Set-Cookie is the HTTP exception to comma-joining list-valued fields.
  const separate = h.repeated && h.name.toLowerCase() === "set-cookie";
  const list = separate ? `new global::Microsoft.Extensions.Primitives.StringValues(global::System.Linq.Enumerable.ToArray(${select}))` : `string.Join(", ", ${select})`;
  // An optional header of one literal is the handler's to send or to leave out; when it is sent it is what the contract says.
  const own = literalOf(ref);
  const states = h.optional && !h.repeated && (typeof own === "string" || typeof own === "number" || typeof own === "boolean");
  const optionalValue = states
    ? `${v} is null ? null : (${literalMismatch(v, own!)} ? throw new global::System.ArgumentException(${q(`The header ${h.name} states ${JSON.stringify(own)}: it is sent as the contract says, or left out.`)}) : ${optionalOne(v)})`
    : optionalOne(v);
  const value = h.repeated ? (h.optional ? `${v} is null ? ${separate ? "default" : "null"} : ${list}` : list) : h.optional ? optionalValue : one(v);
  const forSchema: Ref = h.repeated ? { code: csType, value: false, kind: "array", item: ref } : ref;
  return { name: h.name, prop, type: csType, optional: h.optional, repeated: h.repeated, json: j, value, schema: schemaCode(forSchema, writer.limits(h.target, forSchema, where), where) };
}

interface Variant {
  status: number;
  /** The last status, when the variant stands for a range of them (`@minValue(200) @maxValue(299)`): the answer then says which. */
  end?: number;
  /** Whether the body may be null (`T | null`). */
  bodyNullable?: boolean;
  bodyLiteral?: ReturnType<typeof literalOf>;
  items?: string;
  bodySum?: true;
  /** The media types of a binary answer (bytes): the variant carries the bytes and the type it is sent as. */
  binary?: string[];
  name: string;
  headers: HeaderSpec[];
  /** The C# type of the body, when the status has one. */
  body?: string;
  media: string;
  /** The OpenAPI keys this variant contributes to (shared with its other media variants). */
  keys: string[];
  /** Statuses shadowed by a more specific response. */
  shadowed: number[];
}

const VERBS: Record<string, string> = { get: "Get", post: "Post", put: "Put", patch: "Patch", delete: "Delete", head: "Head" };

/** The tags of an operation: those of the interfaces and namespaces it sits in, outermost first, and its own. */
function tagsOf(program: Program, operation: HttpOperation["operation"]): string[] {
  const containers: any[] = [];
  for (let c: any = operation.interface ?? operation.namespace; c; c = c.namespace) containers.unshift(c);
  return [...new Set([...containers.flatMap((c) => getTags(program, c)), ...getTags(program, operation)])];
}

/** Writes the files of the operations of each service of the contract. */
export function writeEndpoints(program: Program, writer: CSharpWriter, services: HttpService[], skipUnsupported: boolean): string[] {
  const skipped: string[] = [];
  for (const svc of services) {
    writer.hintNamespace = svc.namespace;
    const csNs = writer.csNamespace(svc.namespace);
    for (const http of svc.operations) {
      // What the operation writes is held apart, and kept when it is written: one that cannot be carried (and is left out) leaves none of the types it had begun.
      writer.begin();
      try {
        writeOperation(program, writer, svc.namespace, csNs, http, operationIdOf(program, svc.namespace, http));
        writer.commit();
      } catch (error) {
        writer.discard();
        if (!skipUnsupported || !(error instanceof Refusal)) throw error;
        const route = `${http.verb.toUpperCase()} ${http.path}`;
        skipped.push(`${route} is left out of the C#: ${error.message.startsWith(route) ? error.message.slice(route.length).replace(/^:?\s*/, "") : error.message}`);
      }
    }
  }
  return skipped;
}

/**
 * The schema transformer, `ContractsOpenApi`, which an application registers once with its OpenAPI options. C# says an optional property that is not nullable as `T?`, which
 * ASP.NET Core writes as nullable: a generated type says which of its properties the transformer takes the null away from (`[ContractsOpenApi.WithoutNull("note")]`), so the
 * document states what the contract does. The type holds it, and not a list in the transformer, so the file is the same whatever contracts were compiled together or one at a
 * time into one directory: nothing is registered, and no compile writes what another one needs to know.
 */
export function writeRegistry(writer: CSharpWriter): void {
  const csNs = writer.registryNamespace;
  const name = "ContractsOpenApi";
  const json = "global::System.Text.Json";
  const serialization = `${json}.Serialization`;
  const validation = "global::System.ComponentModel.DataAnnotations";
  const utils = `global::${csNs}.Utils`;
  writeUtils(writer);
  writer.addFile(csNs, name, [
    `namespace ${csNs};`, "",
    "/// <summary>What the schemas of the generated types state and the C# types cannot: register it once with the OpenAPI options of the application.</summary>",
    `public static class ${name}`, "{",
    "    public static void Configure(global::Microsoft.AspNetCore.OpenApi.OpenApiOptions options)", "    {",
    "        // Optional<T> is a property use, not a wire type. Never share its schema between properties.",
    "        var referenceId = options.CreateSchemaReferenceId;",
    "        options.CreateSchemaReferenceId = info => IsOptional(info.Type) ? null : referenceId(info);",
    "        options.AddSchemaTransformer(Transform);",
    "        options.AddDocumentTransformer(CompleteSchemasAsync);",
    `        options.AddDocumentTransformer((document, _, _) =>`, "        {",
    `            if (options.OpenApiVersion == ${OA}.OpenApiSpecVersion.OpenApi3_0) new ${OA}.OpenApiWalker(new OpenApi30Numbers()).Walk(document);`,
    "            return global::System.Threading.Tasks.Task.CompletedTask;", "        });", "    }", "",
    `    internal static bool IsOptional(global::System.Type type) => ${utils}.Optional<object>.IsOptional(type);`, "",
    "    /// <summary>On a generated type: a property the contract may leave out and does not let be null, which the schema of the type does not say may be null.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Class, AllowMultiple = true)]",
    "    public sealed class WithoutNullAttribute : global::System.Attribute", "    {",
    "        public WithoutNullAttribute(string property)", "        {", "            Property = property;", "        }", "",
    "        public string Property { get; }", "    }", "",
    "    /// <summary>On a property that is text with a format the contract states (<c>uuid</c>, <c>uri</c>, <c>email</c>): the schema of the property says it, as C# has no type that does.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class FormatAttribute : global::System.Attribute", "    {",
    "        public FormatAttribute(string value)", "        {", "            Value = value;", "        }", "",
    "        public string Value { get; }", "    }", "",
    "    // ASP.NET Core can lose nullability when rebuilding schemas for referenced DTOs.",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class RequiredNullableAttribute : global::System.Attribute", "    {", "    }", "",
    "    /// <summary>On a list property whose items are text with a format (<c>uuid</c>): the schema of the items says it.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class ItemFormatAttribute : global::System.Attribute", "    {",
    "        public ItemFormatAttribute(string value)", "        {", "            Value = value;", "        }", "",
    "        public string Value { get; }", "    }", "",
    "    /// <summary>On a list property whose items the contract states are distinct: the schema says <c>uniqueItems</c>.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class UniqueItemsAttribute : global::System.Attribute", "    {", "    }", "",
    "    /// <summary>On a property that is only sent to the server (a credential): the schema of the property says <c>writeOnly</c>.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class WriteOnlyAttribute : global::System.Attribute", "    {", "    }", "",
    "    /// <summary>On a property that is only sent by the server: the schema of the property says <c>readOnly</c>.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class ReadOnlyAttribute : global::System.Attribute", "    {", "    }", "",
    "    /// <summary>The declared schema bounds when CLR validation clips them to its integral domain.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class RangeBoundsAttribute : global::System.Attribute", "    {",
    "        public RangeBoundsAttribute(string? lower, bool lowerExclusive, string? upper, bool upperExclusive)", "        {",
    "            Lower = lower;", "            LowerExclusive = lowerExclusive;", "            Upper = upper;", "            UpperExclusive = upperExclusive;", "        }", "",
    "        public string? Lower { get; }", "        public bool LowerExclusive { get; }", "        public string? Upper { get; }", "        public bool UpperExclusive { get; }", "    }", "",
    "    /// <summary>A schema default in its JSON wire representation; it does not initialize the property.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class DefaultJsonAttribute : global::System.Attribute", "    {",
    "        public DefaultJsonAttribute(string json)", "        {", "            Json = json;", "        }", "",
    "        public string Json { get; }", "    }", "",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class NullableEnumAttribute : global::System.Attribute", "    {",
    "        public NullableEnumAttribute(string json)", "        {", "            Json = json;", "        }", "",
    "        public string Json { get; }", "    }", "",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Class)]",
    "    public sealed class UnionTagAttribute : global::System.Attribute", "    {",
    "        public UnionTagAttribute(string property, string? payload)", "        {", "            Property = property;", "            Payload = payload;", "        }", "",
    "        public string Property { get; }",
    "        public string? Payload { get; }", "    }", "",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Class, AllowMultiple = true)]",
    "    public sealed class UnionCaseAttribute : global::System.Attribute", "    {",
    "        public UnionCaseAttribute(global::System.Type type, string? tagValue, string? literal, bool nullable = false, bool nullOnly = false, string? items = null, string? itemFormat = null)", "        {",
    "            Type = type;", "            TagValue = tagValue;", "            Literal = literal;", "            Nullable = nullable;", "            NullOnly = nullOnly;", "            Items = items;", "            ItemFormat = itemFormat;", "        }", "",
    "        public global::System.Type Type { get; }",
    "        public string? TagValue { get; }",
    "        public string? Literal { get; }",
    "        public bool Nullable { get; }",
    "        public bool NullOnly { get; }",
    "        public string? Items { get; }",
    "        public string? ItemFormat { get; }", "    }", "",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class UnionItemsAttribute : global::System.Attribute", "    {",
    "        public UnionItemsAttribute(string shape)", "        {", "            Shape = shape;", "        }", "",
    "        public string Shape { get; }", "    }", "",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class OptionalItemsAttribute : global::System.Attribute", "    {",
    "        public OptionalItemsAttribute(string shape) { Shape = shape; }",
    "        public string Shape { get; }", "    }", "",
    "    internal static T CheckedCollectionItems<T>(T value, global::System.Func<T, bool> invalid)",
    "        => value is not null && invalid(value) ? throw new global::System.Text.Json.JsonException(\"A non-nullable collection entry was null.\") : value;", "",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class LiteralAttribute : global::System.Attribute", "    {",
    "        public LiteralAttribute(string value, bool nullable = false)", "        {", "            Value = value;", "            Nullable = nullable;", "        }", "",
    "        public string Value { get; }",
    "        public bool Nullable { get; }", "    }", "",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Property)]",
    "    public sealed class NumberLiteralAttribute : global::System.Text.Json.Serialization.JsonConverterAttribute", "    {",
    "        private readonly string _json;", "",
    "        public NumberLiteralAttribute(string json)", "        {", "            _json = json;", "        }", "",
    "        public override global::System.Text.Json.Serialization.JsonConverter CreateConverter(global::System.Type type)",
    `            => type == typeof(${utils}.Optional<double?>) ? new OptionalLiteralNumber(_json) :`,
    "                type == typeof(double?) ? new NullableLiteralNumber(_json) : new LiteralNumber(_json);", "    }", "",
    `    private sealed class OptionalLiteralNumber : ${serialization}.JsonConverter<${utils}.Optional<double?>>`, "    {",
    "        private readonly NullableLiteralNumber _literal;",
    "        public OptionalLiteralNumber(string json) => _literal = new NullableLiteralNumber(json);",
    "        public override bool HandleNull => true;",
    `        public override ${utils}.Optional<double?> Read(ref ${json}.Utf8JsonReader reader, global::System.Type type, ${json}.JsonSerializerOptions options)`,
    "            => new(_literal.Read(ref reader, typeof(double?), options));",
    `        public override void Write(${json}.Utf8JsonWriter writer, ${utils}.Optional<double?> value, ${json}.JsonSerializerOptions options)`,
    "            => _literal.Write(writer, value.Value, options);", "    }", "",
    "    private sealed class LiteralNumber : global::System.Text.Json.Serialization.JsonConverter<double>", "    {",
    "        private readonly string _json;", "",
    "        public LiteralNumber(string json)", "        {", "            _json = json;", "        }", "",
    "        public override double Read(ref global::System.Text.Json.Utf8JsonReader reader, global::System.Type type, global::System.Text.Json.JsonSerializerOptions options)",
    "            => ReadLiteralNumber(ref reader, _json);", "",
    "        public override void Write(global::System.Text.Json.Utf8JsonWriter writer, double value, global::System.Text.Json.JsonSerializerOptions options)",
    "            => writer.WriteNumberValue(value);", "    }", "",
    "    private sealed class NullableLiteralNumber : global::System.Text.Json.Serialization.JsonConverter<double?>", "    {",
    "        private readonly string _json;", "",
    "        public NullableLiteralNumber(string json)", "        {", "            _json = json;", "        }", "",
    "        public override double? Read(ref global::System.Text.Json.Utf8JsonReader reader, global::System.Type type, global::System.Text.Json.JsonSerializerOptions options)",
    "            => reader.TokenType == global::System.Text.Json.JsonTokenType.Null ? null : ReadLiteralNumber(ref reader, _json);", "",
    "        public override void Write(global::System.Text.Json.Utf8JsonWriter writer, double? value, global::System.Text.Json.JsonSerializerOptions options)",
    "        {",
    "            if (value is { } number) writer.WriteNumberValue(number);",
    "            else writer.WriteNullValue();", "        }", "    }", "",
    "    private static double ReadLiteralNumber(ref global::System.Text.Json.Utf8JsonReader reader, string json)", "    {",
    "        using var document = global::System.Text.Json.JsonDocument.ParseValue(ref reader);",
    "        if (!MatchesLiteral(document.RootElement, json)) throw new global::System.Text.Json.JsonException(\"The number does not match the contract literal.\");",
    "        return document.RootElement.GetDouble();", "    }", "",
    "    private static readonly global::System.Runtime.CompilerServices.ConditionalWeakTable<global::System.Text.Json.JsonSerializerOptions, global::System.Text.Json.JsonSerializerOptions> StrictOptions = new();", "",
    "    internal static global::System.Text.Json.JsonSerializerOptions StrictNumbers(global::System.Text.Json.JsonSerializerOptions options)", "    {",
    "        return options.NumberHandling == global::System.Text.Json.Serialization.JsonNumberHandling.Strict ? options :",
    "            StrictOptions.GetValue(options, source => new global::System.Text.Json.JsonSerializerOptions(source)", "            {",
    "                NumberHandling = global::System.Text.Json.Serialization.JsonNumberHandling.Strict,", "            });", "    }", "",
    '    private const string UnionMetadata = "typespec-generated-union";',
    '    private const string UnionItemsMetadata = "typespec-union-items";',
    '    private const string PropertyMetadata = "typespec-property-schema";',
    '    private const string OptionalMetadata = "typespec-optional-value";', "",
    "    private sealed record OptionalSite(global::System.Type Type, string? Items, string? Format, bool FormatOverride);", "",
    "    private static string WireTypeName(global::System.Type type)",
    "        => type.IsGenericType ? type.GetGenericTypeDefinition().FullName + \"[\" + string.Join(\",\", global::System.Linq.Enumerable.Select(type.GetGenericArguments(), WireTypeName)) + \"]\" : type.FullName ?? type.Name;", "",
    `    private static bool CanInlineOptionalValue(${OA}.IOpenApiSchema schema)`, "    {",
    `        if (schema is not ${OA}.OpenApiSchema { Type: not null, Properties: null, AllOf: null, AnyOf: null, OneOf: null } node) return false;`,
    "        if (node.Items is { } items) return CanInlineOptionalValue(items);",
    "        if (node.AdditionalProperties is { } values) return CanInlineOptionalValue(values);",
    `        return (node.Type & (${OA}.JsonSchemaType.Array | ${OA}.JsonSchemaType.Object)) == 0;`, "    }", "",
    `    private static global::System.Threading.Tasks.Task Transform(${OA}.OpenApiSchema schema, global::Microsoft.AspNetCore.OpenApi.OpenApiSchemaTransformerContext context, global::System.Threading.CancellationToken ct)`, "    {",
    "        var info = context.JsonTypeInfo;",
    "        MarkUnion(schema, info.Type, info.Options);",
    "        foreach (var property in info.Properties)", "        {",
    "            if (property.AttributeProvider?.GetCustomAttributes(typeof(UnionItemsAttribute), inherit: false) is not [UnionItemsAttribute]) continue;",
    "            schema.Metadata ??= new global::System.Collections.Generic.Dictionary<string, object>();",
    "            schema.Metadata[UnionItemsMetadata] = info;",
    "            break;", "        }", "",
    "        foreach (var property in info.Properties)", "        {",
    "            var provider = property.AttributeProvider;",
    "            if (provider?.IsDefined(typeof(DefaultJsonAttribute), inherit: false) != true &&",
    "                provider?.IsDefined(typeof(NullableEnumAttribute), inherit: false) != true &&",
    "                provider?.IsDefined(typeof(RequiredNullableAttribute), inherit: false) != true &&",
    "                provider?.IsDefined(typeof(ReadOnlyAttribute), inherit: false) != true &&",
    "                provider?.IsDefined(typeof(WriteOnlyAttribute), inherit: false) != true) continue;",
    "            schema.Metadata ??= new global::System.Collections.Generic.Dictionary<string, object>();",
    "            schema.Metadata[PropertyMetadata] = info;",
    "            break;", "        }", "",
    "        var unnull = global::System.Attribute.GetCustomAttributes(info.Type, typeof(WithoutNullAttribute), inherit: false);",
    "        if (unnull.Length > 0)", "        {",
    "            schema.Metadata ??= new global::System.Collections.Generic.Dictionary<string, object>();",
    '            schema.Metadata["typespec-without-null"] = unnull;', "        }", "",
    "        var attributes = context.JsonPropertyInfo?.AttributeProvider;",
    "        if (IsOptional(info.Type) && attributes?.IsDefined(typeof(LiteralAttribute), inherit: false) != true &&",
    "            attributes?.IsDefined(typeof(NullableEnumAttribute), inherit: false) != true)", "        {",
    "            var valueType = info.Type.GetGenericArguments()[0];",
    "            var items = attributes?.GetCustomAttributes(typeof(OptionalItemsAttribute), inherit: false) is [OptionalItemsAttribute shape] ? shape.Shape : null;",
    "            var itemFormatValue = attributes?.GetCustomAttributes(typeof(ItemFormatAttribute), inherit: false) is [ItemFormatAttribute item] ? item.Value : null;",
    "            schema.Metadata ??= new global::System.Collections.Generic.Dictionary<string, object>();",
    "            var formatOverride = attributes?.IsDefined(typeof(FormatAttribute), inherit: false) == true;",
    "            schema.Metadata[OptionalMetadata] = new OptionalSite(global::System.Nullable.GetUnderlyingType(valueType) ?? valueType, items, itemFormatValue, formatOverride);",
    "            if (valueType.IsGenericType && valueType.GetGenericTypeDefinition() == typeof(global::System.Collections.Generic.IReadOnlyList<>))", "            {",
    "                // The JSON converter hides the collection type from the framework's annotation mapper.",
    `                if (attributes?.GetCustomAttributes(typeof(${validation}.MinLengthAttribute), inherit: false) is [${validation}.MinLengthAttribute min]) schema.MinItems = min.Length;`,
    `                if (attributes?.GetCustomAttributes(typeof(${validation}.MaxLengthAttribute), inherit: false) is [${validation}.MaxLengthAttribute max]) schema.MaxItems = max.Length;`,
    "                schema.MinLength = schema.MaxLength = null;", "            }", "        }", "",
    "        if (attributes?.GetCustomAttributes(typeof(LiteralAttribute), inherit: false) is [LiteralAttribute literal])",
    "        {",
    "            var wire = LiteralSchema(literal.Value, literal.Nullable);",
    "            schema.Type = wire.Type;",
    "            schema.Enum = wire.Enum;",
    "            schema.Format = null;", "        }", "",
    "        if (attributes?.GetCustomAttributes(typeof(UniqueItemsAttribute), inherit: false).Length > 0)",
    "        {",
    "            schema.UniqueItems = true;", "        }", "",
    "        if (attributes?.GetCustomAttributes(typeof(ItemFormatAttribute), inherit: false) is [ItemFormatAttribute itemFormat] && schema.Items is global::Microsoft.OpenApi.OpenApiSchema itemSchema)",
    "        {",
    "            itemSchema.Format = itemFormat.Value;", "        }", "",
    "        if (attributes?.GetCustomAttributes(typeof(FormatAttribute), inherit: false) is [FormatAttribute format])",
    "        {",
    "            schema.Format = format.Value.Length == 0 ? null : format.Value;", "        }", "",
    "        if (attributes?.GetCustomAttributes(typeof(RangeBoundsAttribute), inherit: false) is [RangeBoundsAttribute bounds])",
    "        {",
    "            schema.Minimum = bounds.LowerExclusive ? null : bounds.Lower;",
    "            schema.ExclusiveMinimum = bounds.LowerExclusive ? bounds.Lower : null;",
    "            schema.Maximum = bounds.UpperExclusive ? null : bounds.Upper;",
    "            schema.ExclusiveMaximum = bounds.UpperExclusive ? bounds.Upper : null;", "        }", "",
    "        return global::System.Threading.Tasks.Task.CompletedTask;", "    }", "",
    `    private static void ApplyPropertyMetadata(${OA}.OpenApiSchema schema, global::System.Text.Json.Serialization.Metadata.JsonTypeInfo info)`, "    {",
    "        // Apply use-site metadata after ASP.NET Core extracts references to shared schemas.",
    "        if (schema.Properties is not { } properties) return;",
    "        foreach (var property in info.Properties)", "        {",
    "            if (!properties.TryGetValue(property.Name, out var current)) continue;",
    "            var provider = property.AttributeProvider;",
    "            var statedDefault = provider?.GetCustomAttributes(typeof(DefaultJsonAttribute), inherit: false) is [DefaultJsonAttribute value] ? value : null;",
    "            var nullableEnum = provider?.GetCustomAttributes(typeof(NullableEnumAttribute), inherit: false) is [NullableEnumAttribute choices] ? choices : null;",
    "            var readOnly = provider?.IsDefined(typeof(ReadOnlyAttribute), inherit: false) == true;",
    "            var writeOnly = provider?.IsDefined(typeof(WriteOnlyAttribute), inherit: false) == true;",
    "            var restoreNull = provider?.IsDefined(typeof(RequiredNullableAttribute), inherit: false) == true && !ExplicitlyNullable(current);",
    "            if (statedDefault is null && nullableEnum is null && !readOnly && !writeOnly && !restoreNull) continue;",
    `            var use = current is ${OA}.OpenApiSchema concrete ? (${OA}.OpenApiSchema)concrete.CreateShallowCopy() : new ${OA}.OpenApiSchema { AllOf = [current] };`,
    `            if (current is ${OA}.OpenApiSchemaReference reference && reference.Reference.Description is { } description)`,
    "            {",
    `                var copy = (${OA}.OpenApiSchemaReference)reference.CreateShallowCopy();`,
    "                copy.Reference.Description = null;",
    "                use.AllOf = [copy];",
    "                use.Description = description;", "            }",
    "            if (nullableEnum is not null)", "            {",
    `                use.Type = ${OA}.JsonSchemaType.String | ${OA}.JsonSchemaType.Null;`,
    "                use.AllOf = use.OneOf = use.AnyOf = null;",
    "                use.Enum = [..global::System.Linq.Enumerable.Select(global::System.Text.Json.Nodes.JsonNode.Parse(nullableEnum.Json)!.AsArray(), item => item!)];", "            }",
    "            else if (restoreNull)", "            {",
    `                if (use is { Type: { } type, AllOf: null, AnyOf: null, OneOf: null, Enum: null }) use.Type = type | ${OA}.JsonSchemaType.Null;`,
    "                else", "                {",
    "                    var useDescription = use.Description;",
    "                    use.Description = null;",
    `                    use = new ${OA}.OpenApiSchema { AnyOf = [use, NullOnly()], Description = useDescription };`, "                }", "            }",
    "            if (statedDefault is not null) use.Default = global::System.Text.Json.Nodes.JsonNode.Parse(statedDefault.Json);",
    "            if (readOnly) use.ReadOnly = true;",
    "            if (writeOnly) use.WriteOnly = true;",
    "            properties[property.Name] = use;", "        }", "    }", "",
    `    private static bool ExplicitlyNullable(${OA}.IOpenApiSchema schema)`, "    {",
    `        if (schema is not ${OA}.OpenApiSchema concrete) return false;`,
    `        bool IncludesNull(${OA}.IOpenApiSchema item) => item is ${OA}.OpenApiSchema { Type: { } type } && (type & ${OA}.JsonSchemaType.Null) != 0;`,
    "        return IncludesNull(concrete) || (concrete.AnyOf ?? concrete.OneOf) is { } choices && global::System.Linq.Enumerable.Any(choices, IncludesNull);", "    }", "",
    `    private static bool MarkUnion(${OA}.OpenApiSchema schema, global::System.Type type, global::System.Text.Json.JsonSerializerOptions options)`, "    {",
    "        if (type.IsDefined(typeof(UnionCaseAttribute), inherit: false))", "        {",
    "            schema.Metadata ??= new global::System.Collections.Generic.Dictionary<string, object>();",
    "            schema.Metadata[UnionMetadata] = options.GetTypeInfo(type);",
    "            return true;", "        }", "",
    "        // System.Text.Json sometimes omits items/additionalProperties for a converter-shaped child.",
    "        if (!type.IsGenericType) return false;",
    "        var collection = type.GetGenericTypeDefinition();",
    "        var args = type.GetGenericArguments();",
    "        if (collection == typeof(global::System.Collections.Generic.IReadOnlyList<>))", "        {",
    `            if (schema.Items is not null && schema.Items is not ${OA}.OpenApiSchema) return false;`,
    `            var item = (${OA}.OpenApiSchema?)schema.Items ?? new ${OA}.OpenApiSchema();`,
    "            if (!MarkUnion(item, args[0], options)) return false;",
    `            schema.Type ??= ${OA}.JsonSchemaType.Array;`,
    "            schema.Items = item;",
    "            return true;", "        }", "",
    "        if (collection == typeof(global::System.Collections.Generic.IReadOnlyDictionary<,>))", "        {",
    `            if (schema.AdditionalProperties is not null && schema.AdditionalProperties is not ${OA}.OpenApiSchema) return false;`,
    `            var value = (${OA}.OpenApiSchema?)schema.AdditionalProperties ?? new ${OA}.OpenApiSchema();`,
    "            if (!MarkUnion(value, args[1], options)) return false;",
    `            schema.Type ??= ${OA}.JsonSchemaType.Object;`,
    "            schema.AdditionalProperties = value;",
    "            return true;", "        }", "",
    "        return false;", "    }", "",
    `    private sealed class GeneratedSchemas : ${OA}.OpenApiVisitorBase`, "    {",
    `        public global::System.Collections.Generic.Dictionary<${OA}.OpenApiSchema, global::System.Text.Json.Serialization.Metadata.JsonTypeInfo> Sites { get; } = new(global::System.Collections.Generic.ReferenceEqualityComparer.Instance);`,
    `        public global::System.Collections.Generic.Dictionary<${OA}.OpenApiSchema, global::System.Text.Json.Serialization.Metadata.JsonTypeInfo> Collections { get; } = new(global::System.Collections.Generic.ReferenceEqualityComparer.Instance);`,
    `        public global::System.Collections.Generic.Dictionary<${OA}.OpenApiSchema, OptionalSite> OptionalSites { get; } = new(global::System.Collections.Generic.ReferenceEqualityComparer.Instance);`,
    `        private readonly global::System.Collections.Generic.HashSet<${OA}.OpenApiSchema> _propertySites = new(global::System.Collections.Generic.ReferenceEqualityComparer.Instance);`, "",
    `        public override void Visit(${OA}.IOpenApiSchema schema)`, "        {",
    `            if (schema is not ${OA}.OpenApiSchema { Metadata: { } metadata } concrete) return;`,
    "            if (metadata.TryGetValue(UnionMetadata, out var value))",
    "                Sites.TryAdd(concrete, (global::System.Text.Json.Serialization.Metadata.JsonTypeInfo)value);",
    "            if (metadata.TryGetValue(UnionItemsMetadata, out var collections))",
    "                Collections.TryAdd(concrete, (global::System.Text.Json.Serialization.Metadata.JsonTypeInfo)collections);",
    "            if (metadata.TryGetValue(OptionalMetadata, out var optional)) OptionalSites.TryAdd(concrete, (OptionalSite)optional);",
    '            if (metadata.TryGetValue("typespec-without-null", out var unnull))', "            {",
    "                foreach (WithoutNullAttribute attribute in (global::System.Attribute[])unnull)",
    "                    StripNull(concrete, attribute.Property);", "            }",
    "            if (metadata.TryGetValue(PropertyMetadata, out var info) && _propertySites.Add(concrete))",
    "                ApplyPropertyMetadata(concrete, (global::System.Text.Json.Serialization.Metadata.JsonTypeInfo)info);", "        }", "    }", "",
    `    private static readonly global::System.Runtime.CompilerServices.ConditionalWeakTable<${OA}.OpenApiDocument, object> CompletedSchemas = new();`, "",
    `    private static async global::System.Threading.Tasks.Task CompleteSchemasAsync(${OA}.OpenApiDocument document, global::Microsoft.AspNetCore.OpenApi.OpenApiDocumentTransformerContext context, global::System.Threading.CancellationToken ct)`, "    {",
    "        // Do not link the same generated reference twice if the document transformer runs again.",
    "        if (CompletedSchemas.TryGetValue(document, out _)) return;", "",
    "        // Discover union cases and optional values to a fixed point before linking any generated references.",
    "        var keys = new global::System.Collections.Generic.Dictionary<global::System.Type, string>();",
    "        var untagged = new global::System.Collections.Generic.HashSet<string>();",
    "        var optionalValues = new global::System.Collections.Generic.Dictionary<OptionalSite, string>();",
    "        var found = new GeneratedSchemas();",
    `        var walker = new ${OA}.OpenApiWalker(found);`,
    "        while (true)", "        {",
    "            walker.Walk(document);",
    "            var frontier = global::System.Linq.Enumerable.ToArray(global::System.Linq.Enumerable.Where(found.Sites.Values, info => !keys.ContainsKey(info.Type)));",
    "            var optionalFrontier = global::System.Linq.Enumerable.ToArray(global::System.Linq.Enumerable.Distinct(global::System.Linq.Enumerable.Where(found.OptionalSites.Values, info => !optionalValues.ContainsKey(info))));",
    "            if (frontier.Length == 0 && optionalFrontier.Length == 0) break;", "",
    `            document.Components ??= new ${OA}.OpenApiComponents();`,
    `            document.Components.Schemas ??= new global::System.Collections.Generic.Dictionary<string, ${OA}.IOpenApiSchema>();`,
    "            foreach (var next in frontier)", "            {",
    "                if (keys.ContainsKey(next.Type)) continue;",
    "                var name = next.Type.FullName!;",
    "                var stem = \"TypeSpec.Union.\" + (global::System.Text.RegularExpressions.Regex.IsMatch(name, \"^[a-zA-Z0-9._-]+$\") ? name : \"Utf8-\" + global::System.Convert.ToHexString(global::System.Text.Encoding.UTF8.GetBytes(name)));",
    "                var key = stem;",
    "                for (var i = 2; document.Components.Schemas.ContainsKey(key); i++) key = stem + \"-\" + i;",
    "                keys.Add(next.Type, key);",
    `                var definition = new ${OA}.OpenApiSchema { OneOf = [] };`,
    "                document.Components.Schemas.Add(key, definition);",
    "                if (!next.Type.IsDefined(typeof(UnionTagAttribute), inherit: false)) untagged.Add(key);",
    "                await FillCasesAsync(definition, context, next, ct);", "            }", "",
    "            foreach (var optional in optionalFrontier)", "            {",
    "                var identity = WireTypeName(optional.Type) + \"\\n\" + optional.Items + \"\\n\" + optional.Format + \"\\n\" + optional.FormatOverride;",
    "                var hash = global::System.Convert.ToHexString(global::System.Security.Cryptography.SHA256.HashData(global::System.Text.Encoding.UTF8.GetBytes(identity)));",
    "                var stem = \"TypeSpec.OptionalValue.\" + hash[..16];",
    "                var key = stem;",
    "                for (var i = 2; document.Components.Schemas.ContainsKey(key); i++) key = stem + \"-\" + i;",
    "                optionalValues.Add(optional, key);",
    "                document.Components.Schemas.Add(key, await context.GetOrCreateSchemaAsync(optional.Type, null, ct));", "            }", "        }", "",
    "        foreach (var (site, info) in found.Sites)", "        {",
    "            site.AllOf ??= [];",
    `            site.AllOf.Add(new ${OA}.OpenApiSchemaReference(keys[info.Type], document));`, "        }", "",
    "        foreach (var (site, info) in found.Collections)", "        {",
    "            if (site.Properties is not { } properties) continue;",
    "            foreach (var property in info.Properties)", "            {",
    "                if (!IsOptional(property.PropertyType) && properties.TryGetValue(property.Name, out var schema) &&",
    "                    property.AttributeProvider?.GetCustomAttributes(typeof(UnionItemsAttribute), inherit: false) is [UnionItemsAttribute items])",
    "                    properties[property.Name] = DescribeUnionItems(schema, items.Shape);", "            }", "        }", "",
    "        var inlineValues = new global::System.Collections.Generic.Dictionary<OptionalSite, global::Microsoft.OpenApi.OpenApiSchema>();",
    "        foreach (var (optional, key) in optionalValues)", "        {",
    "            var value = document.Components!.Schemas![key];",
    "            if (optional.Format is { } format) value = WithItemFormat(value, format);",
    "            if (optional.Items is { } items) value = DescribeUnionItems(value, items, exact: true);",
    "            if (CanInlineOptionalValue(value))", "            {",
    `                inlineValues.Add(optional, (${OA}.OpenApiSchema)value);`,
    "                document.Components.Schemas.Remove(key);", "            }",
    "            else document.Components.Schemas[key] = value;", "        }", "",
    "        foreach (var (site, optional) in found.OptionalSites)", "        {",
    "            if (inlineValues.TryGetValue(optional, out var value))", "            {",
    `                site.Type = value.Type | ${OA}.JsonSchemaType.Null;`,
    "                site.Items = value.Items;",
    "                site.AdditionalProperties = value.AdditionalProperties;",
    "                site.Pattern ??= value.Pattern;",
    "                if (!optional.FormatOverride) site.Format ??= value.Format;", "            }", "            else", "            {",
    "                site.Type = null;",
    `                site.AnyOf = [new ${OA}.OpenApiSchemaReference(optionalValues[optional], document), NullOnly()];`, "            }", "        }", "",
    "        var numeric = new NumericCaseSchemas(document, untagged);",
    "        foreach (var key in untagged)", "        {",
    `            var definition = (${OA}.OpenApiSchema)document.Components!.Schemas![key];`,
    "            definition.OneOf = numeric.CopyList(definition.OneOf);", "        }",
    "        CompletedSchemas.GetValue(document, _ => new object());", "    }", "",
    // 3.0 has no type arrays. Keep ASP.NET's patterns on the quoted-number arm.
    `    private sealed class OpenApi30Numbers : ${OA}.OpenApiVisitorBase`, "    {",
    `        public override void Visit(${OA}.IOpenApiSchema schema)`, "        {",
    `            if (schema is not ${OA}.OpenApiSchema { Type: { } flags } node ||`,
    `                (flags & ${OA}.JsonSchemaType.String) == 0) return;`,
    `            var number = flags & (${OA}.JsonSchemaType.Integer | ${OA}.JsonSchemaType.Number);`,
    `            if (number == 0 || (flags & ~(number | ${OA}.JsonSchemaType.String | ${OA}.JsonSchemaType.Null)) != 0) return;`,
    `            var choices = new global::System.Collections.Generic.List<${OA}.IOpenApiSchema>();`,
    `            if ((number & ${OA}.JsonSchemaType.Number) != 0) choices.Add(new ${OA}.OpenApiSchema { Type = ${OA}.JsonSchemaType.Number, Format = node.Format });`,
    `            else choices.Add(new ${OA}.OpenApiSchema { Type = ${OA}.JsonSchemaType.Integer, Format = node.Format });`,
    `            choices.Add(new ${OA}.OpenApiSchema { Type = ${OA}.JsonSchemaType.String, Pattern = node.Pattern });`,
    `            if ((flags & ${OA}.JsonSchemaType.Null) != 0) choices.Add(NullOnly());`,
    "            node.Type = null;", "            node.Pattern = node.Format = null;",
    "            if (node.AnyOf is null) node.AnyOf = choices;",
    `            else (node.AllOf ??= []).Add(new ${OA}.OpenApiSchema { AnyOf = choices });`, "        }", "    }", "",
    `    private sealed class NumericCaseSchemas`, "    {",
    `        private readonly ${OA}.OpenApiDocument _document;`,
    "        private readonly global::System.Collections.Generic.HashSet<string> _untagged;", "",
    `        public NumericCaseSchemas(${OA}.OpenApiDocument document, global::System.Collections.Generic.HashSet<string> untagged)`, "        {", "            _document = document;", "            _untagged = untagged;", "        }", "",
    "        // Restrict number tokens inside untagged cases without modifying schemas used by standalone DTOs.",
    `        private readonly global::System.Collections.Generic.Dictionary<${OA}.OpenApiSchema, ${OA}.OpenApiSchema> _copies = new(global::System.Collections.Generic.ReferenceEqualityComparer.Instance);`,
    "        private readonly global::System.Collections.Generic.Dictionary<string, string> _keys = new();", "",
    `        public global::System.Collections.Generic.IList<${OA}.IOpenApiSchema>? CopyList(global::System.Collections.Generic.IList<${OA}.IOpenApiSchema>? schemas)`,
    "            => schemas is null ? null : global::System.Linq.Enumerable.ToList(global::System.Linq.Enumerable.Select(schemas, Copy));", "",
    `        private ${OA}.IOpenApiSchema Copy(${OA}.IOpenApiSchema source)`, "        {",
    `            if (source is ${OA}.OpenApiSchemaReference reference)`, "            {",
    "                var id = reference.Reference.Id;",
    "                var schemas = _document.Components!.Schemas!;",
    "                if (id is null || reference.Reference.ExternalResource is not null || _untagged.Contains(id) || !schemas.TryGetValue(id, out var original)) return source;",
    "                if (!_keys.TryGetValue(id, out var key))", "                {",
    "                    var stem = \"TypeSpec.Numeric.\" + id;",
    "                    key = stem;",
    "                    for (var i = 2; schemas.ContainsKey(key); i++) key = stem + \"-\" + i;",
    "                    _keys.Add(id, key); // Register the alias before following recursive edges.",
    `                    schemas.Add(key, new ${OA}.OpenApiSchema());`,
    "                    schemas[key] = Copy(original);", "                }",
    `                return new ${OA}.OpenApiSchemaReference(key, _document);`, "            }", "",
    `            if (source is not ${OA}.OpenApiSchema schema) return source;`,
    "            if (_copies.TryGetValue(schema, out var known)) return known;",
    `            var copy = (${OA}.OpenApiSchema)schema.CreateShallowCopy();`,
    "            _copies.Add(schema, copy);",
    `            if (copy.Type is { } type && (type & (${OA}.JsonSchemaType.Integer | ${OA}.JsonSchemaType.Number)) != 0 && (type & ${OA}.JsonSchemaType.String) != 0)`, "            {",
    `                copy.Type = type & ~${OA}.JsonSchemaType.String;`,
    "                copy.Pattern = null; // The framework's pattern for a quoted number no longer applies.", "            }",
    "            if (schema.Properties is { } properties)",
    "                copy.Properties = global::System.Linq.Enumerable.ToDictionary(properties, p => p.Key, p => Copy(p.Value));",
    "            if (schema.Items is { } items) copy.Items = Copy(items);",
    "            if (schema.AdditionalProperties is { } values) copy.AdditionalProperties = Copy(values);",
    "            copy.AllOf = CopyList(schema.AllOf);",
    "            copy.OneOf = CopyList(schema.OneOf);",
    "            copy.AnyOf = CopyList(schema.AnyOf);",
    "            return copy;", "        }", "    }", "",
    `    internal static ${OA}.IOpenApiSchema WithItemFormat(${OA}.IOpenApiSchema schema, string format)`, "    {",
    "        // The items of a list that is one case of a union say what they are: copy the use rather than changing a shared schema.",
    `        var node = schema is ${OA}.OpenApiSchemaReference reference ? reference.RecursiveTarget : schema;`,
    `        if (node is not ${OA}.OpenApiSchema { Items: ${OA}.OpenApiSchema item } concrete) return schema;`,
    `        var copy = (${OA}.OpenApiSchema)concrete.CreateShallowCopy();`,
    `        var items = (${OA}.OpenApiSchema)item.CreateShallowCopy();`,
    "        items.Format = format;",
    "        copy.Items = items;",
    "        return copy;", "    }", "",
    "    // OpenAPI 3.0 requires a type for nullable; enum restricts this branch to null in both versions.",
    `    private static ${OA}.OpenApiSchema NullOnly() => new() { Type = ${OA}.JsonSchemaType.String | ${OA}.JsonSchemaType.Null, Enum = [null!] };`, "",
    `    internal static ${OA}.IOpenApiSchema DescribeUnionItems(${OA}.IOpenApiSchema schema, string shape, bool exact = false)`, "    {",
    "        // CLR collection types erase nullable element annotations; copy the use rather than changing a shared schema.",
    "        if (shape.Length == 0) return schema;",
    `        var node = schema is ${OA}.OpenApiSchemaReference reference ? reference.RecursiveTarget : schema;`,
    `        if (node is not ${OA}.OpenApiSchema concrete) return schema;`,
    "        var edge = shape[0];",
    "        var array = edge is 'a' or 'A';",
    "        var child = array ? concrete.Items : concrete.AdditionalProperties;",
    "        if (child is null) return schema;",
    "        var projected = DescribeUnionItems(child, shape[1..], exact);",
    "        var nullable = edge is 'A' or 'D';",
    `        if (exact && projected is ${OA}.OpenApiSchema { Type: { } type, Enum: null, AllOf: null, AnyOf: null, OneOf: null } item)`, "        {",
    `            var adjusted = (${OA}.OpenApiSchema)item.CreateShallowCopy();`,
    `            adjusted.Type = nullable ? type | ${OA}.JsonSchemaType.Null : type & ~${OA}.JsonSchemaType.Null;`,
    "            projected = adjusted;", "        }",
    "        else if (nullable)", "        {",
    `            projected = new ${OA}.OpenApiSchema { AnyOf = [projected, exact ? NullOnly() : new ${OA}.OpenApiSchema { Type = ${OA}.JsonSchemaType.Null }] };`, "        }",
    `        var copy = (${OA}.OpenApiSchema)concrete.CreateShallowCopy();`,
    "        if (array) copy.Items = projected;",
    "        else copy.AdditionalProperties = projected;",
    "        return copy;", "    }", "",
    `    private static async global::System.Threading.Tasks.Task FillCasesAsync(${OA}.OpenApiSchema definition, global::Microsoft.AspNetCore.OpenApi.OpenApiDocumentTransformerContext context, global::System.Text.Json.Serialization.Metadata.JsonTypeInfo info, global::System.Threading.CancellationToken ct)`, "    {",
    "        var cases = global::System.Attribute.GetCustomAttributes(info.Type, typeof(UnionCaseAttribute), inherit: false);",
    "        var tag = (UnionTagAttribute?)global::System.Attribute.GetCustomAttribute(info.Type, typeof(UnionTagAttribute), inherit: false);",
    "        foreach (UnionCaseAttribute @case in cases)", "        {",
    `            var inner = @case.NullOnly ? new ${OA}.OpenApiSchema { Type = ${OA}.JsonSchemaType.Null } :`,
    "                @case.Literal is { } literal ? LiteralSchema(literal) : await context.GetOrCreateSchemaAsync(@case.Type, null, ct);",
    "            var described = @case.Items is { } items ? DescribeUnionItems(inner, items) : inner;",
    "            var payloadSchema = @case.ItemFormat is { } itemFormat ? WithItemFormat(described, itemFormat) : described;",
    `            var wire = @case.Nullable && !@case.NullOnly ? new ${OA}.OpenApiSchema { AnyOf = [payloadSchema, new ${OA}.OpenApiSchema { Type = ${OA}.JsonSchemaType.Null }] } : payloadSchema;`,
    "            var kind = info.Options.GetTypeInfo(@case.Type).Kind;",
    `            ${OA}.IOpenApiSchema entry = payloadSchema;`,
    "            if (tag?.Payload is { } payload)", "            {",
    `                entry = new ${OA}.OpenApiSchema`, "                {",
    `                    Type = ${OA}.JsonSchemaType.Object,`,
    "                    Required = new global::System.Collections.Generic.HashSet<string> { tag.Property, payload },",
    `                    Properties = new global::System.Collections.Generic.Dictionary<string, ${OA}.IOpenApiSchema> { [tag.Property] = TagSchema(@case.TagValue!), [payload] = wire },`, "                };", "            }",
    "            else if (kind == global::System.Text.Json.Serialization.Metadata.JsonTypeInfoKind.Object ||",
    "                (tag is not null && kind == global::System.Text.Json.Serialization.Metadata.JsonTypeInfoKind.Dictionary))", "            {",
    "                // Copy the case root so case-specific changes do not affect the shared model schema.",
    `                var copy = (${OA}.OpenApiSchema)payloadSchema.CreateShallowCopy();`,
    "                copy.Metadata = inner.Metadata?.TryGetValue(UnionItemsMetadata, out var itemInfo) == true",
    "                    ? new global::System.Collections.Generic.Dictionary<string, object> { [UnionItemsMetadata] = itemInfo } : null;",
    `                copy.Properties = inner.Properties is { } properties ? new global::System.Collections.Generic.Dictionary<string, ${OA}.IOpenApiSchema>(properties) : null;`,
    "                foreach (WithoutNullAttribute attribute in global::System.Attribute.GetCustomAttributes(@case.Type, typeof(WithoutNullAttribute), inherit: false))",
    "                    StripNull(copy, attribute.Property);",
    "                if (inner.Metadata?.ContainsKey(PropertyMetadata) == true)",
    "                    ApplyPropertyMetadata(copy, info.Options.GetTypeInfo(@case.Type));",
    "                if (tag is null)", "                {", "                    // Only a closed model (`@extension(\"additionalProperties\", false)`) closes its case; an open one stays open.",
    "                    if (info.Options.GetTypeInfo(@case.Type).UnmappedMemberHandling == global::System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow) copy.AdditionalPropertiesAllowed = false;", "                }",
    "                else", "                {",
    `                    copy.Properties ??= new global::System.Collections.Generic.Dictionary<string, ${OA}.IOpenApiSchema>();`,
    "                    copy.Properties.TryGetValue(tag.Property, out var existing);",
    "                    copy.Properties[tag.Property] = TagSchema(@case.TagValue!, existing);",
    "                    copy.Required = inner.Required is { } required ? new global::System.Collections.Generic.HashSet<string>(required) : new global::System.Collections.Generic.HashSet<string>();",
    "                    copy.Required.Add(tag.Property);", "                }", "                entry = copy;", "            }",
    "            definition.OneOf!.Add(entry);", "        }", "    }", "",
    `    private static ${OA}.OpenApiSchema TagSchema(string value, ${OA}.IOpenApiSchema? existing = null)`, "    {",
    `        var tag = existing is ${OA}.OpenApiSchema concrete ? (${OA}.OpenApiSchema)concrete.CreateShallowCopy() : new();`,
    `        tag.Type = ${OA}.JsonSchemaType.String;`,
    "        tag.Enum = [global::System.Text.Json.Nodes.JsonValue.Create(value)!];",
    "        return tag;", "    }", "",
    "    internal static bool MatchesLiteral(global::System.Text.Json.JsonElement element, string json)", "    {",
    "        using var expected = global::System.Text.Json.JsonDocument.Parse(json);",
    "        return global::System.Text.Json.JsonElement.DeepEquals(element, expected.RootElement);", "    }", "",
    `    internal static ${OA}.OpenApiSchema LiteralSchema(string json, bool nullable = false)`, "    {",
    "        var value = global::System.Text.Json.Nodes.JsonNode.Parse(json);",
    "        var type = value?.GetValueKind() switch", "        {",
    `            global::System.Text.Json.JsonValueKind.String => ${OA}.JsonSchemaType.String,`,
    "            // JSON.stringify uses positive exponents only for whole numbers (magnitudes of at least 1e21).",
    `            global::System.Text.Json.JsonValueKind.Number => json.IndexOfAny(['.', 'e', 'E']) < 0 || json.Contains("e+", global::System.StringComparison.Ordinal) ? ${OA}.JsonSchemaType.Integer : ${OA}.JsonSchemaType.Number,`,
    `            global::System.Text.Json.JsonValueKind.True or global::System.Text.Json.JsonValueKind.False => ${OA}.JsonSchemaType.Boolean,`,
    `            _ => ${OA}.JsonSchemaType.Null,`, "        };",
    `        return new ${OA}.OpenApiSchema { Type = nullable ? type | ${OA}.JsonSchemaType.Null : type, Enum = value is null ? null : nullable ? [value, null!] : [value] };`, "    }", "",
    `    private static void StripNull(${OA}.OpenApiSchema schema, string property)`, "    {",
    `        if (schema.Properties is null || !schema.Properties.TryGetValue(property, out var value) || value is not ${OA}.OpenApiSchema current)`, "        {", "            return;", "        }", "",
    `        if (current.OneOf is { Count: 2 } alternatives)`, "        {",
    `            if (alternatives[0].Type == ${OA}.JsonSchemaType.Null) schema.Properties[property] = alternatives[1];`,
    `            else if (alternatives[1].Type == ${OA}.JsonSchemaType.Null) schema.Properties[property] = alternatives[0];`, "        }", "",
    `        if (current.Type is { } type)`, "        {", `            current.Type = type & ~${OA}.JsonSchemaType.Null;`, "        }", "    }", "}", "",
  ].join("\n"));
}

function writeOperation(program: Program, writer: CSharpWriter, service: Namespace, csNs: string, http: HttpOperation, operationId: string): void {
  const route = `${http.verb.toUpperCase()} ${http.path}`;
  const verb = VERBS[http.verb];
  if (!verb) throw new Refusal(`${route}: the method ${http.verb} is not generated to C#`);
  const { params, fixed: texts } = readParameters(program, http, false);
  const fixed: { name: string; value: string | number | boolean; schema: string; description?: string }[] = texts.map(({ name, value, description }) => ({
    name, value, description, schema: schemaCode({ code: "string", value: false, kind: "string", json: { type: "string", values: [value] } }, {}, route),
  }));
  const requestMedia = http.parameters.body ? csharpMedia(http.parameters.body, `${route} request`) : [];
  const bodyInput = http.parameters.body ? readBody(http.parameters.body, route, requestMedia.map(mediaKind)) : undefined;
  if (bodyInput && bodyInput.kind !== "json") throw new Refusal(`${route}: a ${bodyInput.kind} request body is not generated to C# yet`);
  // (The type of a body there is none of says nothing: a request without a body does not send it, and TypeSpec ignores the header. It is not checked.)
  // Nor is `Accept`: it asks for a representation (`*/*`, a list, q-values), and a client that asks for another is not wrong.
  for (let i = fixed.length - 1; i >= 0; i--) {
    const name = fixed[i].name.toLowerCase();
    if (name === "accept" || (name === "content-type" && !bodyInput)) fixed.splice(i, 1);
  }
  const base = member(operationId);

  // The request: what FastEndpoints binds the route, the query, the headers and the body to.
  const props: string[] = [];
  const specs: ParamSpec[] = [];
  // (`FromWire` is the helper that reads an enum parameter, so no parameter is that member.)
  const used = new Set<string>(["FromWire", "Equals", "GetHashCode", "GetType", "ToString", "Finalize", "MemberwiseClone", "ReferenceEquals"]);
  // The query parameters and headers the contract requires: they are bound as nullable, and the endpoint answers a request that lacks one before it reaches the handler.
  const required: { location: "query" | "header"; wire: string; prop: string }[] = [];
  // The parameters that are enums. FastEndpoints binds an enum by the name of its member, not by the value on the wire (`in-progress` is not `InProgress`), so such a parameter is
  // bound as text (`<Name>Text`), the endpoint checks the text is a value the contract lists before the handler runs, and the request has the parameter as the enum, read from it.
  const enumChecks: { location: "path" | "query" | "header"; wire: string; prop: string; repeated: boolean; values: string[]; differs?: string }[] = [];
  let needsFromWire = false;
  for (const p of params) {
    if (p.kind === "cookie") throw new Refusal(`${route}: the cookie ${p.name} is not generated to C# yet`);
    // The type a JSON body is sent as is JSON: a Content-Type the contract lets be another (`"application/json" | "application/xml"`) is not one the endpoint reads.
    if (p.kind === "header" && p.name.toLowerCase() === "content-type" && bodyInput?.kind === "json") {
      const other = literalTexts(p.type).find((v) => !isJson(v));
      if (other) throw new Refusal(`${route}: the content type ${other} of a JSON request body: the body is read as JSON, so its type is JSON`);
    }
    // Only the exploded query list (`ids=1&ids=2`) is what FastEndpoints binds and the document states: the comma-separated one (`ids=1,2`, the default of TypeSpec) is not.
    if (p.repeated && !(p.kind === "query" && p.explode)) {
      throw new Refusal(`${route}: the list ${p.name} is not sent as repeated keys (a list is generated only as a query parameter with \`#{ explode: true }\`): not generated to C# yet`);
    }
    // A list parameter (`ids=1&ids=2`) is bound to a list of its element: the element is what the schema and the constraints are of.
    const type = writer.ref(p.repeated ? elementType(p.type) : p.type, p.target, `${base}${member(p.field)}`);
    if (p.repeated && (type.kind === "array" || type.collection)) {
      throw new Refusal(`${route}: the list ${p.name} holds lists: a query parameter has no form for that`);
    }
    const literal = literalOf(type);
    const enumParam = !!type.json?.values && type.code !== "string" && !(p.kind === "header" && literal !== undefined);
    // `Accept` and `Content-Type` are the client's own: the endpoint does not check them, and FastEndpoints cannot bind an enum of media types, so they are plain text.
    if (enumParam && p.kind === "header" && ["accept", "content-type"].includes(p.name.toLowerCase())) {
      throw new Refusal(`${route}: the header ${p.name} is an enum: declare it as a string (the endpoint does not check the media types the client sends)`);
    }
    // (A date in a header is an HTTP date, which is not the ISO text the schema of a date states: refused, as it is in a response header.)
    if (p.kind === "header" && type.json?.type === "string" && (type.json.format === "date-time" || type.json.format === "date" || type.json.format === "time")) {
      throw new Refusal(`${route}: the header ${p.name} is a date, which a header holds as an HTTP date: not generated to C# yet`);
    }
    if (p.kind === "header" && !p.optional && !p.repeated && literal !== undefined && literal !== null && !isNullable(p.type)) {
      fixed.push({ name: p.name, value: literal, schema: schemaCode(type, writer.limits(p.target, type), `${route}: the header ${p.name}`), description: p.description });
      continue;
    }
    const name = member(p.field);
    if (used.has(name) || name === "Body") throw new Refusal(`${route}: the parameter ${p.name} is the member ${name}, which is taken: rename it in the contract`);
    used.add(name);
    // (The text an enum parameter is bound as.)
    let bound = name;
    if (enumParam) {
      bound = `${name}Text`;
      for (let i = 2; used.has(bound); i++) bound = `${name}Text${i}`;
      used.add(bound);
    }
    // (A header the client sends of itself, `Accept` and `Content-Type`, is not required of it: it is not checked here, as a fixed one is not.)
    const lenient = p.kind === "header" && ["accept", "content-type"].includes(p.name.toLowerCase());
    if ((p.kind === "query" || p.kind === "header") && !p.optional && !lenient) required.push({ location: p.kind, wire: p.name, prop: bound });
    const list = p.repeated ? `global::System.Collections.Generic.IReadOnlyList<${type.code}>` : type.code;
    const boundCode = enumParam ? (p.repeated ? "global::System.Collections.Generic.IReadOnlyList<string>" : "string") : list;
    const elementRef: Ref = p.repeated ? { code: list, value: false, kind: "array", item: type } : type;
    const attrs: string[] = [];
    const rename = p.name.toLowerCase() === bound.toLowerCase() ? [] : [`[${FE}.BindFrom(${q(p.name)})]`];
    // A path parameter is always there. A query parameter or a header that is required by the contract is checked by the endpoint before the handler (HTTP 400, and
    // `OnMissingParameterAsync` to send the contract's own problem): FastEndpoints would answer with its own for a missing one.
    // The document states each parameter itself (the base class adds it), so FastEndpoints is told to leave its own description of a header out (a query parameter has no such switch in FastEndpoints 8.2).
    if (p.kind === "path") attrs.push(`[${FE}.RouteParam]`, ...rename);
    else if (p.kind === "query") attrs.push(`[${FE}.QueryParam(IsRequired = false)]`, ...rename);
    else attrs.push(`[${FE}.FromHeader(${q(p.name)}, isRequired: false, removeFromSchema: true)]`);
    const where = `${route}: the parameter ${p.name}`;
    const limits = writer.limits(p.target, elementRef, where);
    attrs.push(...writer.constraintsOf(limits, elementRef));
    specs.push({ name: p.name, location: p.kind === "path" ? "Path" : p.kind === "query" ? "Query" : "Header", required: p.kind === "path" || (!p.optional && !lenient), schema: schemaCode(elementRef, limits, where, writer.schemaDefault(p.target), isNullable(p.type), itemFormatOf(writer, p.type, elementRef)), description: p.description, uuid: p.kind === "path" && elementRef.kind !== "array" && (limits.format ?? elementRef.json?.format) === "uuid" });
    const optional = p.kind !== "path";
    props.push(`${writer.docs && p.description ? xmlDoc([p.description], "    ") : ""}${attrs.map((a) => `    ${a}`).join("\n")}\n    public ${p.kind === "path" ? "required " : ""}${boundCode}${optional ? "?" : ""} ${bound} { get; set; }`);
    if (enumParam) {
      needsFromWire = true;
      enumChecks.push({ location: p.kind as "path" | "query" | "header", wire: p.name, prop: bound, repeated: !!p.repeated, values: type.json!.values! });
      const read = p.repeated
        ? `${bound} is null ? null : global::System.Linq.Enumerable.ToList(global::System.Linq.Enumerable.Select(${bound}, FromWire<${type.code}>))`
        : optional ? `${bound} is null ? null : FromWire<${type.code}>(${bound})` : `FromWire<${type.code}>(${bound})`;
      props.push(`    /// <summary>${p.name} as the enum: read from <see cref="${bound}"/>, which the endpoint has checked is a value the contract lists (before that check the first member stands for a value it does not list).</summary>\n    [global::System.Text.Json.Serialization.JsonIgnore]\n    public ${list}${optional ? "?" : ""} ${name} => ${read};`);
    }
    // A query parameter or a header that is one literal and may be left out (or a query parameter that is one) is bound as its plain type: the endpoint checks a value that is sent is the literal.
    else if (literal !== undefined && literal !== null && !["content-type", "accept"].includes(p.name.toLowerCase())) {
      const text = typeof literal === "string" ? q(literal) : typeof literal === "number" ? `${literal}d` : String(literal);
      enumChecks.push({ location: p.kind, wire: p.name, prop: bound, repeated: !!p.repeated, values: [], differs: p.repeated ? `global::System.Linq.Enumerable.Any(request.${bound}, value => value != ${text})` : `request.${bound} != ${text}` });
    }
  }
  for (const h of fixed.filter((h) => !["content-type", "accept"].includes(h.name.toLowerCase()))) {
    specs.push({ name: h.name, location: "Header", required: true, schema: h.schema, description: h.description });
  }
  let bodyCode: { type: string; required: boolean; media: string[]; literal: ReturnType<typeof literalOf>; items?: string; raw?: string } | undefined;
  if (bodyInput) {
    // (What a request sends: a property that is not visible to the operation's kind of request is not in the body.)
    const raw = http.parameters.body!;
    const explicit = raw.bodyKind === "single" && raw.isExplicit && raw.containsMetadataAnnotations;
    const ref = writer.payload(resolveRequestVisibility(program, http.operation, http.verb), explicit, () => writer.ref(bodyInput.type, bodyInput.target, `${base}Body`));
    if (isNullable(bodyInput.type)) throw new Refusal(`${route}: a request body that may be null is not generated to C#`);
    const fixedMedia = fixed.find((h) => h.name.toLowerCase() === "content-type")?.value;
    const listed = typeof fixedMedia === "string" ? [fixedMedia] : requestMedia;
    const media = [...new Set(listed.filter(isJson))];
    if (listed.length && !media.length) throw new Refusal(`${route}: the media type of the request body must be JSON`);
    const literal = literalOf(ref);
    bodyCode = { type: ref.code, required: !bodyInput.optional, media: media.length ? media : ["application/json"], literal, items: unionItems(ref) };
    used.add("Body");
    if (literal === undefined) {
      props.push(`    [${FE}.FromBody]\n    public ${ref.code}? Body { get; set; }`);
    } else {
      // Framework JSON options may coerce a token (for example a quoted number). Bind the raw token for literal bodies.
      let raw = "WireBody";
      for (let i = 2; used.has(raw); i++) raw = `WireBody${i}`;
      bodyCode.raw = raw;
      used.add(raw);
      const json = "global::System.Text.Json";
      props.push(`    [${FE}.FromBody]\n    public ${json}.JsonElement ${raw} { get; set; }\n\n    [${json}.Serialization.JsonIgnore]\n    public ${ref.code}? Body\n    {\n        get => ${raw}.ValueKind != ${json}.JsonValueKind.Undefined && global::${writer.registryNamespace}.ContractsOpenApi.MatchesLiteral(${raw}, ${q(JSON.stringify(literal))}) ? ${json}.JsonSerializer.Deserialize<${ref.code}>(${raw}) : null;\n        set => ${raw} = ${json}.JsonSerializer.SerializeToElement(value);\n    }`);
    }
  }
  // Read the HTTP alternatives before any client-specific merging loses their bodies or headers.
  type Form = { media: string; type?: Type; target?: Type; explicit?: boolean; headers: HeaderInput[]; binary?: string[] };
  type Group = { status: number; last: number; forms: Form[]; variants: Variant[] };
  const groups = new Map<string, Group>();
  for (const r of http.responses) {
    const codes = r.statusCodes;
    if (codes === "*") throw new Refusal(`${route}: a response needs a status, or a range of them: the default response is not generated`);
    const status = typeof codes === "number" ? codes : codes.start;
    const last = typeof codes === "number" ? codes : codes.end;
    if (!Number.isInteger(status) || !Number.isInteger(last) || status < 100 || last > 599 || status > last) throw new Refusal(`${route}: invalid HTTP status or range ${status} to ${last}`);
    const key = `${status}:${last}`;
    const group = groups.get(key) ?? { status, last, forms: [], variants: [] };
    groups.set(key, group);
    const add = (form: Form) => {
      const sameHeaders = (a: HeaderInput[], b: HeaderInput[]) => a.length === b.length && a.every((h) => b.some((k) => h.name.toLowerCase() === k.name.toLowerCase() && h.type === k.type && h.optional === k.optional && h.repeated === k.repeated));
      const media = (f: Form) => f.binary ?? [f.media];
      const overlap = group.forms.find((f) => media(f).some((m) => media(form).includes(m)));
      if (overlap) {
        if (media(overlap).join() === media(form).join() && overlap.type === form.type && overlap.explicit === form.explicit && sameHeaders(overlap.headers, form.headers)) return;
        throw new Refusal(`${route}: the status ${status} has more than one shape for the same response media type`);
      }
      if (group.forms.some((f) => !f.type && !f.binary) || (!form.type && !form.binary && group.forms.length)) throw new Refusal(`${route}: the status ${status} is listed both with and without a body`);
      group.forms.push(form);
    };
    if (!r.responses.length) add({ media: "", headers: [] });
    for (const c of r.responses) {
      const headers = Object.entries(c.headers ?? {}).map(([name, h]) => {
        if (!encodeIsTheHeaders(program, h, true)) throw new Refusal(`${route} ${status}: @encode on the response header ${name} is not generated: the wire type would differ from the type of the schema`);
        return { name, field: h.name, optional: h.optional, repeated: isArray(h.type), type: elementType(h.type), target: h };
      });
      const body = c.body;
      if (!body) { add({ media: "", headers }); continue; }
      if (body.bodyKind === "multipart") throw new Refusal(`${route}: a multipart response body is not generated to C# yet`);
      let listed = [...new Set(csharpMedia(body, `${route} response ${status}`))];
      if (binaryBody(program, body) && !listed.some((m) => isJson(m) || isText(m) || mediaKind(m) === "text/event-stream")) {
        if (status === last && !canSendBody(status)) throw new Refusal(`${route}: HTTP ${status} cannot carry a binary body`);
        add({ media: "", headers, binary: listed.length ? listed : ["application/octet-stream"] });
        continue;
      }
      if (!listed.length) listed = ["application/json"];
      // TypeSpec infers text/plain beside JSON for some unions; absent an explicit media declaration, carry those as JSON.
      if (!body.contentTypeProperty && listed.some(isJson)) listed = listed.filter(isJson);
      for (const media of listed) {
        if (mediaKind(media) === "text/event-stream") throw new Refusal(`${route}: a stream of events is not generated to C# yet`);
        if (!isJson(media) && !isText(media)) throw new Refusal(`${route}: the response media type ${media} is not generated to C# yet`);
        add({ media, headers, type: body.type, target: body.property ?? body.type, explicit: body.bodyKind === "single" && body.isExplicit && body.containsMetadataAnnotations });
      }
    }
  }
  const result = `${base}Result`;
  const variants: Variant[] = [];
  const names = new Set<string>([result, "Statuses", "ToHttpResult", "WithHeaders", "CheckedStatus", "CheckedBinaryMedia"]);
  const unique = (name: string, taken: Set<string>, suffix = "") => {
    let candidate = taken.has(name) ? name + suffix : name;
    for (let i = 2; taken.has(candidate); i++) candidate = `${name}${suffix}${i}`;
    taken.add(candidate);
    return candidate;
  };
  const ordered = [...groups.values()].sort((a, b) => (a.last - a.status) - (b.last - b.status) || a.status - b.status);
  const claimed = new Set<number>();
  // The statuses the result can send: a range that has a body leaves out the statuses that have none.
  const listed = new Set<number>();
  for (const group of ordered) {
    const { status, last, forms } = group;
    const end = last === status ? undefined : last;
    const full = status % 100 === 0 && last === status + 99;
    const codes = Array.from({ length: last - status + 1 }, (_, i) => status + i);
    const shadowed = codes.filter((n) => claimed.has(n));
    const available = codes.filter((n) => !claimed.has(n));
    if (!available.length) continue;
    const noBody = available.find((n) => !canSendBody(n));
    if (noBody !== undefined && forms.some((f) => f.binary)) throw new Refusal(`${route}: the binary range includes HTTP ${noBody}, which cannot carry a body; list a separate bodyless response for it`);
    available.forEach((n) => claimed.add(n));
    (end !== undefined && forms.some((f) => f.type || f.binary) ? available.filter(canSendBody) : available).forEach((n) => listed.add(n));
    const carried = end !== undefined && forms.some((f) => f.type || f.binary) ? available.filter(canSendBody) : available;
    const keys = full ? [`${status / 100}XX`] : carried.map(String);
    const statusName = end !== undefined ? (full ? `Status${status / 100}xx` : `Status${status}To${end}`) : STATUS_NAMES[status] ?? `Status${status}`;
    for (const f of forms) {
      const suffix = forms.length > 1 ? member((f.media || f.binary![0]).replace(/^application\//i, "")) : "";
      const name = unique(statusName + suffix, names);
      const body = f.type ? writer.payload(Visibility.Read, !!f.explicit, () => writer.ref(f.type!, f.target ?? f.type!, `${base}${name}`)) : undefined;
      const bodyNullable = !!f.type && isNullable(f.type);
      if (body && isText(f.media) && (body.code !== "string" || bodyNullable)) throw new Refusal(`${route}: the ${f.media} body of the status ${status} is not non-null text: not generated to C#`);
      const taken = new Set([name, "Body", "StatusCode", "Status", "FirstStatus", "LastStatus", "ContentType", "Statuses", "ToHttpResult", "EqualityContract", "PrintMembers", "Clone", "Deconstruct", "ToString", "Equals", "GetHashCode", "GetType", "MemberwiseClone", "Finalize", "ReferenceEquals"]);
      const headers = f.headers.map((h) => headerSpec(writer, route, status, `${base}${name}`, h, unique(member(h.field), taken, "Header")));
      const items = body && unionItems(body);
      const variant = { status, end, name, headers, body: body?.code, bodyNullable, bodySum: body?.sum || (items ? true : undefined), items, bodyLiteral: body && literalOf(body), binary: f.binary, media: f.media, keys, shadowed };
      group.variants.push(variant);
      variants.push(variant);
    }
  }
  if (!variants.length) throw new Refusal(`${route}: the operation has no HTTP response`);
  variants.sort((a, b) => a.status - b.status);

  // Do not claim a contract model's name, even if so far only a visibility projection or another operation uses it.
  const taken = (name: string) => used.has(name) || writer.isTaken(csNs, name) || writer.hasContractName(service, name);
  let request = `${base}Request`;
  if (taken(request)) {
    request = `${base}Input`;
    for (let i = 2; taken(request); i++) request = `${base}Input${i}`;
  }
  if (needsFromWire) {
    props.push("    private static T FromWire<T>(string text)\n    {\n        try\n        {\n            return global::System.Text.Json.JsonSerializer.Deserialize<T>(global::System.Text.Json.JsonSerializer.Serialize(text))!;\n        }\n        catch (global::System.Text.Json.JsonException)\n        {\n            return default!;\n        }\n    }");
  }
  if (props.length === 0) {
    // A request that holds nothing is not a class: FastEndpoints refuses to describe a request type without a public property, and has the type for it.
    request = "global::FastEndpoints.EmptyRequest";
  } else {
    writer.addFile(csNs, request, [
      `namespace ${csNs};`, "",
      `/// <summary>What FastEndpoints binds the request of ${route} to.</summary>`,
      `public sealed class ${request}`, "{", props.join("\n\n"), "}", "",
    ].join("\n").replace("{\n\n}", "{\n}"));
  }

  const registry = `global::${writer.registryNamespace}.ContractsOpenApi`;
  const describeItems = (schema: string, items?: string) => items && /[AD]/.test(items) ? `${registry}.DescribeUnionItems(${schema}, ${q(items)})` : schema;
  const statusLabel = (v: Variant) => `${v.end !== undefined ? `${v.status} to ${v.end}` : v.status} ${v.body ? "with its body" : v.binary ? "with its bytes" : "without a body"}`;
  // A range that has a body cannot be answered with a status that has none (204, 205, 304): the answer is refused when it is sent, as it is for a status outside the range.
  const bodiless = (v: Variant) => (v.body === undefined && !v.binary ? [] : [204, 205, 304].filter((c) => c >= v.status && c <= (v.end ?? v.status) && !v.shadowed.includes(c)));
  const statusOf = (v: Variant) => v.end === undefined ? String(v.status) : `CheckedStatus(answer.Status, ${v.status}, ${v.end}${[...v.shadowed, ...bodiless(v)].map((s) => `, ${s}`).join("")})`;
  const send = variants.map((v) => {
    const media = v.media && v.media !== "application/json" ? `, contentType: ${q(v.media)}` : "";
    const text = (body: string) => `global::Microsoft.AspNetCore.Http.Results.Text(${body}, ${q(v.media)}, global::System.Text.Encoding.UTF8, ${statusOf(v)})`;
    // ASP.NET's JSON result otherwise falls back to runtime metadata for a derived case record and bypasses the union converter.
    const invalid = invalidUnionItems(v.items, "items!");
    const value = invalid ? `${registry}.CheckedCollectionItems(answer.Body, items => ${invalid})` : "answer.Body";
    const json = v.bodySum ? `new JsonAnswer<${v.body}>(${value}, ${statusOf(v)}, ${q(v.media === "application/json" ? "application/json; charset=utf-8" : v.media)})`
      : `global::Microsoft.AspNetCore.Http.TypedResults.Json(answer.Body, statusCode: ${statusOf(v)}${media})`;
    const checkLiteral = v.bodyLiteral === undefined ? undefined : `(${literalMismatch("answer.Body", v.bodyLiteral)} ? throw new global::System.ArgumentException("The response body does not match the contract literal.") : ${text(q(isText(v.media) ? String(v.bodyLiteral) : JSON.stringify(v.bodyLiteral)))})`;
    const literalAnswer = checkLiteral && v.bodyNullable && v.bodyLiteral !== null ? `(answer.Body is null ? ${text(q("null"))} : ${checkLiteral})` : checkLiteral;
    const answer = v.binary
      ? `new BinaryAnswer(answer.Body, ${statusOf(v)}, CheckedBinaryMedia(answer.ContentType, ${v.binary.map(q).join(", ")}))`
      : literalAnswer ?? (v.body && isText(v.media) ? text("answer.Body")
      : v.bodyNullable ? `(answer.Body is null ? ${text(q("null"))} : ${json})`
      : v.body ? json
      : `global::Microsoft.AspNetCore.Http.Results.StatusCode(${statusOf(v)})`);
    const sent = v.headers.length ? `new WithHeaders(${answer}, ${v.headers.map((h) => `(${q(h.name)}, ${h.value})`).join(", ")})` : answer;
    return `            ${result}.${v.name} answer => ${sent},`;
  });
  const anyHeaders = variants.some((v) => v.headers.length > 0);
  const anyRanges = variants.some((v) => v.end !== undefined);
  const multipleMedia = ordered.some((g) => g.variants.length > 1);
  writer.addFile(csNs, result, [
    `namespace ${csNs};`, "",
    `/// <summary>What the handler of ${route} answers with: one variant for each ${multipleMedia ? "status and response form" : "status"} the contract lists.</summary>`,
    `public abstract record ${result}`, "{", `    private ${result}()`, "    {", "    }", "",
    "    /// <summary>The response statuses declared by the contract. When a generated request check rejects a request before the handler runs, its matching hook determines the response.</summary>",
    `    public static global::System.Collections.Generic.IReadOnlyList<int> Statuses { get; } = [${[...listed].sort((a, b) => a - b).reduce<string[]>((parts, start, i, codes) => {
      if (!anyRanges) { parts.push(String(start)); return parts; }
      if (codes[i - 1] === start - 1) return parts;
      let count = 1;
      while (codes[i + count] === start + count) count++;
      parts.push(count === 1 ? String(start) : `..global::System.Linq.Enumerable.Range(${start}, ${count})`);
      return parts;
    }, []).join(", ")}];`, "",
    "    /// <summary>The HTTP answer for this result: its status, its content type and its body.</summary>",
    "    public global::Microsoft.AspNetCore.Http.IResult ToHttpResult()", "    {",
    "        return this switch", "        {",
    ...send,
    "            _ => throw new global::System.InvalidOperationException($\"The result {GetType().Name} is not one the contract lists.\"),",
    "        };", "    }", "",
    ...(anyRanges ? [
      "    private static int CheckedStatus(int status, int first, int last, params int[] shadowed)", "    {",
      "        if (status < first || status > last || global::System.Array.IndexOf(shadowed, status) >= 0)", "        {",
      '            throw new global::System.ArgumentOutOfRangeException(nameof(status), status, "The status is not covered by this result variant.");', "        }", "",
      "        return status;", "    }", "",
    ] : []),
    ...(variants.some((v) => v.bodySum) ? [
      "    private sealed class JsonAnswer<T> : global::Microsoft.AspNetCore.Http.IResult", "    {",
      "        private readonly T _body;", "        private readonly int _status;", "        private readonly string _media;", "",
      "        public JsonAnswer(T body, int status, string media)", "        {", "            _body = body;", "            _status = status;", "            _media = media;", "        }", "",
      "        public global::System.Threading.Tasks.Task ExecuteAsync(global::Microsoft.AspNetCore.Http.HttpContext httpContext)", "        {",
      "            var options = global::Microsoft.Extensions.DependencyInjection.ServiceProviderServiceExtensions.GetService<global::Microsoft.Extensions.Options.IOptions<global::Microsoft.AspNetCore.Http.Json.JsonOptions>>(httpContext.RequestServices)?.Value.SerializerOptions;",
      "            httpContext.Response.StatusCode = _status;",
      "            httpContext.Response.ContentType = _media;",
      "            return global::System.Text.Json.JsonSerializer.SerializeAsync<T>(httpContext.Response.Body, _body, options, httpContext.RequestAborted);", "        }", "    }", "",
    ] : []),
    ...(variants.some((v) => v.binary) ? [
      "    private sealed class BinaryAnswer : global::Microsoft.AspNetCore.Http.IResult", "    {",
      "        private readonly byte[] _body;", "        private readonly int _status;", "        private readonly string _media;", "",
      "        public BinaryAnswer(byte[] body, int status, string media)", "        {", "            _body = body;", "            _status = status;", "            _media = media;", "        }", "",
      "        public global::System.Threading.Tasks.Task ExecuteAsync(global::Microsoft.AspNetCore.Http.HttpContext httpContext)", "        {",
      "            httpContext.Response.StatusCode = _status;",
      "            httpContext.Response.ContentType = _media;",
      "            httpContext.Response.ContentLength = _body.Length;",
      "            return global::Microsoft.AspNetCore.Http.HttpMethods.IsHead(httpContext.Request.Method) ? global::System.Threading.Tasks.Task.CompletedTask :",
      "                httpContext.Response.Body.WriteAsync(new global::System.ReadOnlyMemory<byte>(_body), httpContext.RequestAborted).AsTask();", "        }", "    }", "",
      "    private static string CheckedBinaryMedia(string value, params string[] allowed)", "    {",
      "        if (!global::Microsoft.Net.Http.Headers.MediaTypeHeaderValue.TryParse(value, out var actual) || actual.MediaType.Value!.Contains('*') ||",
      "            !global::System.Linq.Enumerable.Any(allowed, media => actual.IsSubsetOf(global::Microsoft.Net.Http.Headers.MediaTypeHeaderValue.Parse(media))))", "        {",
      '            throw new global::System.ArgumentException("The binary response content type is not listed by the contract.", nameof(value));', "        }", "",
      "        return value;", "    }", "",
    ] : []),
    ...(anyHeaders ? [
      "    private sealed class WithHeaders : global::Microsoft.AspNetCore.Http.IResult", "    {",
      "        private readonly global::Microsoft.AspNetCore.Http.IResult _inner;",
      "        private readonly (string Name, global::Microsoft.Extensions.Primitives.StringValues Value)[] _headers;", "",
      "        public WithHeaders(global::Microsoft.AspNetCore.Http.IResult inner, params (string Name, global::Microsoft.Extensions.Primitives.StringValues Value)[] headers)", "        {",
      "            _inner = inner;", "            _headers = headers;", "        }", "",
      "        public global::System.Threading.Tasks.Task ExecuteAsync(global::Microsoft.AspNetCore.Http.HttpContext httpContext)", "        {",
      "            foreach (var (name, value) in _headers)", "            {", "                if (value.Count != 0)", "                {", "                    httpContext.Response.Headers[name] = value;", "                }", "            }", "",
      "            return _inner.ExecuteAsync(httpContext);", "        }", "    }", "",
    ] : []),
    variants.map((v) => {
      // The body first, then the headers the status always sends, then the ones it may send.
      const defaultBinaryMedia = v.binary?.find((m) => !mediaKind(m).includes("*"));
      const params = [
        ...(v.end !== undefined ? ["int Status"] : []),
        ...(v.body ? [`${v.body}${v.bodyNullable ? "?" : ""} Body`] : v.binary ? ["byte[] Body"] : []),
        ...v.headers.filter((h) => !h.optional && h.fixed === undefined).map((h) => `${h.type} ${h.prop}`),
        ...(v.binary && defaultBinaryMedia === undefined ? ["string ContentType"] : []),
        ...v.headers.filter((h) => h.optional).map((h) => `${h.type}? ${h.prop} = null`),
        ...(defaultBinaryMedia !== undefined ? [`string ContentType = ${q(defaultBinaryMedia)}`] : []),
      ];
      const consts = v.end !== undefined ? `public const int FirstStatus = ${v.status};\n        public const int LastStatus = ${v.end};` : `public const int StatusCode = ${v.status};`;
      return `    /// <summary>The status ${statusLabel(v)}.</summary>\n    public sealed record ${v.name}(${params.join(", ")}) : ${result}\n    {\n        ${consts}\n    }`;
    }).join("\n\n"),
    "}", "",
  ].join("\n"));

  // The endpoint base class.
  const successBodies = variants.filter((v) => v.status < 400 && v.body).map((v) => v.body!);
  const response = successBodies.length === 1 ? successBodies[0] : "object";
  const extensions = [...(getExtensions(program, http.operation) as ReadonlyMap<string, unknown>).entries()].filter(([k]) => String(k).startsWith("x-"));
  const tags = tagsOf(program, http.operation);
  const produces: string[] = [];
  const headerLines: string[] = [];
  const answerLines: string[] = [];
  const active = ordered.filter((g) => g.variants.length);
  const badRequestBody = active.some((g) => g.status <= 400 && g.last >= 400 && g.variants.some((v) => v.body !== undefined || v.binary));
  for (const { variants: vs } of active) {
    const first = vs[0];
    const custom = vs.length > 1 || first.end !== undefined || first.bodyNullable || first.bodyLiteral !== undefined || first.binary || (first.items && /[AD]/.test(first.items));
    if (first.end === undefined) {
      const media = first.media !== "application/json" ? `, ${q(first.media)}` : "";
      produces.push(!custom && first.body ? `.Produces<${first.body}>(${first.status}${media})` : `.Produces(${first.status})`);
    }
    const keys = first.keys.map(q).join(", ");
    if (custom) {
      const ensure = (key: string) => `EnsureResponse(operation, ${key})`;
      answerLines.push(keys.includes(",") ? `                foreach (var key in new string[] { ${keys} }) ${ensure("key")};` : `                ${ensure(keys)};`);
      for (const v of vs) {
        if (v.binary) {
          for (const m of v.binary) answerLines.push(`                SetResponseContent(operation, ${q(m)}, new ${OA}.OpenApiSchema { Type = ${OA}.JsonSchemaType.String, Format = "binary" }, ${keys});`);
        } else if (v.body) {
          const nil = `new ${OA}.OpenApiSchema { Type = ${OA}.JsonSchemaType.Null }`;
          const body = describeItems(`await context.GetOrCreateSchemaAsync(typeof(${v.body}), null, ct)`, v.items);
          const schema = v.bodyLiteral !== undefined ? `global::${writer.registryNamespace}.ContractsOpenApi.LiteralSchema(${q(JSON.stringify(v.bodyLiteral))}${v.bodyNullable && v.bodyLiteral !== null ? ", true" : ""})` : v.bodyNullable ? `new ${OA}.OpenApiSchema { AnyOf = [${body}, ${nil}] }` : body;
          answerLines.push(`                SetResponseContent(operation, ${q(v.media)}, ${schema}, ${keys});`);
        }
      }
    }
    // OpenAPI describes headers per status, not per media type. A header is required only if all forms require it.
    const combined = new Map<string, HeaderSpec[]>();
    for (const h of vs.flatMap((v) => v.headers)) {
      const key = h.name.toLowerCase();
      combined.set(key, [...(combined.get(key) ?? []), h]);
    }
    for (const hs of combined.values()) {
      const required = vs.every((v) => v.headers.some((h) => h.name.toLowerCase() === hs[0].name.toLowerCase() && !h.optional));
      const schemas = [...new Set(hs.map((h) => h.schema))];
      const schema = schemas.length === 1 ? schemas[0] : `new ${OA}.OpenApiSchema { AnyOf = [${schemas.join(", ")}] }`;
      headerLines.push(`                SetResponseHeader(operation, ${q(hs[0].name)}, ${required ? "true" : "false"}, ${schema}, ${keys});`);
    }
  }
  const requestLiteral = bodyCode?.literal;
  const invalidRequestItems = invalidUnionItems(bodyCode?.items, "request.Body");
  // ASP.NET adds a default 200 when no exact response metadata was registered, including range-only operations.
  if (!produces.length) answerLines.unshift('                operation.Responses?.Remove("200");');
  const needsTransformer = extensions.length > 0 || specs.length > 0 || !!bodyCode || headerLines.length > 0 || answerLines.length > 0;
  const transformer = needsTransformer
    ? [
      "            builder.AddOpenApiOperationTransformer(async (operation, context, ct) =>",
      "            {",
      ...(specs.length ? ["                operation.Parameters ??= [];", ...specs.map((p) => `                SetParameter(operation, ${q(p.name)}, ${OA}.ParameterLocation.${p.location}, ${p.required ? "true" : "false"}, ${p.schema}${p.description ? `, ${q(p.description)}` : ""});`)] : []),
      ...(bodyCode ? [
        `                operation.RequestBody = new ${OA}.OpenApiRequestBody`,
        "                {",
        `                    Required = ${bodyCode.required ? "true" : "false"},`,
        `                    Content = new global::System.Collections.Generic.Dictionary<string, ${OA}.OpenApiMediaType>`,
        "                    {",
        ...bodyCode.media.map((m) => `                        [${q(m)}] = new ${OA}.OpenApiMediaType { Schema = ${requestLiteral === undefined ? describeItems(`await context.GetOrCreateSchemaAsync(typeof(${bodyCode.type}), null, ct)`, bodyCode.items) : `global::${writer.registryNamespace}.ContractsOpenApi.LiteralSchema(${q(JSON.stringify(requestLiteral))})`} },`),
        "                    },",
        "                };",
      ] : []),
      ...answerLines,
      ...headerLines,
      ...(extensions.length ? [
        `                operation.Extensions ??= new global::System.Collections.Generic.Dictionary<string, ${OA}.IOpenApiExtension>();`,
        ...extensions.map(([k, v]) => `                operation.Extensions[${q(String(k))}] = new ${OA}.JsonNodeExtension(global::System.Text.Json.Nodes.JsonNode.Parse(${q(JSON.stringify(v))})!);`),
      ] : []),
      ...(bodyCode && requestLiteral === undefined || answerLines.some((l) => l.includes("await ")) ? [] : ["                await global::System.Threading.Tasks.Task.CompletedTask;"]),
      "            });",
    ]
    : [];
  const uuidPathParameters = new Set(specs.filter((p) => p.location === "Path" && p.uuid).map((p) => p.name));
  const routePattern = http.path.replace(/\{([^}:]+)\}/g, (m, name) => uuidPathParameters.has(name) ? `{${name}:guid}` : m);
  const summary = getSummary(program, http.operation);
  const operationDescription = getDoc(program, http.operation);
  const doc = writer.docs ? summary ?? getDoc(program, http.operation) : undefined;
  writer.addFile(csNs, `${base}EndpointBase`, [
    `namespace ${csNs};`, "",
    `/// <summary>`,
    `/// The route, the statuses and the answers of ${route}${doc ? `: ${doc.replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;")}` : ""}.`,
    `/// The endpoint inherits it and gives the access rules, the handler and what the contract does not say.`,
    `/// </summary>`,
    `public abstract class ${base}EndpointBase : ${FE}.Endpoint<${request}, ${response}>`, "{",
    `    public const string Route = ${q(http.path)};`, "",
    // A path parameter that is a uuid is constrained in the route (`{id:guid}`), as ASP.NET Core routes are written: a segment that ASP.NET Core does not read as a GUID does not match this route, so the endpoint, its filters and its hooks do not run (the request is a 404 unless another route matches it). The `guid` constraint also admits the compact and the braced forms of a GUID (it uses `Guid.TryParse`); the parameter reaches the endpoint as the text that was sent. The document keeps `{id}`.
    ...(routePattern !== http.path ? [`    private const string RoutePattern = ${q(routePattern)};`, ""] : []),
    `    public const string OperationName = ${q(operationId)};`, "",
    "    public sealed override void Configure()", "    {",
    `        ${verb}(${routePattern !== http.path ? "RoutePattern" : "Route"});`,
    // FastEndpoints' default binder rejects a DTO with no public properties unless the whole application opts in.
    "        ConfigureAccess();",
    "        Description(builder =>", "        {",
    "            builder",
    `                .WithName(OperationName)`,
    ...(tags.length ? [`                .WithTags(${tags.map(q).join(", ")})`] : []),
    ...(summary ? [`                .WithSummary(${q(summary)})`] : []),
    // What the contract says of the operation (`@doc`) is in the document too.
    ...(operationDescription ? [`                .WithDescription(${q(operationDescription)})`] : []),
    ...produces.map((p) => `                ${p}`),
    "                ;",
    ...transformer,
    "            ConfigureDescription(builder);",
    "        }, clearDefaults: true);", "    }", "",
    "    /// <summary>Who may call the endpoint, and the filters of the route: <c>AllowAnonymous()</c>, <c>Policies(...)</c>, <c>Options(...)</c>. The contract does not say it, so each endpoint states it.</summary>",
    "    protected abstract void ConfigureAccess();", "",
    "    /// <summary>Adds to the description of the operation what the contract does not say (a schema, a security requirement).</summary>",
    "    protected virtual void ConfigureDescription(global::Microsoft.AspNetCore.Builder.RouteHandlerBuilder builder)", "    {", "    }", "",
    `    /// <summary>The handler: answers with one of the statuses of the contract.</summary>`,
    `    protected abstract global::System.Threading.Tasks.Task<${result}> AnswerAsync(${request} request, global::System.Threading.CancellationToken ct);`, "",
    `    public sealed override async global::System.Threading.Tasks.Task HandleAsync(${request} request, global::System.Threading.CancellationToken ct)`, "    {",
    ...fixed.flatMap((h, i) => {
      const value = `header${i}[0]`;
      const mismatch = typeof h.value === "number" ? `!MatchesNumberHeader(${value}, ${q(JSON.stringify(h.value))})`
        : typeof h.value === "boolean" ? `!bool.TryParse(${value}, out var flag${i}) || flag${i} != ${h.value}`
        : h.name.toLowerCase() === "content-type" ? `!MatchesContentType(${value}, ${q(h.value)})`
        : `!string.Equals(${value}, ${q(h.value)}, global::System.StringComparison.Ordinal)`;
      // (A body that may be left out has no type when it is: the type is checked when the request has one.)
      const bodyless = h.name.toLowerCase() === "content-type" && bodyCode && !bodyCode.required ? "(HttpContext.Request.ContentLength > 0 || HttpContext.Request.Headers.ContainsKey(\"Transfer-Encoding\")) && " : "";
      return [
        `        if (${bodyless}(!HttpContext.Request.Headers.TryGetValue(${q(h.name)}, out var header${i}) || header${i}.Count != 1 || ${mismatch}))`,
        "        {", `            await OnInvalidFixedHeaderAsync(${q(h.name)}, ct);`, "            return;", "        }", "",
      ];
    }),
    ...required.flatMap((r) => [
      `        if (request.${r.prop} is null)`,
      "        {", `            await OnMissingParameterAsync(${q(r.location)}, ${q(r.wire)}, ct);`, "            return;", "        }", "",
    ]),
    ...enumChecks.flatMap((c) => {
      const listed = c.values.map(q).join(" or ");
      const bad = c.differs ?? (c.repeated ? `global::System.Linq.Enumerable.Any(request.${c.prop}, value => value is not (${listed}))` : `request.${c.prop} is not (${listed})`);
      return [
        `        if (${c.location === "path" ? "" : `request.${c.prop} is not null && `}${bad})`,
        "        {", `            await OnInvalidParameterAsync(${q(c.location)}, ${q(c.wire)}, ct);`, "            return;", "        }", "",
      ];
    }),
    ...(invalidRequestItems ? [
      `        if (request.Body is not null && ${invalidRequestItems})`,
      "        {", "            await OnInvalidBodyAsync(ct);", "            return;", "        }", "",
    ] : []),
    ...(requestLiteral === undefined ? [] : [
      `        if (${bodyCode!.required ? "" : `request.${bodyCode!.raw}.ValueKind != global::System.Text.Json.JsonValueKind.Undefined && `}request.Body is null)`,
      "        {", "            await OnInvalidBodyAsync(ct);", "            return;", "        }", "",
    ]),
    "        await SendAnswerAsync(await AnswerAsync(request, ct));", "    }", "",
    // The endpoint answers a request it rejects with HTTP 400 and no body. A contract whose 400 has a body (a problem) says what the answer is, and the endpoint cannot make it:
    // the hook is then the application's to write (it sends the contract's own 400 with SendAnswerAsync), and does not compile until it is.
    ...(required.length ? [
      `    /// <summary>Rejects a request that lacks a query parameter or a header the contract requires (<paramref name="location"/> is <c>query</c> or <c>header</c>). ${badRequestBody ? "The 400 of the contract has a body: send it with <c>SendAnswerAsync</c>." : "Override to send the contract's own bad-request body."}</summary>`,
      ...(badRequestBody
        ? ["    protected abstract global::System.Threading.Tasks.Task OnMissingParameterAsync(string location, string name, global::System.Threading.CancellationToken ct);"]
        : ["    protected virtual global::System.Threading.Tasks.Task OnMissingParameterAsync(string location, string name, global::System.Threading.CancellationToken ct)", "    {", "        return Send.ResultAsync(global::Microsoft.AspNetCore.Http.Results.BadRequest());", "    }"]), "",
    ] : []),
    ...(invalidRequestItems || requestLiteral !== undefined ? [
      `    /// <summary>Rejects a request body that is not what the contract says (a literal it does not match, a null entry in a list that allows none). ${badRequestBody ? "The 400 of the contract has a body: send it with <c>SendAnswerAsync</c>." : "Override to send the contract's own bad-request body."}</summary>`,
      ...(badRequestBody
        ? ["    protected abstract global::System.Threading.Tasks.Task OnInvalidBodyAsync(global::System.Threading.CancellationToken ct);"]
        : ["    protected virtual global::System.Threading.Tasks.Task OnInvalidBodyAsync(global::System.Threading.CancellationToken ct)", "    {", "        return Send.ResultAsync(global::Microsoft.AspNetCore.Http.Results.BadRequest());", "    }"]), "",
    ] : []),
    ...(enumChecks.length ? [
      `    /// <summary>Rejects a parameter that is not one of the values the contract lists (<paramref name="location"/> is <c>path</c>, <c>query</c> or <c>header</c>). ${badRequestBody ? "The 400 of the contract has a body: send it with <c>SendAnswerAsync</c>." : "Override to send the contract's own bad-request body."}</summary>`,
      ...(badRequestBody
        ? ["    protected abstract global::System.Threading.Tasks.Task OnInvalidParameterAsync(string location, string name, global::System.Threading.CancellationToken ct);"]
        : ["    protected virtual global::System.Threading.Tasks.Task OnInvalidParameterAsync(string location, string name, global::System.Threading.CancellationToken ct)", "    {", "        return Send.ResultAsync(global::Microsoft.AspNetCore.Http.Results.BadRequest());", "    }"]), "",
    ] : []),
    ...(fixed.length ? [
      `    /// <summary>Rejects a missing or incorrect fixed request header. ${badRequestBody ? "The 400 of the contract has a body: send it with <c>SendAnswerAsync</c>." : "Override to send the contract's own bad-request body."}</summary>`,
      ...(badRequestBody
        ? ["    protected abstract global::System.Threading.Tasks.Task OnInvalidFixedHeaderAsync(string name, global::System.Threading.CancellationToken ct);"]
        : ["    protected virtual global::System.Threading.Tasks.Task OnInvalidFixedHeaderAsync(string name, global::System.Threading.CancellationToken ct)", "    {", "        return Send.ResultAsync(global::Microsoft.AspNetCore.Http.Results.BadRequest());", "    }"]), "",
    ] : []),
    "    /// <summary>Writes an answer of the contract: its status, its content type and its body. For an answer made outside the handler (a failed validation).</summary>",
    `    protected global::System.Threading.Tasks.Task SendAnswerAsync(${result} result)`, "    {",
    "        return Send.ResultAsync(result.ToHttpResult());", "    }",
    ...(fixed.some((h) => typeof h.value === "number") ? [
      "",
      "    private static bool MatchesNumberHeader(string? value, string literal)", "    {",
      "        if (value is null) return false;",
      "        try", "        {",
      "            using var document = global::System.Text.Json.JsonDocument.Parse(value);",
      `            return global::${writer.registryNamespace}.ContractsOpenApi.MatchesLiteral(document.RootElement, literal);`, "        }",
      "        catch (global::System.Text.Json.JsonException)", "        {", "            return false;", "        }", "    }",
    ] : []),
    ...(fixed.some((h) => h.name.toLowerCase() === "content-type") ? [
      "",
      "    private static bool MatchesContentType(string? value, string expected)", "    {",
      "        return global::Microsoft.Net.Http.Headers.MediaTypeHeaderValue.TryParse(value, out var actual) && !actual.MediaType.Value!.Contains('*') &&",
      "            actual.IsSubsetOf(global::Microsoft.Net.Http.Headers.MediaTypeHeaderValue.Parse(expected));", "    }",
    ] : []),
    ...(specs.length ? [
      "",
      `    private static void SetParameter(${OA}.OpenApiOperation operation, string name, ${OA}.ParameterLocation location, bool required, ${OA}.OpenApiSchema schema, string? description = null)`, "    {",
      `        var parameter = global::System.Linq.Enumerable.FirstOrDefault(global::System.Linq.Enumerable.OfType<${OA}.OpenApiParameter>(operation.Parameters!), p => string.Equals(p.Name, name, global::System.StringComparison.OrdinalIgnoreCase) && p.In == location);`,
      "        if (parameter is null)", "        {",
      `            parameter = new ${OA}.OpenApiParameter { Name = name, In = location };`,
      "            operation.Parameters!.Add(parameter);", "        }", "",
      "        parameter.Required = required;", "        parameter.Schema = schema;", "        if (description is not null)", "        {", "            parameter.Description = description;", "        }", "    }",
    ] : []),
    ...(answerLines.length ? [
      "",
      `    private static ${OA}.OpenApiResponse EnsureResponse(${OA}.OpenApiOperation operation, string key)`, "    {",
      `        operation.Responses ??= new ${OA}.OpenApiResponses();`,
      `        if (operation.Responses.TryGetValue(key, out var found) && found is ${OA}.OpenApiResponse existing)`, "        {", "            return existing;", "        }", "",
      "        var reason = int.TryParse(key, out var status) ? global::Microsoft.AspNetCore.WebUtilities.ReasonPhrases.GetReasonPhrase(status) : string.Empty;",
      `        var response = new ${OA}.OpenApiResponse { Description = reason.Length == 0 ? $"HTTP {key}" : reason };`,
      "        operation.Responses[key] = response;", "        return response;", "    }",
    ] : []),
    ...(answerLines.some((l) => l.includes("SetResponseContent")) ? [
      "",
      `    private static void SetResponseContent(${OA}.OpenApiOperation operation, string media, ${OA}.IOpenApiSchema schema, params string[] keys)`, "    {",
      "        foreach (var key in keys)", "        {",
      `            var response = (${OA}.OpenApiResponse)operation.Responses![key];`,
      `            response.Content ??= new global::System.Collections.Generic.Dictionary<string, ${OA}.OpenApiMediaType>();`,
      `            response.Content[media] = new ${OA}.OpenApiMediaType { Schema = schema };`, "        }", "    }",
    ] : []),
    ...(headerLines.length ? [
      "",
      `    private static void SetResponseHeader(${OA}.OpenApiOperation operation, string name, bool required, ${OA}.OpenApiSchema schema, params string[] keys)`, "    {",
      "        foreach (var key in keys)", "        {",
      `            var response = (${OA}.OpenApiResponse)operation.Responses![key];`,
      `            response.Headers ??= new global::System.Collections.Generic.Dictionary<string, ${OA}.IOpenApiHeader>();`,
      `            response.Headers[name] = new ${OA}.OpenApiHeader { Required = required, Schema = schema };`, "        }", "    }",
    ] : []),
    "}", "",
  ].join("\n"));
}
