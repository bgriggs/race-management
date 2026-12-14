use std::sync::Arc;

use sqlx::PgPool;

use crate::auth::TokenVerifier;

/// Shared state handed to every request handler.
#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub verifier: Arc<TokenVerifier>,
}
