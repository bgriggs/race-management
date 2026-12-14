pub mod api;
pub mod auth;
pub mod config;
pub mod error;
pub mod state;
pub mod teams;

use axum::Router;
use axum::http::{HeaderValue, Method, header};
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::state::AppState;

/// Migrations embedded at compile time from `v2/server/migrations`.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("../../migrations");

/// Builds the HTTP application. `cors_origins` empty means no CORS layer.
pub fn app(state: AppState, cors_origins: &[String]) -> Router {
    let mut router = api::router()
        .with_state(state)
        .layer(TraceLayer::new_for_http());

    if !cors_origins.is_empty() {
        // Origins are validated in `Config::from_env`.
        let origins: Vec<HeaderValue> = cors_origins
            .iter()
            .map(|o| o.parse().expect("CORS origin is a valid header value"))
            .collect();
        router = router.layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::list(origins))
                .allow_methods([
                    Method::GET,
                    Method::POST,
                    Method::PUT,
                    Method::PATCH,
                    Method::DELETE,
                ])
                .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]),
        );
    }
    router
}
