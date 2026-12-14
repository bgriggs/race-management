//! Keycloak bearer-token validation.
//!
//! Browser users sign in through Keycloak (authorization code + PKCE in the Angular app) and
//! send the access token as `Authorization: Bearer ...`. Tokens are verified locally against
//! the realm's JWKS, which is cached and refreshed when a token names an unknown key id.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, anyhow};
use axum::extract::FromRequestParts;
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use jsonwebtoken::jwk::{Jwk, JwkSet, KeyAlgorithm, PublicKeyUse};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use serde::Deserialize;
use tokio::sync::{Mutex, RwLock};

use crate::config::KeycloakConfig;
use crate::error::ApiError;
use crate::state::{AppState, Auth};

/// Minimum time between JWKS fetches triggered by unknown key ids, so a flood of bad tokens
/// cannot turn into a flood of requests to Keycloak.
const JWKS_REFRESH_COOLDOWN: Duration = Duration::from_secs(30);

/// Claims read from a Keycloak access token.
#[derive(Debug, Clone, Deserialize)]
pub struct Claims {
    pub sub: String,
    /// Keycloak token type. Access tokens are `Bearer`; ID tokens are `ID`.
    #[serde(default)]
    pub typ: Option<String>,
    /// Client the token was issued to.
    #[serde(default)]
    pub azp: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub email_verified: Option<bool>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub preferred_username: Option<String>,
}

/// An authenticated caller. Use as a handler argument to require a valid token.
#[derive(Debug, Clone)]
pub struct AuthUser {
    /// Keycloak user id (`sub`).
    pub subject: String,
    /// Lower-cased email, present only when Keycloak marks it verified.
    pub email: Option<String>,
    pub display_name: String,
    /// True for the fixed user of `AUTH_DISABLED` mode. Membership is then matched by email
    /// and never bound to a subject, so switching modes on the same database is harmless.
    pub local: bool,
}

impl AuthUser {
    /// The fixed user every request acts as when sign-in is disabled.
    pub fn local(email: &str) -> Self {
        Self {
            subject: "local-dev-user".to_owned(),
            email: Some(email.trim().to_lowercase()),
            display_name: "Local user".to_owned(),
            local: true,
        }
    }
}

impl From<Claims> for AuthUser {
    fn from(c: Claims) -> Self {
        let display_name = c
            .name
            .clone()
            .or_else(|| c.preferred_username.clone())
            .or_else(|| c.email.clone())
            .unwrap_or_else(|| c.sub.clone());
        // Membership invitations match on email, so only trust an email Keycloak has verified.
        let email = match c.email_verified {
            Some(true) => c
                .email
                .map(|e| e.trim().to_lowercase())
                .filter(|e| !e.is_empty()),
            _ => None,
        };
        Self {
            subject: c.sub,
            email,
            display_name,
            local: false,
        }
    }
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let verifier = match &state.auth {
            Auth::Keycloak(verifier) => verifier,
            Auth::Disabled(user) => return Ok(user.clone()),
        };
        let header = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .ok_or(ApiError::Unauthorized)?;
        let token = header
            .strip_prefix("Bearer ")
            .or_else(|| header.strip_prefix("bearer "))
            .ok_or(ApiError::Unauthorized)?;

        match verifier.verify(token).await {
            Ok(claims) => Ok(claims.into()),
            Err(err) => {
                tracing::debug!(error = %err, "rejected bearer token");
                Err(ApiError::Unauthorized)
            }
        }
    }
}

/// What a token must satisfy beyond a valid signature.
#[derive(Debug, Clone)]
pub struct TokenPolicy {
    pub issuer: String,
    /// Required `aud`, when set.
    pub audience: Option<String>,
    /// Allowed `azp` values. Empty means any client.
    pub allowed_clients: Vec<String>,
}

/// Verifies access tokens against a cached set of RSA keys.
pub struct TokenVerifier {
    validation: Validation,
    allowed_clients: Vec<String>,
    keys: RwLock<HashMap<String, DecodingKey>>,
    source: KeySource,
}

enum KeySource {
    Jwks {
        url: String,
        http: reqwest::Client,
        cooldown: Duration,
        last_fetch: Mutex<Option<Instant>>,
    },
    /// Fixed keys, used in tests.
    Static,
}

