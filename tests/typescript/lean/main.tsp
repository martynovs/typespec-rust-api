import "@typespec/http";

using Http;

/** A contract that uses almost nothing of the client's helpers, with a field named like one of them: nothing is imported that is not called. */
@service(#{ title: "Lean" })
namespace Lean;

@route("/m") @get op get(@query segment?: string, @query validate?: string): string;
