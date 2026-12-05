//! A service of files and forms served from `main.tsp`: `generated/rust` is what `@martynovs/typespec-rust-api` wrote, `handlers` says what was read.
#[path = "../generated/rust/axum.rs"]
pub mod api;
pub mod handlers;
#[path = "../generated/rust/types.rs"]
pub mod types;