impl TokenVerifier {
    pub fn for_keycloak(cfg: &KeycloakConfig) -> Arc<Self> {
        let policy = TokenPolicy {
            issuer: cfg.issuer(),
            audience: cfg.audience.clone(),
            allowed_clients: cfg.allowed_clients.clone(),
        };
        Self::with_jwks(policy, cfg.jwks_url(), JWKS_REFRESH_COOLDOWN)
    }

    pub fn with_jwks(policy: TokenPolicy, url: String, cooldown: Duration) -> Arc<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("reqwest client builds with default settings");
        Arc::new(Self {
            validation: validation(&policy),
            allowed_clients: policy.allowed_clients,
            keys: RwLock::new(HashMap::new()),
            source: KeySource::Jwks {
                url,
                http,
                cooldown,
                last_fetch: Mutex::new(None),
            },
        })
    }

    pub fn with_static_keys(policy: TokenPolicy, keys: HashMap<String, DecodingKey>) -> Arc<Self> {
        Arc::new(Self {
            validation: validation(&policy),
            allowed_clients: policy.allowed_clients,
            keys: RwLock::new(keys),
            source: KeySource::Static,
        })
    }

    pub async fn verify(&self, token: &str) -> anyhow::Result<Claims> {
        let header = decode_header(token).context("malformed token header")?;
        if header.alg != Algorithm::RS256 {
            return Err(anyhow!("unsupported algorithm {:?}", header.alg));
        }
        let kid = header.kid.context("token has no kid")?;

        // Bind the lookup to a local so the read guard is released before a refresh takes
        // the write lock. Holding it across `refresh()` deadlocks the verifier.
        let cached = self.keys.read().await.get(&kid).cloned();
        let key = match cached {
            Some(key) => key,
            None => {
                self.refresh().await?;
                let fresh = self.keys.read().await.get(&kid).cloned();
                fresh.with_context(|| format!("unknown signing key {kid}"))?
            }
        };

        let claims = decode::<Claims>(token, &key, &self.validation)
            .context("token failed validation")?
            .claims;

        if claims.typ.as_deref() != Some("Bearer") {
            return Err(anyhow!("not an access token (typ {:?})", claims.typ));
        }
        if !self.allowed_clients.is_empty() {
            let azp = claims.azp.as_deref().unwrap_or_default();
            if !self.allowed_clients.iter().any(|c| c == azp) {
                return Err(anyhow!(
                    "token issued to client {azp:?}, which is not allowed"
                ));
            }
        }
        Ok(claims)
    }

    /// Loads the realm's signing keys. Safe to call at startup; later calls are rate limited.
    pub async fn refresh(&self) -> anyhow::Result<()> {
        let KeySource::Jwks {
            url,
            http,
            cooldown,
            last_fetch,
        } = &self.source
        else {
            return Ok(());
        };

        let mut last = last_fetch.lock().await;
        if let Some(at) = *last
            && at.elapsed() < *cooldown
        {
            return Ok(());
        }
        *last = Some(Instant::now());

        let set: JwkSet = http
            .get(url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .with_context(|| format!("fetching JWKS from {url}"))?
            .json()
            .await
            .context("parsing JWKS")?;

        let fresh: HashMap<String, DecodingKey> = set
            .keys
            .iter()
            .filter(|jwk| is_rs256_signing_key(jwk))
            .filter_map(|jwk| {
                let kid = jwk.common.key_id.clone()?;
                DecodingKey::from_jwk(jwk).ok().map(|key| (kid, key))
            })
            .collect();
        tracing::info!(count = fresh.len(), "loaded Keycloak signing keys");
        *self.keys.write().await = fresh;
        Ok(())
    }
}

/// Keycloak publishes encryption keys in the same set. Keep only keys usable for RS256
/// signatures.
fn is_rs256_signing_key(jwk: &Jwk) -> bool {
    let use_ok = matches!(
        jwk.common.public_key_use,
        None | Some(PublicKeyUse::Signature)
    );
    let alg_ok = matches!(jwk.common.key_algorithm, None | Some(KeyAlgorithm::RS256));
    use_ok && alg_ok
}

fn validation(policy: &TokenPolicy) -> Validation {
    let mut v = Validation::new(Algorithm::RS256);
    v.set_issuer(&[&policy.issuer]);
    match &policy.audience {
        Some(aud) => v.set_audience(&[aud]),
        None => v.validate_aud = false,
    }
    v.leeway = 30;
    v
}
