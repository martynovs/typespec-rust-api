use axum::routing::get;
use axum::{Json, Router};
use pets_example::api::petstore;
use pets_example::store::Shop;

#[tokio::main]
async fn main() {
    let app = petstore::mount(Router::new(), &Shop::default()).route(
        "/openapi.json",
        get(|| async { Json(petstore::document()) }),
    );
    let address = format!(
        "127.0.0.1:{}",
        std::env::var("PORT").unwrap_or_else(|_| "3000".to_owned())
    );
    let listener = tokio::net::TcpListener::bind(&address)
        .await
        .unwrap_or_else(|error| panic!("bind {address}: {error}"));
    println!("http://{address}/pets  (document: /openapi.json)");
    axum::serve(listener, app).await.expect("serve");
}
