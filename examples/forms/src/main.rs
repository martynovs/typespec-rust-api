use axum::Router;
use forms_example::api::forms;
use forms_example::handlers::Forms;

#[tokio::main]
async fn main() {
    let app = forms::mount(Router::new(), &Forms);
    let address = format!(
        "127.0.0.1:{}",
        std::env::var("PORT").unwrap_or_else(|_| "3001".to_owned())
    );
    let listener = tokio::net::TcpListener::bind(&address)
        .await
        .unwrap_or_else(|error| panic!("bind {address}: {error}"));
    println!("http://{address}/form/{{id}}");
    axum::serve(listener, app).await.expect("serve");
}
