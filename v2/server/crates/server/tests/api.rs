//! HTTP tests against a real Postgres. `#[sqlx::test]` creates a fresh database per test from
//! `DATABASE_URL` (see v2/README.md for the local Docker setup).

mod common;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use race_server::auth::AuthUser;
use race_server::state::{AppState, Auth};
use race_server::{app, teams};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

fn router(db: PgPool) -> Router {
    app(
        AppState {
            db,
            auth: Auth::Keycloak(common::verifier()),
        },
        &[],
    )
}

async fn call(
    router: &Router,
    method: &str,
    uri: &str,
    email: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(email) = email {
        req = req.header(
            header::AUTHORIZATION,
            format!("Bearer {}", common::token_for(email)),
        );
    }
    let req = match body {
        Some(b) => req
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(b.to_string())),
        None => req.body(Body::empty()),
    }
    .unwrap();
    let res = router.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, json)
}

async fn team_id(db: &PgPool) -> Uuid {
    sqlx::query_scalar("SELECT id FROM teams")
        .fetch_one(db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn me_requires_token(db: PgPool) {
    let (status, _) = call(&router(db), "GET", "/v1/me", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn me_lists_teams(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "Boss@Team.com")
        .await
        .unwrap();
    let (status, body) = call(&router(db), "GET", "/v1/me", Some("boss@team.com"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["teams"][0]["name"], "Red Mist");
    assert_eq!(body["teams"][0]["role"], "admin");
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn bootstrap_runs_once(db: PgPool) {
    teams::bootstrap(&db, "First", "a@team.com").await.unwrap();
    teams::bootstrap(&db, "Second", "b@team.com").await.unwrap();
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM teams")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn non_member_cannot_see_cars(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "boss@team.com")
        .await
        .unwrap();
    let team = team_id(&db).await;
    let (status, _) = call(
        &router(db),
        "GET",
        &format!("/v1/teams/{team}/cars"),
        Some("stranger@x.com"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn member_creates_and_lists_cars(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "boss@team.com")
        .await
        .unwrap();
    let team = team_id(&db).await;
    let r = router(db);
    let uri = format!("/v1/teams/{team}/cars");

    let (status, car) = call(
        &r,
        "POST",
        &uri,
        Some("boss@team.com"),
        Some(json!({ "number": "42", "name": "Blue" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(car["number"], "42");

    let (status, _) = call(
        &r,
        "POST",
        &uri,
        Some("boss@team.com"),
        Some(json!({ "number": "42" })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    let (status, cars) = call(&r, "GET", &uri, Some("boss@team.com"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cars.as_array().unwrap().len(), 1);
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn member_creates_race(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "boss@team.com")
        .await
        .unwrap();
    let team = team_id(&db).await;
    let r = router(db);
    let uri = format!("/v1/teams/{team}/races");
    let body = json!({ "name": "Daytona 24", "startsAt": "2027-01-24T18:40:00Z", "durationMinutes": 1440 });
    let (status, race) = call(&r, "POST", &uri, Some("boss@team.com"), Some(body)).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(race["durationMinutes"], 1440);
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn member_cannot_reach_other_team(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "boss@team.com")
        .await
        .unwrap();
    let other = Uuid::now_v7();
    sqlx::query("INSERT INTO teams (id, name) VALUES ($1, 'Rivals')")
        .bind(other)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO team_members (team_id, email, role) VALUES ($1, 'rival@x.com', 'admin')",
    )
    .bind(other)
    .execute(&db)
    .await
    .unwrap();
    let r = router(db);
    let uri = format!("/v1/teams/{other}/cars");

    let (status, _) = call(&r, "GET", &uri, Some("boss@team.com"), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = call(
        &r,
        "POST",
        &uri,
        Some("boss@team.com"),
        Some(json!({ "number": "1" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn membership_binds_to_first_account(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "boss@team.com")
        .await
        .unwrap();
    let r = router(db);

    // First sign-in binds the invitation to this Keycloak account.
    let (_, body) = call(&r, "GET", "/v1/me", Some("boss@team.com"), None).await;
    assert_eq!(body["teams"].as_array().unwrap().len(), 1);

    // A different account presenting the same email gets nothing.
    let req = Request::builder()
        .uri("/v1/me")
        .header(
            header::AUTHORIZATION,
            format!(
                "Bearer {}",
                common::token_for_subject("boss@team.com", "someone-else")
            ),
        )
        .body(Body::empty())
        .unwrap();
    let res = r.clone().oneshot(req).await.unwrap();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["teams"].as_array().unwrap().len(), 0);
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn bad_input_returns_json_error(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "boss@team.com")
        .await
        .unwrap();
    let team = team_id(&db).await;
    let r = router(db);

    let (status, body) = call(
        &r,
        "GET",
        "/v1/teams/not-a-uuid/cars",
        Some("boss@team.com"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "bad_request");

    let (status, body) = call(
        &r,
        "POST",
        &format!("/v1/teams/{team}/cars"),
        Some("boss@team.com"),
        Some(json!({ "nope": 1 })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "bad_request");

    let long = "x".repeat(101);
    let (status, _) = call(
        &r,
        "POST",
        &format!("/v1/teams/{team}/cars"),
        Some("boss@team.com"),
        Some(json!({ "number": "7", "name": long })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn disabled_auth_acts_as_local_user(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "boss@team.com")
        .await
        .unwrap();
    let r = app(
        AppState {
            db,
            auth: Auth::Disabled(AuthUser::local("boss@team.com")),
        },
        &[],
    );
    // No Authorization header at all.
    let (status, body) = call(&r, "GET", "/v1/me", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["teams"][0]["name"], "Red Mist");
}

#[sqlx::test(migrator = "race_server::MIGRATOR")]
async fn switching_auth_modes_keeps_membership(db: PgPool) {
    teams::bootstrap(&db, "Red Mist", "boss@team.com")
        .await
        .unwrap();
    let local = app(
        AppState {
            db: db.clone(),
            auth: Auth::Disabled(AuthUser::local("boss@team.com")),
        },
        &[],
    );
    let keycloak = router(db.clone());

    // Local mode first: must not bind the invitation to the fake subject.
    let (_, body) = call(&local, "GET", "/v1/me", None, None).await;
    assert_eq!(body["teams"].as_array().unwrap().len(), 1);
    let bound: Option<String> = sqlx::query_scalar("SELECT subject FROM team_members")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(bound, None);

    // Then Keycloak: the real account claims it.
    let (_, body) = call(&keycloak, "GET", "/v1/me", Some("boss@team.com"), None).await;
    assert_eq!(body["teams"].as_array().unwrap().len(), 1);

    // And back to local mode after the row is bound: still visible by email.
    let (_, body) = call(&local, "GET", "/v1/me", None, None).await;
    assert_eq!(body["teams"].as_array().unwrap().len(), 1);
    let team = team_id(&db).await;
    let (status, _) = call(&local, "GET", &format!("/v1/teams/{team}/cars"), None, None).await;
    assert_eq!(status, StatusCode::OK);
}
