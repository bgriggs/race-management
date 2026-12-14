use std::net::SocketAddr;

use anyhow::{Context, Result, bail};

/// Runtime configuration, read from environment variables.
#[derive(Debug, Clone)]
pub struct Config {
    pub bind_addr: SocketAddr,
    pub database_url: String,
    pub auth: AuthConfig,
    /// Origins allowed to call the API from a browser. Empty means no CORS headers.
    pub cors_origins: Vec<String>,
    /// When set and no team exists yet, create this team on startup.
    pub bootstrap: Option<Bootstrap>,
}

#[derive(Debug, Clone)]
pub enum AuthConfig {
    Keycloak(KeycloakConfig),
    /// No sign-in. Every request acts as one fixed local user. Development only.
    Disabled {
        user_email: String,
    },
}

#[derive(Debug, Clone)]
pub struct KeycloakConfig {
    /// Base URL of the Keycloak server, for example `https://auth.redmist.racing`.
    pub url: String,
    pub realm: String,
    /// Expected `aud` claim. When unset the audience is not checked.
    pub audience: Option<String>,
    /// Clients (`azp`) whose access tokens the API accepts.
    pub allowed_clients: Vec<String>,
}

impl KeycloakConfig {
    pub fn issuer(&self) -> String {
        format!("{}/realms/{}", self.url.trim_end_matches('/'), self.realm)
    }

    pub fn jwks_url(&self) -> String {
        format!("{}/protocol/openid-connect/certs", self.issuer())
    }
}

#[derive(Debug, Clone)]
pub struct Bootstrap {
    pub team_name: String,
    pub admin_email: String,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let bind_addr: SocketAddr = optional("BIND_ADDR")
            .unwrap_or_else(|| "0.0.0.0:8090".to_owned())
            .parse()
            .context("BIND_ADDR is not a valid socket address")?;

        let cors_origins = list("CORS_ORIGINS");
        for origin in &cors_origins {
            validate_origin(origin)?;
        }

        let bootstrap = match (
            optional("BOOTSTRAP_TEAM_NAME"),
            optional("BOOTSTRAP_ADMIN_EMAIL"),
        ) {
            (Some(team_name), Some(admin_email)) => {
                let admin_email = admin_email.trim().to_lowercase();
                if !admin_email.contains('@') {
                    bail!("BOOTSTRAP_ADMIN_EMAIL is not an email address");
                }
                Some(Bootstrap {
                    team_name: team_name.trim().to_owned(),
                    admin_email,
                })
            }
            _ => None,
        };

        let auth_disabled = match optional("AUTH_DISABLED").as_deref() {
            None | Some("false") => false,
            Some("true") => true,
            Some(other) => bail!("AUTH_DISABLED must be true or false, got {other:?}"),
        };

        let auth = if auth_disabled {
            // With no sign-in, anyone who can reach the port is the admin. Only allow it on a
            // loopback address.
            if !bind_addr.ip().is_loopback() {
                bail!(
                    "AUTH_DISABLED=true requires BIND_ADDR on a loopback address such as 127.0.0.1:8090"
                );
            }
            // The local user is the bootstrap admin, so it can see the bootstrap team.
            let user_email = bootstrap
                .as_ref()
                .map(|b| b.admin_email.clone())
                .context("AUTH_DISABLED=true needs BOOTSTRAP_TEAM_NAME and BOOTSTRAP_ADMIN_EMAIL; the local user acts as that admin")?;
            AuthConfig::Disabled { user_email }
        } else {
            let keycloak = KeycloakConfig {
                url: required("KEYCLOAK_URL")?,
                realm: required("KEYCLOAK_REALM")?,
                audience: optional("KEYCLOAK_AUDIENCE"),
                allowed_clients: list("KEYCLOAK_ALLOWED_CLIENTS"),
            };
            // Without either check, an access token issued to any client in the realm would
            // be accepted by this API.
            if keycloak.audience.is_none() && keycloak.allowed_clients.is_empty() {
                bail!(
                    "set KEYCLOAK_AUDIENCE or KEYCLOAK_ALLOWED_CLIENTS so tokens from other clients are rejected"
                );
            }
            AuthConfig::Keycloak(keycloak)
        };

        Ok(Self {
            bind_addr,
            database_url: required("DATABASE_URL")?,
            auth,
            cors_origins,
            bootstrap,
        })
    }
}

/// A browser `Origin` is scheme, host and optional port, with no path or trailing slash.
fn validate_origin(origin: &str) -> Result<()> {
    let rest = origin
        .strip_prefix("https://")
        .or_else(|| origin.strip_prefix("http://"))
        .with_context(|| format!("CORS origin {origin:?} must start with http:// or https://"))?;
    if rest.is_empty() || rest.contains('/') {
        bail!("CORS origin {origin:?} must not have a path or trailing slash");
    }
    Ok(())
}

fn list(name: &str) -> Vec<String> {
    optional(name)
        .map(|v| {
            v.split(',')
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn required(name: &str) -> Result<String> {
    optional(name).with_context(|| format!("environment variable {name} is required"))
}

fn optional(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}
