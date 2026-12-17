#!/usr/bin/env bash
# The C# output: the pilot contract is written and compared with the committed copy (tests/csharp/expected/pilot), the written files are built under
# warnings-as-errors against FastEndpoints, and the contracts the C# writers refuse are each compiled and must fail with the diagnostic named. `just csharp` runs it.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

# (What an earlier run wrote is not what this one does: a type that was renamed would stay, and be built, and be taken by --update.)
rm -rf tests/csharp/generated
bun x tsp compile tests/csharp/pilot >/dev/null
if [ "${1:-}" = "--update" ]; then
  rm -rf tests/csharp/expected/pilot
  mkdir -p tests/csharp/expected
  rsync -a --exclude '@martynovs' tests/csharp/generated/pilot/ tests/csharp/expected/pilot/
fi

if ! diff -r tests/csharp/generated/pilot tests/csharp/expected/pilot -x '@martynovs' >/dev/null; then
  diff -r tests/csharp/generated/pilot tests/csharp/expected/pilot -x '@martynovs' | head -40
  echo "the C# written for tests/csharp/pilot differs from tests/csharp/expected/pilot: review it, then run tests/csharp/run.sh --update" >&2
  exit 1
fi

(cd tests/csharp/compile && dotnet build --configfile nuget.config -nologo -v q)
(cd tests/csharp/roundtrip && dotnet run --configfile nuget.config -nologo -v q)

rm -rf tests/csharp/generated/wire
bun x tsp compile tests/csharp/wire
if command -v rg >/dev/null; then
  if rg -n --quiet --fixed-strings --glob '*.cs' 'secret-default-fixture-' tests/csharp/generated/wire; then
    echo "a secret fixture default was written to generated C#" >&2
    exit 1
  fi
fi
(cd tests/csharp/wire && dotnet run --configfile ../roundtrip/nuget.config -nologo -v q)

work="$root/tests/csharp/generated/refuse"
failed=0
# refuse NAME EXPECTED [global] < contract
refuse() {
  local name=$1 want=$2
  local dir="$work/$name"
  mkdir -p "$dir"
  { cat <<'HEAD'
import "@typespec/http";
import "@typespec/openapi";
using Http;
HEAD
    if [ "${3:-}" != global ]; then
      printf '%s\n' '@service(#{ title: "Probe" })' 'namespace Probe;'
    fi
    cat
  } >"$dir/main.tsp"
  local log="$dir/log"
  if bun x tsp compile "$dir/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$dir/out" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Probe" >"$log" 2>&1; then
    echo "FAIL $name: the contract was written, it should be refused ($want)" >&2
    failed=1
  elif ! grep -q -- "$want" "$log"; then
    echo "FAIL $name: refused, but without \"$want\":" >&2
    cat "$log" >&2
    failed=1
  else
    echo "ok   $name"
  fi
}

