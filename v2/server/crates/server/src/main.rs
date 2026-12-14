use anyhow::Context;
use race_server::auth::{AuthUser, TokenVerifier};
use race_server::config::{AuthConfig, Config};
use race_server::state::{AppState, Auth};
use race_server::{MIGRATOR, app, teams};
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // A .env file is only read in debug builds, for local development.
    #[cfg(debug_assertions)]
    if let Err(err) = dotenvy::dotenv()
        && !err.not_found()
    {
        anyhow::bail!("could not read .env: {err}");
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info")),
        )
        .init();

    let config = Config::from_env()?;

    let db = PgPoolOptions::new()
        .max_connections(16)
        .connect(&config.database_url)
        .await
        .context("connecting to Postgres")?;
    MIGRATOR.run(&db).await.context("running migrations")?;

    if let Some(b) = &config.bootstrap {
        teams::bootstrap(&db, &b.team_name, &b.admin_email).await?;
    }

    let auth = match &config.auth {
        AuthConfig::Keycloak(keycloak) => {
            let verifier = TokenVerifier::for_keycloak(keycloak);
            // A failure here is not fatal: keys are fetched again on the first request.
            if let Err(err) = verifier.refresh().await {
                tracing::warn!(error = %err, "could not load Keycloak keys at startup");
            }
            Auth::Keycloak(verifier)
        }
        AuthConfig::Disabled { user_email } => {
            tracing::warn!(
                user_email,
                "AUTH_DISABLED=true: no sign-in, every request acts as this user"
            );
            Auth::Disabled(AuthUser::local(user_email))
        }
    };

    let router = app(AppState { db, auth }, &config.cors_origins);
    let listener = tokio::net::TcpListener::bind(config.bind_addr).await?;
    tracing::info!(addr = %config.bind_addr, "listening");
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("shutting down");
}
