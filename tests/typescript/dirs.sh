#!/usr/bin/env bash
# Where the files go: rust-output-dir for the Rust files and ts-output-dir for the TypeScript ones (each writes its language); with neither nothing is written, and emitter-output-dir is not used.
# `just typescript` runs it.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
work="$root/tests/typescript/generated/dirs"
cd "$root"
failed=0
mkdir -p "$work/contract"
cat >"$work/contract/main.tsp" <<'TSP'
import "@typespec/http";
using Http;
@service(#{ title: "Dirs" })
namespace Dirs;
model Pet { name: string }
@route("/pet") @get op getPet(): Pet;
TSP

# expect NAME "files that exist" "files that do not" OPTION...
expect() {
  local name=$1 present=$2 absent=$3; shift 3
  local out="$work/$name"
  local options=()
  for o in "$@"; do options+=(--option "@martynovs/typespec-rust-api.$o"); done
  # (Files of an earlier run are not the files of this one.)
  find "$out" -type f -delete 2>/dev/null || true
  if ! bun x tsp compile "$work/contract" --emit "$root" --output-dir "$out/emitter" "${options[@]}" >"$work/$name.log" 2>&1; then
    echo "FAIL $name: it did not compile"; tail -5 "$work/$name.log" | sed 's/^/    /'; failed=1; return
  fi
  for f in $present; do [ -f "$out/$f" ] || { echo "FAIL $name: $f is not written"; failed=1; return; }; done
  for f in $absent; do [ ! -e "$out/$f" ] || { echo "FAIL $name: $f is written"; failed=1; return; }; done
  echo "ok   $name"
}

# With neither, and only an emitter-output-dir: nothing to write, and it says so.
find "$work/neither" -type f -delete 2>/dev/null || true
if bun x tsp compile "$work/contract" --emit "$root" --output-dir "$work/neither" --option "@martynovs/typespec-rust-api.emitter-output-dir=$work/neither/emitter" >"$work/neither.log" 2>&1; then
  echo "FAIL neither: it compiled, expected a refusal"; failed=1
elif ! grep -qF "nothing is written" "$work/neither.log"; then
  echo "FAIL neither: expected a refusal holding \"nothing is written\""; tail -5 "$work/neither.log" | sed 's/^/    /'; failed=1
elif [ -n "$(find "$work/neither/emitter" -type f 2>/dev/null)" ]; then
  echo "FAIL neither: emitter-output-dir was written"; failed=1
else
  echo "ok   neither (refused)"
fi
expect ts-only "ts/schemas.ts ts/client.ts ts/utils.ts" "emitter rust" "ts-output-dir=$work/ts-only/ts"
expect both "rust/types.rs rust/axum.rs ts/schemas.ts ts/client.ts" "emitter" "rust-output-dir=$work/both/rust" "ts-output-dir=$work/both/ts"
expect rust-only "rust/types.rs" "ts" "rust-output-dir=$work/rust-only/rust"
expect from-the-output-dir "from-the-output-dir/rust/types.rs from-the-output-dir/ts/schemas.ts" "" "rust-output-dir={output-dir}/../from-the-output-dir/rust" "ts-output-dir={output-dir}/../from-the-output-dir/ts"

# An operation the TypeScript writers cannot carry fails the emit; with skip-unsupported-operations it is left out, with a warning, and the others are written.
mkdir -p "$work/mixed"
cat >"$work/mixed/main.tsp" <<'TSP'
import "@typespec/http";
using Http;
@service(#{ title: "Mixed" })
namespace Mixed;
model Pet { name: string }
model Odd { @encode("unixTimestamp", int32) at: utcDateTime }
@route("/pet") @get op getPet(): Pet;
@route("/odd") @get op getOdd(): Odd;
@route("/hook") @post op hook(): { @header("content-type") ct: "application/xml"; @body body: string };
TSP
find "$work/mixed/ts" -type f -delete 2>/dev/null || true
if bun x tsp compile "$work/mixed" --emit "$root" --output-dir "$work/mixed/out" --option "@martynovs/typespec-rust-api.ts-output-dir=$work/mixed/ts" >"$work/mixed.log" 2>&1; then
  echo "FAIL skip-off: it compiled, expected a refusal"; failed=1
else
  echo "ok   skip-off (refused)"
fi
if ! bun x tsp compile "$work/mixed" --emit "$root" --output-dir "$work/mixed/out" --option "@martynovs/typespec-rust-api.ts-output-dir=$work/mixed/ts" --option "@martynovs/typespec-rust-api.skip-unsupported-operations=true" >"$work/mixed-skip.log" 2>&1; then
  echo "FAIL skip-on: it did not compile"; tail -5 "$work/mixed-skip.log" | sed 's/^/    /'; failed=1
elif ! grep -q "GET /odd is left out" "$work/mixed-skip.log" || ! grep -q "POST /hook is left out" "$work/mixed-skip.log"; then
  echo "FAIL skip-on: the warnings do not name the two operations"; tail -8 "$work/mixed-skip.log" | sed 's/^/    /'; failed=1
elif ! grep -q "export async function getPet" "$work/mixed/ts/client.ts" || grep -qE '\b(getOdd|hook)\b' "$work/mixed/ts/client.ts"; then
  echo "FAIL skip-on: client.ts is not getPet alone"; failed=1
else
  echo "ok   skip-on (two operations left out, one written)"
fi

# Contracts in directories of their own share one utils.ts: it is written to ts-utils-dir only, and each client.ts imports it by a relative path.
for n in a b; do
  mkdir -p "$work/shared-$n"
  cat >"$work/shared-$n/main.tsp" <<TSP
import "@typespec/http";
using Http;
@service(#{ title: "Shared$n" })
namespace Shared$n;
model Pet { name: string }
@route("/pet") @get op getPet(): Pet;
TSP
done
find "$work/shared" -type f -delete 2>/dev/null || true
shared_ok=1
for n in a b; do
  if ! bun x tsp compile "$work/shared-$n" --emit "$root" --output-dir "$work/shared/out-$n" --option "@martynovs/typespec-rust-api.ts-output-dir=$work/shared/$n" --option "@martynovs/typespec-rust-api.ts-utils-dir=$work/shared/utils" >"$work/shared-$n.log" 2>&1; then
    echo "FAIL shared-utils: $n did not compile"; tail -5 "$work/shared-$n.log" | sed 's/^/    /'; shared_ok=0
  elif [ -e "$work/shared/$n/utils.ts" ]; then
    echo "FAIL shared-utils: $n has a utils.ts of its own"; shared_ok=0
  elif ! grep -q 'from "../utils/utils.js"' "$work/shared/$n/client.ts"; then
    echo "FAIL shared-utils: the client of $n does not import ../utils/utils.js"; shared_ok=0
  fi
done
if [ ! -f "$work/shared/utils/utils.ts" ]; then echo "FAIL shared-utils: the shared utils.ts is not written"; shared_ok=0; fi
if [ "$shared_ok" = 1 ]; then echo "ok   shared-utils (one utils.ts, imported by both)"; else failed=1; fi

[ "$failed" = 0 ]
