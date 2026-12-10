/** Writes the C# endpoint skeleton of each operation: the request FastEndpoints binds, the results a handler may answer with, and the base class that owns the route and the answers. */
import { getTags, type Program, type Type } from "@typespec/compiler";
import type { HttpOperation, HttpService } from "@typespec/http";
import { getExtensions } from "@typespec/openapi";
import { Refusal } from "../config.js";
import { elementType, type Op, readOp } from "../typescript/contract.js";
import { isNullable, type CSharpWriter, type Limits, type Ref } from "./types.js";
import { member, q, xmlDoc } from "./names.js";

const FE = "global::FastEndpoints";
const OA = "global::Microsoft.OpenApi";

/** A parameter of the operation as the document states it. */
interface ParamSpec { name: string; location: "Path" | "Query" | "Header"; required: boolean; schema: string }

/** The OpenApiSchema of a parameter, as C# code: its type, its format and the limits the contract states. */
function schemaCode(ref: Ref, l: Limits, where: string): string {
  const fields: string[] = [];
  if (ref.kind === "array" && ref.item) {
    fields.push(`Type = ${OA}.JsonSchemaType.Array`, `Items = ${schemaCode(ref.item, {}, where)}`);
    if (l.minItems !== undefined) fields.push(`MinItems = ${l.minItems}`);
    if (l.maxItems !== undefined) fields.push(`MaxItems = ${l.maxItems}`);
  } else {
    const j = ref.json;
    if (!j) throw new Refusal(`${where}: a parameter of the type ${ref.code} is not generated to C# yet: only text, numbers, booleans, enums and lists of them`);
    fields.push(`Type = ${OA}.JsonSchemaType.${j.type[0].toUpperCase()}${j.type.slice(1)}`);
    const format = l.format ?? j.format;
    if (format) fields.push(`Format = ${q(format)}`);
    if (j.values) fields.push(`Enum = [${j.values.map((v) => `global::System.Text.Json.Nodes.JsonValue.Create(${q(v)})!`).join(", ")}]`);
    if (l.minLength !== undefined) fields.push(`MinLength = ${l.minLength}`);
    if (l.maxLength !== undefined) fields.push(`MaxLength = ${l.maxLength}`);
    if (l.pattern !== undefined) fields.push(`Pattern = ${q(l.pattern)}`);
    if (l.min !== undefined) fields.push(`Minimum = ${q(String(l.min))}`);
    if (l.max !== undefined) fields.push(`Maximum = ${q(String(l.max))}`);
    if (l.minX !== undefined) fields.push(`ExclusiveMinimum = ${q(String(l.minX))}`);
    if (l.maxX !== undefined) fields.push(`ExclusiveMaximum = ${q(String(l.maxX))}`);
  }
  return `new ${OA}.OpenApiSchema { ${fields.join(", ")} }`;
}

/** The name of each status a variant is called after; any other is `Status<number>`. */
const STATUS_NAMES: Record<number, string> = {
  200: "Ok", 201: "Created", 202: "Accepted", 204: "NoContent", 400: "BadRequest", 401: "Unauthorized", 403: "Forbidden", 404: "NotFound", 405: "MethodNotAllowed",
  406: "NotAcceptable", 408: "RequestTimeout", 409: "Conflict", 410: "Gone", 412: "PreconditionFailed", 413: "PayloadTooLarge", 415: "UnsupportedMediaType",
  422: "UnprocessableEntity", 423: "Locked", 428: "PreconditionRequired", 429: "TooManyRequests", 500: "InternalServerError", 501: "NotImplemented",
  502: "BadGateway", 503: "ServiceUnavailable", 504: "GatewayTimeout",
};

interface Variant {
  status: number;
  name: string;
  /** The C# type of the body, when the status has one. */
  body?: string;
  media: string;
}

const VERBS: Record<string, string> = { get: "Get", post: "Post", put: "Put", patch: "Patch", delete: "Delete", head: "Head" };

/** The tags of an operation: those of the interfaces and namespaces it sits in, outermost first, and its own. */
function tagsOf(program: Program, operation: HttpOperation["operation"]): string[] {
  const containers: any[] = [];
  for (let c: any = operation.interface ?? operation.namespace; c; c = c.namespace) containers.unshift(c);
  return [...new Set([...containers.flatMap((c) => getTags(program, c)), ...getTags(program, operation)])];
}

