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

[ "$failed" = 0 ]
