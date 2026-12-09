# Build the emitter, then regenerate and format the example's Rust and OpenAPI.
default:
    @just --list

install:
    bun install

build:
    bun run build

typecheck:
    bun run typecheck

# The example's generated files (committed, so a diff shows what a change to the emitter does to them).
generate: build generate-split
    bun x tsp compile examples/pets --config examples/pets/tspconfig.yaml
    bun x tsp compile examples/pets/ts
    rustfmt --edition 2024 examples/pets/generated/rust/types.rs examples/pets/generated/rust/axum.rs examples/pets/generated/rust/client.rs examples/pets/generated/rust/irpc.rs
    bun x tsp compile examples/forms
    bun x tsp compile examples/forms/ts
    rustfmt --edition 2024 examples/forms/generated/rust/types.rs examples/forms/generated/rust/axum.rs

# The split example: one project directory (a contract and its config) for each of its three outputs.
generate-split: build
    bun x tsp compile examples/split/common
    bun x tsp compile examples/split/web
    bun x tsp compile examples/split/rpc
    rustfmt --edition 2024 examples/split/generated/*/*.rs

# Format the example's own sources (the generated files are formatted by `generate`).
fmt:
    rustfmt --edition 2024 examples/forms/src/main.rs examples/forms/src/lib.rs examples/forms/src/handlers.rs examples/pets/src/main.rs examples/pets/src/store.rs examples/pets/tests/api.rs examples/pets/tests/client.rs examples/pets/tests/reqwest.rs examples/pets/tests/irpc.rs examples/split/tests/split.rs

# Compile and run the example's tests, which also check its document against @typespec/openapi3's.
test: generate
    cargo test --manifest-path examples/pets/Cargo.toml
    cargo test --manifest-path examples/split/Cargo.toml
    cargo test --manifest-path examples/forms/Cargo.toml

# The TypeScript client: written for the pet store and for a wide contract, type-checked under strict flags, run against stand-ins of the server, and refused what it cannot carry.
typescript: build
    bun x tsp compile examples/pets/ts
    bun x tsp compile examples/forms/ts
    bun x tsp compile tests/typescript/wide
    bun x tsp compile tests/typescript/lean
    bun x tsp compile tests/typescript/two
    bun x tsc -p examples/pets/ts
    bun x tsc -p examples/forms/ts
    bun x tsc -p tests/typescript
    bun test examples/pets/ts examples/forms/ts tests/typescript
    tests/typescript/refuse.sh
    tests/typescript/dirs.sh

# The TypeScript client against the real servers of the Rust examples: the pet store and the forms (needs cargo, and 127.0.0.1:3000 and :3001).
typescript-server: generate
    tests/typescript/server.sh pets 3000
    tests/typescript/server.sh forms 3001

# Compile the contracts of tests/probes: each is emitted and built, or refused with the diagnostic it names.
probes: build
    tests/probes.sh
    DOCUMENT=typespec tests/probes.sh
    DOCUMENT=none tests/probes.sh

# Serve the example on 127.0.0.1:3000.
serve: generate
    cargo run --manifest-path examples/pets/Cargo.toml

# Fail when the committed generated files are not what the emitter writes.
check: generate
    git diff --exit-code -- examples/pets/generated examples/split/generated examples/forms/generated

# The real WebAuthn types (webauthn-rs-proto) as the bodies and answers of a generated server, with a derived and a typespec document.
webauthn: build
    tests/webauthn/run.sh

# The C# output: written for the pilot contract, compared with the committed copy, built under warnings-as-errors against FastEndpoints, and refused what it cannot carry (needs dotnet).
csharp: build
    tests/csharp/run.sh