/** Writes the files of the operations of each service of the contract. */
export function writeEndpoints(program: Program, writer: CSharpWriter, services: HttpService[]): void {
  for (const svc of services) {
    writer.hintNamespace = svc.namespace;
    const csNs = writer.csNamespace(svc.namespace);
    for (const http of svc.operations) {
      const o = readOp(program, true, () => undefined, [], svc.namespace, http);
      writeOperation(program, writer, csNs, http, o);
    }
  }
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
  writer.addFile(csNs, name, [
    `namespace ${csNs};`, "",
    "/// <summary>What the schemas of the generated types state and the C# types cannot: register it once with the OpenAPI options of the application.</summary>",
    `public static class ${name}`, "{",
    "    public static void Configure(global::Microsoft.AspNetCore.OpenApi.OpenApiOptions options)", "    {",
    "        options.AddSchemaTransformer(Transform);", "    }", "",
    "    /// <summary>On a generated type: a property the contract may leave out and does not let be null, which the schema of the type does not say may be null.</summary>",
    "    [global::System.AttributeUsage(global::System.AttributeTargets.Class, AllowMultiple = true)]",
    "    public sealed class WithoutNullAttribute : global::System.Attribute", "    {",
    "        public WithoutNullAttribute(string property)", "        {", "            Property = property;", "        }", "",
    "        public string Property { get; }", "    }", "",
    `    private static global::System.Threading.Tasks.Task Transform(${OA}.OpenApiSchema schema, global::Microsoft.AspNetCore.OpenApi.OpenApiSchemaTransformerContext context, global::System.Threading.CancellationToken ct)`, "    {",
    "        foreach (var attribute in global::System.Attribute.GetCustomAttributes(context.JsonTypeInfo.Type, typeof(WithoutNullAttribute)))", "        {",
    "            StripNull(schema, ((WithoutNullAttribute)attribute).Property);", "        }", "",
    "        return global::System.Threading.Tasks.Task.CompletedTask;", "    }", "",
    `    private static void StripNull(${OA}.OpenApiSchema schema, string property)`, "    {",
    `        if (schema.Properties is null || !schema.Properties.TryGetValue(property, out var value) || value is not ${OA}.OpenApiSchema current)`, "        {", "            return;", "        }", "",
    "        if (current.OneOf is { Count: 1 })", "        {", "            schema.Properties[property] = current.OneOf[0];", "            return;", "        }", "",
    `        if (current.Type is { } type)`, "        {", `            current.Type = type & ~${OA}.JsonSchemaType.Null;`, "        }", "    }", "}", "",
  ].join("\n"));
}

