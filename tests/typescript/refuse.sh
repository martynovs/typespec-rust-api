#!/usr/bin/env bash
# Contracts (and options) the TypeScript writers refuse: each is compiled with the emitter and must fail with a diagnostic holding the text named.
# `just typescript` runs it.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
work="$root/tests/typescript/generated/refuse"
mkdir -p "$work"
cd "$root"
failed=0

# refuse NAME EXPECTED [OPTION...] < contract
refuse() {
  local name=$1 want=$2; shift 2
  local dir="$work/$name"
  mkdir -p "$dir"
  { cat <<'HEAD'
import "@typespec/http";
import "@typespec/events";
import "@typespec/streams";
import "@typespec/sse";
using Http;
using Events;
using SSE;
@service(#{ title: "Probe" })
namespace Probe;
HEAD
    cat
  } >"$dir/main.tsp"
  local options=(--option "@martynovs/typespec-rust-api.ts-output-dir=$dir/out")
  for extra in "$@"; do options+=(--option "@martynovs/typespec-rust-api.$extra"); done
  if bun x tsp compile "$dir" --emit "$root" "${options[@]}" >"$dir/log" 2>&1; then
    echo "FAIL $name: it compiled, expected a refusal holding \"$want\""; failed=1
  elif ! grep -qF -- "$want" "$dir/log"; then
    echo "FAIL $name: expected a refusal holding \"$want\""; tail -8 "$dir/log" | sed 's/^/    /'; failed=1
  else
    echo "ok   $name (refused)"
  fi
}

refuse visibility "@visibility is not generated" <<'TSP'
model Pet { @visibility(Lifecycle.Read) id: string; name: string }
@route("/p") @get op get(): Pet;
TSP

refuse unused-model-is-left-out-but-a-used-one-is-refused "@visibility is not generated" <<'TSP'
model Unused { @visibility(Lifecycle.Read) id: string }
model Used { @visibility(Lifecycle.Read) id: string }
@route("/p") @get op get(): Used;
TSP

refuse unused-model-in-a-cycle-with-a-used-one "@visibility is not generated" <<'TSP'
model A { x: B; @visibility(Lifecycle.Read) y: string }
model B { a?: A; v: string }
@route("/p") @get op get(): B;
TSP

refuse encode "@encode is not generated" <<'TSP'
model Pet { @encode("unixTimestamp", int32) at: utcDateTime }
@route("/p") @get op get(): Pet;
TSP

refuse discriminated "@discriminated is not generated" <<'TSP'
model A { kind: "a" }
model B { kind: "b" }
@discriminated(#{ envelope: "none" })
union AB { a: A, b: B }
@route("/p") @get op get(): AB;
TSP

refuse self-list "holds itself with no property between" <<'TSP'
model Ids is Ids[];
@route("/p") @get op get(): Ids;
TSP

refuse union-through-a-list-of-itself "holds itself with no property between" <<'TSP'
@route("/p") @get op get(): A;
union A { string, (A | int32)[] }
TSP

refuse json-union-through-containers "holds itself with no property between" <<'TSP'
union Json { string, float64, boolean, (Json | null)[], Record<Json | null> }
@route("/p") @get op get(): Json;
TSP

refuse text-request-body "a request body is JSON, a file" <<'TSP'
@route("/p") @post op put(@header contentType: "text/plain", @body body: string): void;
TSP

refuse json-body-given-a-text-type "the content type text/plain of a JSON request body" <<'TSP'
model A { a: string }
@route("/p") @put op put(@header contentType: "text/plain" | "application/json", @body body: A): void;
TSP

refuse untyped-response "untyped responses are not generated" <<'TSP'
model Loose { a: unknown }
@route("/p") @get op get(): Loose;
TSP

refuse untyped-in-a-tuple "untyped responses are not generated" <<'TSP'
model Loose { pair: [string, unknown] }
@route("/p") @get op get(): Loose;
TSP

refuse parameter-not-text "is not text, a number, a boolean, an enum or a list of them" <<'TSP'
model Filter { a: string }
@route("/p") @get op get(@query filter: Filter): string;
TSP

refuse path-operator "only whole-segment path parameters" <<'TSP'
@route("/p{/id*}") @get op get(@path id: string[]): string;
TSP

refuse same-method "are both the function" <<'TSP'
@route("/a") @get op list_pets(): string;
@route("/b") @get op listPets(): string;
TSP

refuse type-named-z "which the generated code uses" <<'TSP'
model z { a: string }
@route("/p") @get op get(): z;
TSP

refuse stream-name-taken "rename one in the contract" <<'TSP'
@events union ApiError { a: string }
@route("/p") @get op get(): SSEStream<ApiError>;
TSP

refuse two-refusal-bodies "has more than one body" <<'TSP'
model Err { a: string }
@route("/p") @get op get(): string
  | { @statusCode _: 400; @header("content-type") ct: "application/json"; @body body: Err }
  | { @statusCode _: 400; @header("content-type") ct: "text/plain"; @body body: string };
TSP

refuse refusal-with-a-body-then-without "has more than one body (application/json, none)" <<'TSP'
model Err { a: string }
@route("/p") @get op get(): string
  | { @statusCode _: 404; @header("content-type") ct: "application/json"; @body body: Err }
  | { @statusCode _: 404 };
TSP

refuse refusal-without-a-body-then-with "has more than one body (none, application/json)" <<'TSP'
model Err { a: string }
@route("/p") @get op get(): string
  | { @statusCode _: 404 }
  | { @statusCode _: 404; @header("content-type") ct: "application/json"; @body body: Err };
TSP

refuse encode-header "@encode on the response header" <<'TSP'
@route("/p") @get op get(): { @encode("unixTimestamp", int32) @header("last-modified") lm: utcDateTime; @body body: string };
TSP

refuse two-streams "more than one shape for the status 200" <<'TSP'
@events union A { a: string }
@events union B { b: string }
@route("/p") @get op get(): SSEStream<A> | SSEStream<B>;
TSP

refuse one-status-two-sets-of-headers "more than one shape for the status 204" <<'TSP'
@route("/p") @get op get(): { @statusCode _: 204; @header a: string } | { @statusCode _: 204; @header b: string };
TSP

refuse stream-name-not-a-name "rename it in the contract" <<'TSP'
@events union `pet-event` { changed: string }
@route("/p") @get op get(): SSEStream<`pet-event`>;
TSP

refuse stream-named-like-an-import "defines already" <<'TSP'
@events union KyInstance { a: string }
@route("/p") @get op get(): SSEStream<KyInstance>;
TSP

refuse refusal-as-a-stream "a refusal is not a stream of events" <<'TSP'
@events union E { a: string }
@route("/p") @get op get(): string | { @statusCode _: 500; @header("content-type") ct: "text/event-stream"; @body body: SSEStream<E> };
TSP

refuse format-on-a-scalar-property "put the @format on the scalar" <<'TSP'
scalar Name extends string;
model M { @format("email") e: Name }
@route("/p") @get op get(): M;
TSP

refuse type-named-date "which the generated code uses" <<'TSP'
model Date { y: int32 }
@route("/p") @get op get(): Date;
TSP

refuse header-date-scalar "which a header holds as an HTTP date" <<'TSP'
scalar When extends utcDateTime;
@route("/p") @get op get(@header("x-when") when: When): string;
TSP

refuse header-list-of-dates "a list of dates is not generated as a header" <<'TSP'
@route("/p") @get op get(): { @header("x-dates") dates: utcDateTime[]; @body body: string };
TSP

refuse pattern-of-another-flavor "is not a regular expression JavaScript reads" <<'TSP'
model Named { @pattern("(?i)^[a-z]+$") name: string }
@route("/p") @get op get(): Named;
TSP

refuse operation-named-api "which the client uses" <<'TSP'
@route("/p") @get op api(): void;
TSP

refuse unnamed-event "has no name" <<'TSP'
@events union E { string, int32 }
@route("/p") @get op get(): SSEStream<E>;
TSP

refuse header-not-text "is not text, a number, a boolean, an enum or a list of them, which is all a header can be read as" <<'TSP'
model Pair { a: string }
@route("/p") @get op get(): { @header("x-pair") pair: Pair; @body body: string };
TSP

refuse binary-response "unsupported response media type" <<'TSP'
@route("/p") @get op get(): { @header("content-type") ct: "application/octet-stream"; @body body: bytes };
TSP

refuse rust-options "leaves the Rust files out" "client=true" <<'TSP'
@route("/p") @get op get(): string;
TSP

refuse empty-dir "ts-output-dir is empty" "ts-output-dir=" <<'TSP'
@route("/p") @get op get(): string;
TSP

[ "$failed" = 0 ]
