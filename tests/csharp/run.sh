#!/usr/bin/env bash
# The C# output: the pilot contract is written and compared with the committed copy (tests/csharp/expected/pilot), the written files are built under
# warnings-as-errors against FastEndpoints, and the contracts the C# writers refuse are each compiled and must fail with the diagnostic named. `just csharp` runs it.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

# (What an earlier run wrote is not what this one does: a type that was renamed would stay, and be built, and be taken by --update.)
rm -rf tests/csharp/generated/pilot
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

work="$root/tests/csharp/generated/refuse"
failed=0
# refuse NAME EXPECTED < contract
refuse() {
  local name=$1 want=$2
  local dir="$work/$name"
  mkdir -p "$dir"
  { cat <<'HEAD'
import "@typespec/http";
using Http;
@service(#{ title: "Probe" })
namespace Probe;
HEAD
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

refuse union-of-models "not generated to C# yet" <<'TSP'
model A { a: string; }
model B { b: string; }
@route("/x") @get op x(): { @body body: { value: A | B } };
TSP
refuse visibility "@visibility is not generated to C#" <<'TSP'
model Account { @visibility(Lifecycle.Read) id: string; name: string; }
@route("/x") @get op x(): { @body body: Account };
TSP
refuse numeric-enum "only enums of text" <<'TSP'
enum Level { low: 1, high: 2 }
model Item { level: Level; }
@route("/x") @get op x(): { @body body: Item };
TSP
refuse refusal-header "the response headers of the status 429" <<'TSP'
model Problem { title: string; }
model Done { name: string; }
@route("/x") @get op x(): { @body body: Done } | { @statusCode _: 429; @header("retry-after") retryAfter: int32; @body body: Problem };
TSP
refuse namespace-keyword "which is a C# keyword" <<'TSP'
namespace lock { model Item { name: string; } }
@route("/x") @get op x(): { @body body: lock.Item };
TSP
refuse cookie "the cookie" <<'TSP'
@route("/x") @get op x(@cookie session: string): { @body body: string };
TSP
refuse form-body "request body is not generated to C#" <<'TSP'
@route("/x") @post op x(@header contentType: "multipart/form-data", @multipartBody body: { name: HttpPart<string> }): { @body body: string };
TSP
# Contracts compiled one at a time into one directory share the registry: it is the same file after each, and each type says itself what it needs of it.
alone="$root/tests/csharp/generated/alone"
rm -rf "$alone"
for n in A B; do
  mkdir -p "$alone/$n"
  cat >"$alone/$n/main.tsp" <<TSP
import "@typespec/http";
using Http;
@service(#{ title: "Alone$n" })
namespace Alone$n;
model Item$n { name: string; note?: string; }
@route("/$n") @get op get$n(): { @body body: Item$n };
TSP
done
registry=""
for n in A B; do
  bun x tsp compile "$alone/$n/main.tsp" --emit "$root" --option "@martynovs/typespec-rust-api.cs-output-dir=$alone/out" --option "@martynovs/typespec-rust-api.cs-namespace-prefix=Alone" >"$alone/$n/log" 2>&1 || { echo "FAIL separate-compiles: $n was not written" >&2; cat "$alone/$n/log" >&2; failed=1; continue; }
  if [ -n "$registry" ] && [ "$registry" != "$(cat "$alone/out/Alone/ContractsOpenApi.cs")" ]; then echo "FAIL separate-compiles: the registry differs after $n" >&2; failed=1; fi
  registry=$(cat "$alone/out/Alone/ContractsOpenApi.cs")
done
if [ -f "$alone/out/Alone.AloneA/ItemA.cs" ] && [ -f "$alone/out/Alone.AloneB/ItemB.cs" ] \
  && grep -q 'ContractsOpenApi.WithoutNull("note")' "$alone/out/Alone.AloneA/ItemA.cs" && grep -q 'ContractsOpenApi.WithoutNull("note")' "$alone/out/Alone.AloneB/ItemB.cs"; then
  echo "ok   separate-compiles (one registry, each type says what it needs of it)"
else
  echo "FAIL separate-compiles: a type is missing, or does not say what it needs of the registry" >&2; failed=1
fi
exit $failed
