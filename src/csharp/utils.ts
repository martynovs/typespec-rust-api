import { Refusal } from "../config.js";
import type { CSharpWriter } from "./types.js";

/** Shared wire helpers. This output is identical across compiles into the same namespace. */
export function writeUtils(writer: CSharpWriter): void {
  const csNs = writer.registryNamespace;
  if (writer.isTaken(csNs, "Utils")) throw new Refusal(`${csNs}.Utils is reserved for generated C# utilities: rename or move the conflicting contract type`);
  const json = "global::System.Text.Json";
  const serialization = `${json}.Serialization`;
  const metadata = `${serialization}.Metadata`;
  const validation = "global::System.ComponentModel.DataAnnotations";
  writer.addFile(`${csNs}.Utils`, "Optional.g", [
    `namespace ${csNs}.Utils;`, "",
    "/// <summary>A JSON property that can be absent, present with null, or present with a value.</summary>",
    `[${serialization}.JsonConverter(typeof(Optional<object>.ConverterFactory))]`,
    "public readonly struct Optional<T> : Optional<object>.IValue, global::System.IEquatable<Optional<T>>", "{",
    "    private readonly T _value;",
    "    public Optional(T value) { _value = value; HasValue = true; }",
    "    public bool HasValue { get; }",
    "    public T Value => HasValue ? _value : throw new global::System.InvalidOperationException(\"The property is absent.\");",
    "    /// <summary>Returns true if supplied, even when the value is null.</summary>",
    "    public bool TryGetValue([global::System.Diagnostics.CodeAnalysis.MaybeNullWhen(false)] out T value)", "    {",
    "        value = _value;", "        return HasValue;", "    }", "",
    "    public bool Equals(Optional<T> other) => HasValue == other.HasValue &&",
    "        (!HasValue || global::System.Collections.Generic.EqualityComparer<T>.Default.Equals(_value, other._value));",
    "    public override bool Equals(object? other) => other is Optional<T> value && Equals(value);",
    "    public override int GetHashCode() => HasValue ? global::System.HashCode.Combine(true, _value) : 0;", "",
    "    internal Optional<T> Map(global::System.Func<T, T> convert) => HasValue ? new Optional<T>(convert(_value)) : default;",
    "    object? Optional<object>.IValue.ValueOrNull => HasValue ? _value : null;",
    "    bool Optional<object>.IValue.IsPresent => HasValue;", "",
    "    /// <summary>Expose optional reference values to the serializer's own reference tracking. Configure before first use.</summary>",
    `    public static void ConfigureReferenceTracking(${json}.JsonSerializerOptions options)`, "    {",
    `        options.TypeInfoResolver = ${metadata}.JsonTypeInfoResolver.WithAddedModifier(`,
    `            options.TypeInfoResolver ?? new ${metadata}.DefaultJsonTypeInfoResolver(), UnwrapReferences);`, "    }", "",
    `    private static void UnwrapReferences(${metadata}.JsonTypeInfo info)`, "    {",
    `        if (info.Kind != ${metadata}.JsonTypeInfoKind.Object) return;`,
    "        for (var i = 0; i < info.Properties.Count; i++)", "        {",
    "            var property = info.Properties[i];",
    "            if (!IsOptional(property.PropertyType) || property.CustomConverter is not null ||",
    "                property.Get is not { } get || property.Set is not { } set) continue;",
    "            var valueType = property.PropertyType.GetGenericArguments()[0];",
    "            if (valueType.IsValueType || valueType == typeof(string) ||",
    "                info.Options.GetConverter(property.PropertyType) is not Optional<object>.IGeneratedConverter) continue;",
    "            var wire = info.CreateJsonPropertyInfo(valueType, property.Name);",
    "            wire.AttributeProvider = property.AttributeProvider;",
    "            wire.Order = property.Order;",
    "            wire.IsRequired = property.IsRequired;",
    "            wire.NumberHandling = property.NumberHandling;",
    "            wire.Get = owner => ((Optional<object>.IValue)get(owner)!).ValueOrNull;",
    "            wire.Set = (owner, value) => set(owner, global::System.Activator.CreateInstance(property.PropertyType, new object?[] { value }));",
    "            wire.ShouldSerialize = (owner, _) => get(owner) is Optional<object>.IValue { IsPresent: true } value &&",
    "                (property.ShouldSerialize?.Invoke(owner, value) ?? true);",
    "            info.Properties[i] = wire;", "        }", "    }", "",
    // A single closed specialization provides the same validation interface and factory for all values.
    "    internal interface IValue { object? ValueOrNull { get; } bool IsPresent { get; } }",
    "    private interface IGeneratedConverter { }", "",
    "    // DataAnnotations validate the wire value rather than the presence wrapper.",
    "    internal static class Validation", "    {",
    "        private static object? Unwrap(object? value) => value is IValue optional ? optional.ValueOrNull : value;", "",
    ...["MinLength", "MaxLength", "StringLength", "RegularExpression", "Range"].flatMap((attr) => [
      `        internal sealed class ${attr}Attribute : ${validation}.${attr}Attribute`, "        {",
      ...(attr === "Range" ? [
        "            public RangeAttribute(int min, int max) : base(min, max) { }",
        "            public RangeAttribute(double min, double max) : base(min, max) { }",
        "            public RangeAttribute(global::System.Type type, string min, string max) : base(type, min, max) { }",
      ] : [`            public ${attr}Attribute(${attr === "RegularExpression" ? "string pattern" : "int length"}) : base(${attr === "RegularExpression" ? "pattern" : "length"}) { }`]),
      "            public override bool IsValid(object? value) => base.IsValid(Unwrap(value));", "        }", "",
    ]), "    }", "",
    "    internal static bool IsOptional(global::System.Type type) => type.IsGenericType && type.GetGenericTypeDefinition() == typeof(Optional<>);", "",
    `    internal sealed class ConverterFactory : ${serialization}.JsonConverterFactory`, "    {",
    "        public override bool CanConvert(global::System.Type typeToConvert) => IsOptional(typeToConvert);",
    `        public override ${serialization}.JsonConverter CreateConverter(global::System.Type typeToConvert, ${json}.JsonSerializerOptions options)`,
    `            => (${serialization}.JsonConverter)global::System.Activator.CreateInstance(typeof(Optional<>.Converter).MakeGenericType(typeToConvert.GetGenericArguments()), nonPublic: true)!;`, "    }", "",
    `    private sealed class Converter : ${serialization}.JsonConverter<Optional<T>>, Optional<object>.IGeneratedConverter`, "    {",
    "        public override bool HandleNull => true;",
    `        public override Optional<T> Read(ref ${json}.Utf8JsonReader reader, global::System.Type typeToConvert, ${json}.JsonSerializerOptions options)`,
    `            => new(${json}.JsonSerializer.Deserialize<T>(ref reader, options)!);`,
    `        public override void Write(${json}.Utf8JsonWriter writer, Optional<T> value, ${json}.JsonSerializerOptions options)`,
    `            => ${json}.JsonSerializer.Serialize(writer, value.Value, options);`, "    }", "}", "",
  ].join("\n"));
}
