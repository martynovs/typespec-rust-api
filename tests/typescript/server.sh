#!/usr/bin/env bash
# server.sh EXAMPLE PORT: starts the server of examples/EXAMPLE (the binary EXAMPLE-example, on 127.0.0.1:PORT), runs the TypeScript test of
# examples/EXAMPLE/ts against it (it reads the address from SERVER), and stops it. `just typescript-server` runs it for each example.
set -euo pipefail
example=$1
port=$2
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
listening() { (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; }
if listening; then echo "127.0.0.1:$port is taken: stop what serves it" >&2; exit 1; fi
cargo build --manifest-path "examples/$example/Cargo.toml"
# (Where cargo put it: `CARGO_TARGET_DIR` and `build.target-dir` move it.)
target=$(cargo metadata --no-deps --format-version 1 --manifest-path "examples/$example/Cargo.toml" | jq -r .target_directory)
PORT=$port "$target/debug/$example-example" >/dev/null &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for _ in $(seq 100); do
  if listening; then break; fi
  kill -0 "$server" 2>/dev/null || { echo "the server of $example stopped before it listened on 127.0.0.1:$port" >&2; exit 1; }
  sleep 0.1
done
listening || { echo "the server of $example did not listen on 127.0.0.1:$port in 10 s" >&2; exit 1; }
SERVER="http://127.0.0.1:$port" bun test "examples/$example/ts/server.test.ts"
