use anyhow::Context;
use race_server::auth::TokenVerifier;
use race_server::config::Config;
use race_server::state::AppState;
use race_server::{MIGRATOR, app, teams};
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // A .env file is only read in debug builds, for local development.
    #[cfg(debug_assertions)]
    let _ = dotenvy::dotenv();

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

    let verifier = TokenVerifier::for_keycloak(&config.keycloak);
    // A failure here is not fatal: keys are fetched again on the first request.
    if let Err(err) = verifier.refresh().await {
        tracing::warn!(error = %err, "could not load Keycloak keys at startup");
    }

    let router = app(AppState { db, verifier }, &config.cors_origins);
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