refuse utils-namespace-collision 'Probe.Utils is reserved for generated C# utilities' global <<'TSP'
model Utils { name?: string | null; }
@service namespace Demo {
  @route("/x") @get op x(): Utils;
}
TSP
refuse catchall-model "types the keys it does not list" <<'TSP'
model Bag { name: string; ...Record<string>; }
@route("/x") @get op x(): { @body body: Bag };
TSP
refuse max-length-overflow "maxLength is outside the C# Int32 count range" <<'TSP'
@maxLength(3000000000) scalar LongText extends string;
model Payload { text?: LongText | null; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse min-length-overflow "minLength is outside the C# Int32 count range" <<'TSP'
@route("/x") @get op x(@query @minLength(2147483648) text?: string): NoContentResponse;
TSP
refuse min-items-overflow "minItems is outside the C# Int32 count range" <<'TSP'
model Payload { @minItems(3000000001) entries?: string[]; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse max-items-overflow "maxItems is outside the C# Int32 count range" <<'TSP'
@route("/x") @get op x(@query(#{ explode: true }) @maxItems(3000000001) entries?: string[]): NoContentResponse;
TSP
refuse below-clr-range "numeric bounds leave no values in the C# long range" <<'TSP'
@maxValue(-1e20) scalar TooLow extends integer;
model Payload { count?: TooLow | null; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse above-clr-range "numeric bounds leave no values in the C# long range" <<'TSP'
@minValue(1e20) scalar TooHigh extends integer;
@route("/x") @get op x(@query count?: TooHigh | null): NoContentResponse;
TSP
refuse below-unsigned-range "numeric bounds leave no values in the C# uint range" <<'TSP'
@maxValueExclusive(0) scalar TooLow extends uint32;
model Payload { count?: TooLow | null; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse above-unsigned-range "numeric bounds leave no values in the C# byte range" <<'TSP'
@minValueExclusive(255) scalar TooHigh extends uint8;
@route("/x") @get op x(@query count?: TooHigh | null): NoContentResponse;
TSP
refuse exact-above-clr-range "numeric bounds leave no values in the C# long range" <<'TSP'
@minValue(9223372036854775809) scalar Count extends integer;
@route("/x") @get op x(@query count?: Count): NoContentResponse;
TSP
refuse stricter-lower-range "numeric bounds leave no values in the C# long range" <<'TSP'
@minValue(-1e20) scalar Count extends integer;
model Payload { @minValueExclusive(1e20) count?: Count | null; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse stricter-upper-range "numeric bounds leave no values in the C# long range" <<'TSP'
@maxValue(1e20) scalar Count extends integer;
model Payload { @maxValueExclusive(-1e20) count?: Count | null; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse response-header-above-range "response header X-Count of the status 204: numeric bounds leave no values in the C# long range" <<'TSP'
@minValue(1e20) scalar Count extends integer;
@route("/x") @get op x(): { @statusCode _: 204; @header("X-Count") count: Count; };
TSP
refuse response-header-below-range "response header X-Count of the status 204: numeric bounds leave no values in the C# long range" <<'TSP'
@maxValue(-1e20) scalar Count extends integer;
@route("/x") @get op x(): { @statusCode _: 204; @header("X-Count") count: Count; };
TSP
refuse inline-range "numeric bounds leave no values in the C# long range" <<'TSP'
using OpenAPI;
@extension("allOf", #[#{ type: "object", properties: #{ count: #{ type: "integer", minimum: 0, exclusiveMinimum: 1e20 } } }])
scalar InlineBounds;
model Payload { inline: InlineBounds; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse numeric-enum "only enums of text" <<'TSP'
enum Level { low: 1, high: 2 }
model Item { level: Level; }
@route("/x") @get op x(): { @body body: Item };
TSP
refuse refusal-header "is a date, which a header holds as an HTTP date" <<'TSP'
model Problem { title: string; }
model Done { name: string; }
@route("/x") @get op x(): { @body body: Done } | { @statusCode _: 429; @header("retry-after") retryAfter: utcDateTime; @body body: Problem };
TSP
refuse namespace-keyword "which is a C# keyword" <<'TSP'
namespace lock { model Item { name: string; } }
@route("/x") @get op x(): { @body body: lock.Item };
TSP
refuse overlapping-numbers "take the same number values" <<'TSP'
model M { n: int32 | int64; }
@route("/x") @get op x(): { @body body: M };
TSP
refuse json-body-xml-type "the content type application/xml of a JSON request body" <<'TSP'
model Item { name: string; }
@route("/x") @post op x(@header contentType: "application/json" | "application/xml", @body body: Item): { @statusCode _: 204 };
TSP
refuse request-header-date "the header X-Dt is a date, which a header holds as an HTTP date" <<'TSP'
@route("/x") @get op x(@header("X-Dt") dt: utcDateTime): { @statusCode _: 204 };
TSP
refuse nested-list "holds lists" <<'TSP'
@route("/x") @get op x(@query(#{ explode: true }) nested?: string[][]): { @statusCode _: 204 };
TSP
refuse accept-enum "is an enum: declare it as a string" <<'TSP'
@route("/x") @get op x(@header accept?: "application/json" | "text/csv"): { @statusCode _: 204 };
TSP
refuse list-comma-separated "is not sent as repeated keys" <<'TSP'
@route("/x") @get op x(@query ids: string[]): { @statusCode _: 204 };
TSP
refuse cookie "the cookie" <<'TSP'
@route("/x") @get op x(@cookie session: string): { @body body: string };
TSP
refuse form-body "request body is not generated to C#" <<'TSP'
@route("/x") @post op x(@header contentType: "multipart/form-data", @multipartBody body: { name: HttpPart<string> }): { @body body: string };
TSP
refuse duplicate-untagged-lists "take the same values" <<'TSP'
@format("uuid") scalar Key extends string;
alias KeyList = Key[];
union Keys { first: KeyList, second: KeyList }
model Payload { keys?: Keys; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse duplicate-untagged-lists-of-text "take the same values" <<'TSP'
model Payload { keys?: string[] | string[]; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse duplicate-untagged-lists-of-different-formats "take the same values" <<'TSP'
@format("uuid") scalar Key extends string;
@format("uri") scalar Link extends string;
model Payload { keys?: Key[] | Link[]; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse duplicate-untagged-lists-of-text-or-null "take the same values" <<'TSP'
model Payload { keys?: string[] | (string | null)[]; }
@route("/x") @get op x(): { @body body: Payload };
TSP
refuse tagged-request-media 'a discriminated union is a JSON object; the declared media type text/plain is not JSON' <<'TSP'
@discriminated union Choice { label: string, count: int32 }
@route("/x") @post op x(@header contentType: "text/plain", @body body: Choice): OkResponse;
TSP
refuse tagged-response-media 'a discriminated union is a JSON object; the declared media type text/plain is not JSON' <<'TSP'
@discriminated union Choice { label: string, count: int32 }
@route("/x") @get op x(): { @header contentType: "text/plain"; @body body: Choice };
TSP
# Contracts compiled one at a time into one directory share the registry: it is the same file after each, and each type says itself what it needs of it.
alone="$root/tests/csharp/generated/alone"
rm -rf "$alone"
mkdir -p "$alone"
cat >"$alone/shared.tsp" <<'TSP'
namespace Shared;
model Box<T> { value: T; }
union SharedChoice { payload: { mode: "a" | "b|c" }, empty: {} }
TSP
for n in A B; do
  mkdir -p "$alone/$n"
  if [ "$n" = A ]; then
    local_case='model SharedChoicePayload { mode: "a|b" | "c"; }
@route("/sharedA") @post op getSharedA(@body body: SharedChoicePayload): { @body body: Shared.SharedChoice };'
  else
    local_case='@route("/sharedB") @get op getSharedB(): { @body body: Shared.SharedChoice };'
  fi
  cat >"$alone/$n/main.tsp" <<TSP
import "@typespec/http";
import "../shared.tsp";
using Http;
@service(#{ title: "Alone$n" })
namespace Alone$n;
model Item$n { name: string; note?: string; }
model Detail$n { code: int32; }
union Choice$n { item: Item$n, detail: Detail$n }
model CommonItem { field$n: string; }
@route("/$n") @get op get$n(): { @body body: Choice$n };
@route("/box$n") @get op getBox$n(): { @body body: Shared.Box<CommonItem> };
$local_case
TSP
done
registry=""
utils=""
for n in A B; do
  bun x tsp compile "$alone/$n/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$alone/out" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Alone" >"$alone/$n/log" 2>&1 || { echo "FAIL separate-compiles: $n was not written" >&2; cat "$alone/$n/log" >&2; failed=1; continue; }
  if [ -n "$registry" ] && [ "$registry" != "$(cat "$alone/out/Alone/ContractsOpenApi.cs")" ]; then echo "FAIL separate-compiles: the registry differs after $n" >&2; failed=1; fi
  registry=$(cat "$alone/out/Alone/ContractsOpenApi.cs")
  if [ -n "$utils" ] && [ "$utils" != "$(cat "$alone/out/Alone.Utils/Optional.g.cs")" ]; then echo "FAIL separate-compiles: the optional helper differs after $n" >&2; failed=1; fi
  utils=$(cat "$alone/out/Alone.Utils/Optional.g.cs")
  if [ "$n" = A ]; then cp -R "$alone/out/Shared" "$alone/first-shared"; fi
done
# The second service also emits on its own into a fresh output; old files cannot hide a missing case.
if bun x tsp compile "$alone/B/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$alone/second" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Alone" >"$alone/separate.log" 2>&1 \
  && cmp -s "$alone/first-shared/SharedChoice.cs" "$alone/second/Shared/SharedChoice.cs" \
  && cmp -s "$alone/first-shared/SharedChoicePayload.cs" "$alone/second/Shared/SharedChoicePayload.cs" \
  && cmp -s "$alone/first-shared/SharedChoicePayloadMode.cs" "$alone/second/Shared/SharedChoicePayloadMode.cs" \
  && grep -q 'global::Shared\.SharedChoicePayloadMode' "$alone/first-shared/SharedChoicePayload.cs" \
  && grep -Fq 'JsonStringEnumMemberName("b|c")' "$alone/first-shared/SharedChoicePayloadMode.cs" \
  && cmp -s "$alone/first-shared/SharedChoiceEmpty.cs" "$alone/second/Shared/SharedChoiceEmpty.cs"; then
  echo "ok   separate-union-cases (shared union and inline cases are byte-identical)"
else
  echo "FAIL separate-union-cases: shared union files changed between service compiles" >&2; cat "$alone/separate.log" >&2; failed=1
fi
if [ -f "$alone/out/Alone.AloneA/ItemA.cs" ] && [ -f "$alone/out/Alone.AloneB/ItemB.cs" ] \
  && grep -q 'ContractsOpenApi.UnionCase' "$alone/out/Alone.AloneA/ChoiceA.cs" && grep -q 'ContractsOpenApi.UnionCase' "$alone/out/Alone.AloneB/ChoiceB.cs" \
  && grep -q 'ContractsOpenApi.WithoutNull("note")' "$alone/out/Alone.AloneA/ItemA.cs" && grep -q 'ContractsOpenApi.WithoutNull("note")' "$alone/out/Alone.AloneB/ItemB.cs"; then
  echo "ok   separate-compiles (one registry, each type says what it needs of it)"
else
  echo "FAIL separate-compiles: a type is missing, or does not say what it needs of the registry" >&2; failed=1
fi
boxes=("$alone/out/Shared/"BoxOf*CommonItem.cs)
if [ "${#boxes[@]}" -eq 2 ] && [ -f "$alone/out/Shared/BoxOfAloneACommonItem.cs" ] && [ -f "$alone/out/Shared/BoxOfAloneBCommonItem.cs" ] \
  && grep -q 'global::Alone\.AloneA\.CommonItem' "${boxes[@]}" && grep -q 'global::Alone\.AloneB\.CommonItem' "${boxes[@]}"; then
  echo "ok   separate-template-instances (same argument name in different namespaces)"
else
  echo "FAIL separate-template-instances: shared template layouts collided" >&2; failed=1
fi

nodocs="$work/nodocs"
mkdir -p "$nodocs"
cat >"$nodocs/main.tsp" <<'TSP'
import "@typespec/http";
using Http;
@service namespace Probe;
@summary("summary-sentinel")
@route("/x") @get op x(@doc("parameter-sentinel") @query label?: string): OkResponse;
TSP
if bun x tsp compile "$nodocs/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$nodocs/out" --option "@martynovs/typespec-rust-api.cs-docs=false" >"$nodocs/log" 2>&1 \
  && [ -f "$nodocs/out/Probe/XEndpointBase.cs" ] && ! grep -rqE '///.*(summary-sentinel|parameter-sentinel)' "$nodocs/out"; then
  echo "ok   cs-docs-false (contract prose omitted from comments)"
else
  echo "FAIL cs-docs-false" >&2; cat "$nodocs/log" >&2; failed=1
fi

# Stage the new release in a fresh tree rather than trusting an incrementally updated output directory.
mkdir -p "$root/tmp"
skip_dir=$(mktemp -d "$root/tmp/csharp-skip.XXXXXX")
trap 'rm -rf "$skip_dir"' EXIT
cat >"$skip_dir/main.tsp" <<'TSP'
import "@typespec/http";
using Http;
@service namespace Probe;
@route("/bad") @get op bad(): OkResponse;
TSP
bun x tsp compile "$skip_dir/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$skip_dir/out" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Probe" >"$skip_dir/old.log" 2>&1 || { cat "$skip_dir/old.log" >&2; exit 1; }
[ -f "$skip_dir/out/Probe.Probe/BadEndpointBase.cs" ] || { echo "FAIL skip: the baseline compile wrote no BadEndpointBase.cs" >&2; exit 1; }
stage=$(mktemp -d "$skip_dir/stage.XXXXXX")
cat >"$skip_dir/main.tsp" <<'TSP'
import "@typespec/http";
using Http;
@service(#{ title: "Probe" })
namespace Probe;
model Item { name: string; }
@route("/good") @get op good(): { @body body: Item };
@route("/bad") @get op bad(@cookie session: string): { @body body: Item };
TSP
bun x tsp compile "$skip_dir/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$stage" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Probe" --option "@martynovs/typespec-rust-api.skip-unsupported-operations=true" >"$skip_dir/log" 2>&1 || { echo "FAIL skip: the contract was refused" >&2; cat "$skip_dir/log" >&2; failed=1; }
if [ -f "$stage/Probe.Probe/GoodEndpointBase.cs" ] && [ ! -e "$stage/Probe.Probe/BadEndpointBase.cs" ] && grep -q "GET /bad is left out of the C#" "$skip_dir/log"; then echo "ok   clean staging (skipped endpoint not carried forward)"; else echo "FAIL skip: expected GoodEndpointBase written, BadEndpointBase left out, and a warning" >&2; ls -R "$stage" >&2 2>/dev/null; failed=1; fi
# A plain string takes the literals beside it (`"a" | "b" | string` is a string): it is a string, with no sum type of its own, and every value of it can be read.
open="$root/tests/csharp/generated/open-string"
rm -rf "$open"
mkdir -p "$open"
cat >"$open/main.tsp" <<'TSP'
import "@typespec/http";
using Http;
@service(#{ title: "Open" })
namespace Open;
union Known { "a", "b" }
union Kind { Known, string }
model M { kind: "a" | "b" | string; flag: true | boolean; count: 1 | 2 | int32; at: string | utcDateTime; named: Kind; }
@route("/x") @get op x(): { @body body: M };
TSP
if bun x tsp compile "$open/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$open/out" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Open" >"$open/log" 2>&1 \
  && grep -q 'public required string Kind' "$open/out/Open.Open/M.cs" && grep -q 'public required bool Flag' "$open/out/Open.Open/M.cs" && grep -q 'public required int Count' "$open/out/Open.Open/M.cs" && grep -q 'public required string At' "$open/out/Open.Open/M.cs" && grep -q 'public required string Named' "$open/out/Open.Open/M.cs" && [ ! -e "$open/out/Open.Open/Kind.cs" ] \
  && [ ! -e "$open/out/Open.Open/MKind.cs" ] && [ ! -e "$open/out/Open.Open/MFlag.cs" ] && [ ! -e "$open/out/Open.Open/MCount.cs" ]; then
  echo "ok   open-literals (a plain scalar takes the literals beside it, no sum type)"
else
  echo "FAIL open-literals: the union of literals and their scalar is not that scalar" >&2; tail -5 "$open/log" >&2; failed=1
fi
# A template instance is named by what it is the instance of (`PageOfFoo`, `BoxOfFooOrNull`), a name with no hash, also when its argument has no name of its own.
tmpl="$root/tests/csharp/generated/template-names"
rm -rf "$tmpl"
mkdir -p "$tmpl"
cat >"$tmpl/main.tsp" <<'TSP'
import "@typespec/http";
using Http;
@service(#{ title: "Names" })
namespace Names;
model Foo { name: string }
model Box<T> { v: T }
model Page<T> { items: T[]; next?: string }
@route("/a") @get op a(): { @body body: Box<Foo> };
@route("/b") @get op b(): { @body body: Box<Foo | null> };
@route("/c") @get op c(): { @body body: Box<"x" | "y"> };
@route("/d") @get op d(): { @body body: Page<Foo> };
@route("/e") @get op e(): { @body body: Box<Record<Foo>> };
TSP
if bun x tsp compile "$tmpl/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$tmpl/out" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Names" >"$tmpl/log" 2>&1 \
  && [ -f "$tmpl/out/Names.Names/BoxOfFoo.cs" ] && [ -f "$tmpl/out/Names.Names/BoxOfFooOrNull.cs" ] && [ -f "$tmpl/out/Names.Names/BoxOfStrXOrStrY.cs" ] \
  && [ -f "$tmpl/out/Names.Names/PageOfFoo.cs" ] && [ -f "$tmpl/out/Names.Names/BoxOfRecordOfFoo.cs" ] && ! ls "$tmpl/out/Names.Names" | grep -Eq '_[0-9a-f]{8,}'; then
  echo "ok   template-names (readable, with no hash, the argument with no name too)"
else
  echo "FAIL template-names: an instance is not named by what it is the instance of" >&2; tail -5 "$tmpl/log" >&2; ls "$tmpl/out/Names.Names" >&2; failed=1
fi
# A nullable use of a named enum is that enum (not a copy of it under the name of the property), and a Content-Type fixed on a request with no body is not checked.
named="$root/tests/csharp/generated/named-enum"
rm -rf "$named"
mkdir -p "$named"
cat >"$named/main.tsp" <<'TSP'
import "@typespec/http";
using Http;
@service(#{ title: "Named" })
namespace Named;
enum Status { open, closed }
union Mode { "fast", "slow" }
model Box { first: Status | null; second?: Status; third: Mode | null; fourth?: Mode; }
@route("/x") @get op x(): { @body body: Box };
@route("/y") @delete op y(@header("Content-Type") ct: "application/json"): { @statusCode _: 204 };
TSP
if bun x tsp compile "$named/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$named/out" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Named" >"$named/log" 2>&1 \
  && grep -q 'public required global::Named.Named.Status? First' "$named/out/Named.Named/Box.cs" && [ ! -e "$named/out/Named.Named/BoxFirst.cs" ] \
  && grep -q 'public required global::Named.Named.Mode? Third' "$named/out/Named.Named/Box.cs" \
  && [ -f "$named/out/Named.Named/YEndpointBase.cs" ] && ! grep -q 'MatchesContentType' "$named/out/Named.Named/YEndpointBase.cs"; then
  echo "ok   named-enum (a nullable named enum is that enum; a fixed Content-Type with no body is not checked)"
else
  echo "FAIL named-enum: a nullable named enum is written again, or a bodyless request checks its Content-Type" >&2; tail -5 "$named/log" >&2; ls "$named/out/Named.Named" >&2; failed=1
fi
# The C# written has no primary constructor on a class or a struct (a project may forbid them): every file of every output above is scanned, a declaration across lines too.
# (ripgrep, or a grep that has -P: the BSD grep of macOS has not, and exits 2, which is a failure here and not "no match".)
primary=0
if command -v rg >/dev/null; then
  rg --files-with-matches --pcre2 --multiline --glob '*.cs' '(?<!record\s)\b(?:class|struct)\s+\w+(?:<[^>]*>)?\s*\(' tests/csharp/generated || primary=$?
else
  grep -rlPz --include='*.cs' '(?<!record\s)\b(?:class|struct)\s+\w+(?:<[^>]*>)?\s*\(' tests/csharp/generated || primary=$?
fi
if [ "$primary" -eq 0 ]; then
  echo "FAIL primary-constructor: a class or a struct written has one (the files above): write the constructor and the fields out" >&2
  failed=1
elif [ "$primary" -ne 1 ]; then
  echo "FAIL primary-constructor: grep -P failed (exit $primary): it cannot check the files" >&2
  failed=1
else
  echo "ok   no primary constructor in a class or a struct written"
fi
exit $failed
