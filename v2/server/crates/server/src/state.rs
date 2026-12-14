use std::sync::Arc;

use sqlx::PgPool;

use crate::auth::{AuthUser, TokenVerifier};

/// Shared state handed to every request handler.
#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub auth: Auth,
}

/// How requests are authenticated.
#[derive(Clone)]
pub enum Auth {
    Keycloak(Arc<TokenVerifier>),
    /// Sign-in is off and every request acts as this user.
    Disabled(AuthUser),
}
