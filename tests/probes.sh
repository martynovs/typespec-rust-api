#!/usr/bin/env bash
# Compile every contract of tests/probes with the emitter. One with a refuse.txt must be refused with a diagnostic holding that text;
# the others are emitted, compiled together as modules of one crate, and each service's document() is built. `just probes` runs it;
# DOCUMENT=typespec runs it with the emitter's `document` option set to that (default `derived`).
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work="$root/.probes${DOCUMENT:+-$DOCUMENT}"
cd "$root"
mkdir -p "$work/crate/src"
failed=0
modules=()
indent() { tail -8 "$1" | while IFS= read -r line; do echo "    $line"; done; }
mode=${DOCUMENT:-derived}
# One probe is emitted into $work/NAME (its log is $work/NAME.log, and $work/NAME.compiled holds 1 if it was emitted, else 0). The emits do not depend on each other and `tsp compile`
# is most of the time of this script, so they run in parallel (PROBE_JOBS, default the number of cores); what each one says is read afterwards, in order.
emit_one() {
  local name=$1 compiled
  local dir="tests/probes/$name/" id=${1//-/_}
  local out="$work/$name" log="$work/$name.log"
  # `options.txt` holds more emitter options, one `name=value` per line.
  local extra=() irpc=() line
  # `no-irpc.txt` leaves the irpc protocol out of a probe (the contract has what a protocol cannot carry).
  [ -f "$dir/no-irpc.txt" ] || irpc=(--option "@martynovs/typespec-rust-api.irpc=true")
  if [ -f "$dir/options.txt" ]; then
    while IFS= read -r line; do [ -n "$line" ] && extra+=(--option "@martynovs/typespec-rust-api.$line"); done <"$dir/options.txt"
  fi
  rm -rf "$out"
  if bun x tsp compile "$dir" --emit "$root" --output-dir "$out" --option "@martynovs/typespec-rust-api.rust-output-dir=$out/rust" \
    --option "@martynovs/typespec-rust-api.types-path=crate::$id::types" \
    --option "@martynovs/typespec-rust-api.document=$mode" --option "@martynovs/typespec-rust-api.client=true" --option "@martynovs/typespec-rust-api.client-path=crate::$id::client" ${irpc[@]+"${irpc[@]}"} ${extra[@]+"${extra[@]}"} >"$log" 2>&1; then compiled=1; else compiled=0; fi
  echo "$compiled" >"$work/$name.compiled"
}
export -f emit_one
export root work mode
names=()
for dir in tests/probes/*/; do
  name=$(basename "$dir")
  # `only.txt` names the document modes a probe is for (a probe whose refusal is about a document is for `derived` and `typespec`).
  if [ -f "$dir/only.txt" ] && ! grep -qw -- "$mode" "$dir/only.txt"; then continue; fi
  names+=("$name")
done
printf '%s\n' "${names[@]}" | xargs -P "${PROBE_JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}" -I{} bash -c 'emit_one "$1"' _ {}
for name in "${names[@]}"; do
  dir="tests/probes/$name/"
  id=${name//-/_}
  out="$work/$name"
  log="$work/$name.log"
  compiled=$(cat "$work/$name.compiled")
  if [ -f "$dir/refuse.txt" ]; then
    want=$(cat "$dir/refuse.txt")
    if [ "$compiled" = 1 ] || ! grep -qF -- "$want" "$log"; then
      echo "FAIL $name: expected a refusal holding \"$want\""; indent "$log"; failed=1
    else echo "ok   $name (refused)"; fi
  elif [ "$compiled" = 0 ]; then
    echo "FAIL $name: the emit failed"; indent "$log"; failed=1
  else
    module=probe; [ -f "$dir/module.txt" ] && module=$(cat "$dir/module.txt")
    rust=$(dirname "$(find "$out" -name types.rs | head -1)")
    modules+=("$id|$module|$rust")
    echo "ok   $name"
  fi
done
[ "$failed" = 0 ] || exit 1

cp tests/probes-hand.rs "$work/crate/src/hand.rs"
{
  echo "pub mod hand;"
  for m in "${modules[@]}"; do
    IFS='|' read -r id module rust <<<"$m"
    api=""; [ -f "$rust/axum.rs" ] && api="#[path = \"$rust/axum.rs\"] pub mod api;"
    irpc_mod=""; [ -f "$rust/irpc.rs" ] && irpc_mod="#[path = \"$rust/irpc.rs\"] pub mod irpc_api;"
    echo "pub mod $id { #[path = \"$rust/types.rs\"] pub mod types; $api #[path = \"$rust/client.rs\"] pub mod client; $irpc_mod }"
  done
  if [ "${DOCUMENT:-derived}" != none ]; then
    echo "pub fn documents() -> Vec<(&'static str, serde_json::Value)> { vec!["
    for m in "${modules[@]}"; do
      IFS='|' read -r id module rust <<<"$m"
      [ -f "$rust/axum.rs" ] || continue
      echo "  (\"$id\", $id::api::$module::document()),"
    done
    echo "] }"
  fi
} >"$work/crate/src/lib.rs"
mkdir -p "$work/crate/tests"
cp tests/probes-behaviour.rs "$work/crate/tests/behaviour.rs"
documented=(); for m in "${modules[@]}"; do IFS='|' read -r id module rust <<<"$m"; [ -f "$rust/axum.rs" ] && documented+=("$id"); done
[ "${DOCUMENT:-derived}" = none ] || cat >"$work/crate/tests/documents.rs" <<RS
#[test]
fn every_probe_builds_its_document() {
    let documents = probes::documents();
    assert_eq!(documents.len(), ${#documented[@]});
    for (name, document) in documents {
        assert!(document["paths"].as_object().is_some_and(|paths| !paths.is_empty()), "{name} has no paths");
    }
}
RS
cat >"$work/crate/Cargo.toml" <<'TOML'
[package]
name = "probes"
version = "0.0.0"
edition = "2024"
publish = false

[workspace]

[dependencies]
axum = { version = "0.8", default-features = false, features = ["http1", "json", "tokio", "query", "matched-path", "multipart"] }
form_urlencoded = "1"
percent-encoding = "2"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
tokio = { version = "1", features = ["macros", "net", "rt-multi-thread"] }
tokio-stream = { version = "0.1", default-features = false }
tower = { version = "0.5", features = ["util"] }
http = "1"
irpc = { version = "1", default-features = false, features = ["derive", "rpc"] }
bytes = "1"
reqwest = { version = "0.12", default-features = false, features = ["stream"] }
utoipa = "6"

[lints.rust]
warnings = "deny"
unexpected_cfgs = { level = "warn", check-cfg = ['cfg(no_document)', 'cfg(document_typespec)'] }
TOML
# The mode is a cfg of this crate and of nothing else: RUSTFLAGS would make every dependency a different build in each mode, which a target directory
# the three modes share could not reuse (and `warnings = "deny"` above is what `-D warnings` was, for this crate only).
case "${DOCUMENT:-derived}" in
  none) cfg=no_document ;;
  typespec) cfg=document_typespec ;;
  *) cfg= ;;
esac
if [ -n "$cfg" ]; then
  printf 'fn main() {\n    println!("cargo:rustc-cfg=%s");\n}\n' "$cfg" >"$work/crate/build.rs"
else
  printf 'fn main() {}\n' >"$work/crate/build.rs"
fi
if [ "${DOCUMENT:-derived}" = none ]; then
  # No document means no utoipa: the crate must build without it.
  grep -v '^utoipa' "$work/crate/Cargo.toml" >"$work/crate/Cargo.toml.new" && mv "$work/crate/Cargo.toml.new" "$work/crate/Cargo.toml"
fi
# One target directory for the three modes: what they have in common (the dependencies) is built once.
export CARGO_TARGET_DIR="$root/.probes-target"
unset RUSTFLAGS RUSTDOCFLAGS
[ -f "$work/crate/Cargo.lock" ] || cp examples/pets/Cargo.lock "$work/crate/Cargo.lock"
cargo test --manifest-path "$work/crate/Cargo.toml" 2>&1 | tail -25
