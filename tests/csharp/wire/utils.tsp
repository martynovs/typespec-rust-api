import "@typespec/http";
using Http;

// Contract models can use the same namespace and names as the helper.
@service namespace Utils;
model Optional { amount?: int32 | null; }
model OptionalValidation { rule: Optional; }
model OptionalConverterFactory { rule: OptionalValidation; }
@route("/utils") @get op readUtils(): OptionalConverterFactory;