function writeOperation(program: Program, writer: CSharpWriter, csNs: string, http: HttpOperation, o: Op): void {
  const route = `${o.verb.toUpperCase()} ${o.path}`;
  const verb = VERBS[o.verb];
  if (!verb) throw new Refusal(`${route}: the method ${o.verb} is not generated to C#`);
  if (o.events) throw new Refusal(`${route}: a stream of events is not generated to C# yet`);
  if (o.body && o.body.kind !== "json") throw new Refusal(`${route}: a ${o.body.kind} request body is not generated to C# yet`);
  const base = member(o.type);

  // The request: what FastEndpoints binds the route, the query, the headers and the body to.
  const props: string[] = [];
  const specs: ParamSpec[] = [];
  const used = new Set<string>();
  for (const p of o.params) {
    if (p.kind === "cookie") throw new Refusal(`${route}: the cookie ${p.name} is not generated to C# yet`);
    // A list parameter (`ids=1&ids=2`) is bound to a list of its element: the element is what the schema and the constraints are of.
    const type = writer.ref(p.repeated ? elementType(p.type) : p.type, p.target, `${base}${member(p.field)}`);
    const name = member(p.field);
    if (used.has(name) || name === "Body") throw new Refusal(`${route}: the parameter ${p.name} is the member ${name}, which is taken: rename it in the contract`);
    used.add(name);
    const list = p.repeated ? `global::System.Collections.Generic.IReadOnlyList<${type.code}>` : type.code;
    const elementRef: Ref = p.repeated ? { code: list, value: false, kind: "array", item: type } : type;
    const attrs: string[] = [];
    const rename = p.name.toLowerCase() === name.toLowerCase() ? [] : [`[${FE}.BindFrom(${q(p.name)})]`];
    // A path parameter is always there. A query parameter or a header that is required by the contract is checked by the handler, which answers with the contract's problem:
    // FastEndpoints would answer with its own for a missing one.
    // The document states each parameter itself (the base class adds it), so FastEndpoints is told to leave its own description of a header out (a query parameter has no such switch in FastEndpoints 8.2).
    if (p.kind === "path") attrs.push(`[${FE}.RouteParam]`, ...rename);
    else if (p.kind === "query") attrs.push(`[${FE}.QueryParam(IsRequired = false)]`, ...rename);
    else attrs.push(`[${FE}.FromHeader(${q(p.name)}, isRequired: false, removeFromSchema: true)]`);
    attrs.push(...writer.constraints(p.target, elementRef));
    specs.push({ name: p.name, location: p.kind === "path" ? "Path" : p.kind === "query" ? "Query" : "Header", required: p.kind === "path" || !p.optional, schema: schemaCode(elementRef, writer.limits(p.target, elementRef), `${route}: the parameter ${p.name}`) });
    const optional = p.kind !== "path";
    props.push(`${p.description ? xmlDoc([p.description], "    ") : ""}${attrs.map((a) => `    ${a}`).join("\n")}\n    public ${p.kind === "path" ? "required " : ""}${list}${optional ? "?" : ""} ${name} { get; set; }`);
  }
  let bodyCode: { type: string; required: boolean } | undefined;
  if (o.body) {
    const ref = writer.ref(o.body.type, o.body.target, `${base}Body`);
    if (isNullable(o.body.type)) throw new Refusal(`${route}: a request body that may be null is not generated to C#`);
    used.add("Body");
    bodyCode = { type: ref.code, required: !o.body.optional };
    props.push(`    [${FE}.FromBody]\n    public ${ref.code}? Body { get; set; }`);
  }
  const request = `${base}Request`;
  writer.addFile(csNs, request, [
    `namespace ${csNs};`, "",
    `/// <summary>What FastEndpoints binds the request of ${route} to.</summary>`,
    `public sealed class ${request}`, "{", props.join("\n\n"), "}", "",
  ].join("\n").replace("{\n\n}", "{\n}"));

  // The statuses the contract lists, each a variant of the result.
  const variants: Variant[] = [];
  const add = (status: number, end: number | undefined, type: Type | undefined, target: Type | undefined, media: string, extra: boolean, headers: number) => {
    if (end !== undefined) throw new Refusal(`${route}: a range of statuses (${status} to ${end}) is not generated to C# yet`);
    if (extra) throw new Refusal(`${route}: the status ${status} is listed with more than one body, which is not generated to C# yet`);
    if (headers) throw new Refusal(`${route}: the response headers of the status ${status} are not generated to C# yet`);
    let name = STATUS_NAMES[status] ?? `Status${status}`;
    if (variants.some((v) => v.name === name)) name = `Status${status}`;
    const body = type ? writer.ref(type, target ?? type, `${base}${name}`) : undefined;
    if (type && isNullable(type)) throw new Refusal(`${route}: the body of the status ${status} may be null, which is not generated to C#`);
    variants.push({ status, name, body: body?.code, media });
  };
  for (const a of o.answers) {
    if (a.blob) throw new Refusal(`${route}: a binary response is not generated to C# yet`);
    if (a.media && a.media !== "application/json" && !a.media.endsWith("+json")) throw new Refusal(`${route}: the response media type ${a.media} is not generated to C# yet`);
    add(a.status, a.end, a.type, a.target, a.media, false, a.headers.length);
  }
  for (const r of o.refusals) {
    if (r.media && r.media !== "application/json" && !r.media.endsWith("+json")) throw new Refusal(`${route}: the response media type ${r.media} is not generated to C# yet`);
    add(r.status, r.end, r.type, r.target, r.media, !!r.more?.length || r.media.includes(","), r.headerCount ?? 0);
  }
  variants.sort((a, b) => a.status - b.status);

  const result = `${base}Result`;
  const statusLabel = (v: Variant) => `${v.status} ${v.body ? "with its body" : "without a body"}`;
  const send = variants.map((v) => {
    const media = v.media && v.media !== "application/json" ? `, contentType: ${q(v.media)}` : "";
    const answer = v.body
      ? `global::Microsoft.AspNetCore.Http.TypedResults.Json(answer.Body, statusCode: ${v.status}${media})`
      : `global::Microsoft.AspNetCore.Http.Results.StatusCode(${v.status})`;
    return `            ${result}.${v.name} answer => ${answer},`;
  });
  writer.addFile(csNs, result, [
    `namespace ${csNs};`, "",
    `/// <summary>What the handler of ${route} answers with: one variant for each status the contract lists.</summary>`,
    `public abstract record ${result}`, "{", `    private ${result}()`, "    {", "    }", "",
    "    /// <summary>The statuses the contract lists. Whatever answers the operation (the handler, a filter of the route, a failed validation) answers with one of them.</summary>",
    `    public static global::System.Collections.Generic.IReadOnlyList<int> Statuses { get; } = [${variants.map((v) => v.status).join(", ")}];`, "",
    "    /// <summary>The HTTP answer for this result: its status, its content type and its body.</summary>",
    "    public global::Microsoft.AspNetCore.Http.IResult ToHttpResult()", "    {",
    "        return this switch", "        {",
    ...send,
    "            _ => throw new global::System.InvalidOperationException($\"The result {GetType().Name} is not one the contract lists.\"),",
    "        };", "    }", "",
    variants.map((v) => `    /// <summary>The status ${statusLabel(v)}.</summary>\n    public sealed record ${v.name}(${v.body ? `${v.body} Body` : ""}) : ${result}\n    {\n        public const int StatusCode = ${v.status};\n    }`).join("\n\n"),
    "}", "",
  ].join("\n"));

  // The endpoint base class.
  const successBodies = variants.filter((v) => v.status < 400 && v.body).map((v) => v.body!);
  const response = successBodies.length === 1 ? successBodies[0] : "object";
  const extensions = [...(getExtensions(program, http.operation) as ReadonlyMap<string, unknown>).entries()].filter(([k]) => String(k).startsWith("x-"));
  const tags = tagsOf(program, http.operation);
  const produces = variants.map((v) => {
    const media = v.media && v.media !== "application/json" ? `, ${q(v.media)}` : "";
    return v.body ? `.Produces<${v.body}>(${v.status}${media})` : `.Produces(${v.status})`;
  });
  const needsTransformer = extensions.length > 0 || specs.length > 0 || !!bodyCode;
  const transformer = needsTransformer
    ? [
      "            builder.AddOpenApiOperationTransformer(async (operation, context, ct) =>",
      "            {",
      ...(specs.length ? ["                operation.Parameters ??= [];", ...specs.map((p) => `                SetParameter(operation, ${q(p.name)}, ${OA}.ParameterLocation.${p.location}, ${p.required ? "true" : "false"}, ${p.schema});`)] : []),
      ...(bodyCode ? [
        `                operation.RequestBody = new ${OA}.OpenApiRequestBody`,
        "                {",
        `                    Required = ${bodyCode.required ? "true" : "false"},`,
        `                    Content = new global::System.Collections.Generic.Dictionary<string, ${OA}.OpenApiMediaType>`,
        "                    {",
        `                        ["application/json"] = new ${OA}.OpenApiMediaType { Schema = await context.GetOrCreateSchemaAsync(typeof(${bodyCode.type}), null, ct) },`,
        "                    },",
        "                };",
      ] : []),
      ...(extensions.length ? [
        `                operation.Extensions ??= new global::System.Collections.Generic.Dictionary<string, ${OA}.IOpenApiExtension>();`,
        ...extensions.map(([k, v]) => `                operation.Extensions[${q(String(k))}] = new ${OA}.JsonNodeExtension(global::System.Text.Json.Nodes.JsonNode.Parse(${q(JSON.stringify(v))})!);`),
      ] : []),
      ...(bodyCode ? [] : ["                await global::System.Threading.Tasks.Task.CompletedTask;"]),
      "            });",
    ]
    : [];
  const doc = o.summary ?? o.description;
  writer.addFile(csNs, `${base}EndpointBase`, [
    `namespace ${csNs};`, "",
    `/// <summary>`,
    `/// The route, the statuses and the answers of ${route}${doc ? `: ${doc.replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;")}` : ""}.`,
    `/// The endpoint inherits it and gives the access rules, the handler and what the contract does not say.`,
    `/// </summary>`,
    `public abstract class ${base}EndpointBase : ${FE}.Endpoint<${request}, ${response}>`, "{",
    `    public const string Route = ${q(o.path)};`, "",
    `    public const string OperationName = ${q(o.operationId)};`, "",
    "    public sealed override void Configure()", "    {",
    `        ${verb}(Route);`,
    "        ConfigureAccess();",
    "        Description(builder =>", "        {",
    "            builder",
    `                .WithName(OperationName)`,
    ...(tags.length ? [`                .WithTags(${tags.map(q).join(", ")})`] : []),
    ...(o.summary ? [`                .WithSummary(${q(o.summary)})`] : []),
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
    "        await SendAnswerAsync(await AnswerAsync(request, ct));", "    }", "",
    "    /// <summary>Writes an answer of the contract: its status, its content type and its body. For an answer made outside the handler (a failed validation).</summary>",
    `    protected global::System.Threading.Tasks.Task SendAnswerAsync(${result} result)`, "    {",
    "        return Send.ResultAsync(result.ToHttpResult());", "    }",
    ...(specs.length ? [
      "",
      `    private static void SetParameter(${OA}.OpenApiOperation operation, string name, ${OA}.ParameterLocation location, bool required, ${OA}.OpenApiSchema schema)`, "    {",
      `        var parameter = global::System.Linq.Enumerable.FirstOrDefault(global::System.Linq.Enumerable.OfType<${OA}.OpenApiParameter>(operation.Parameters!), p => string.Equals(p.Name, name, global::System.StringComparison.OrdinalIgnoreCase) && p.In == location);`,
      "        if (parameter is null)", "        {",
      `            parameter = new ${OA}.OpenApiParameter { Name = name, In = location };`,
      "            operation.Parameters!.Add(parameter);", "        }", "",
      "        parameter.Required = required;", "        parameter.Schema = schema;", "    }",
    ] : []),
    "}", "",
  ].join("\n"));
}
