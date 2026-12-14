use axum::extract::{FromRequest, FromRequestParts, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use crate::teams::{self, TeamMembership};

/// `axum::Json` with errors rendered as [`ApiError`].
#[derive(FromRequest)]
#[from_request(via(axum::Json), rejection(ApiError))]
struct AppJson<T>(T);

/// `axum::extract::Path` with errors rendered as [`ApiError`].
#[derive(FromRequestParts)]
#[from_request(via(axum::extract::Path), rejection(ApiError))]
struct Path<T>(T);

const MAX_CAR_NAME: usize = 100;
const MAX_RACE_NAME: usize = 200;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .route("/v1/me", get(me))
        .route("/v1/teams/{team_id}/cars", get(list_cars).post(create_car))
        .route(
            "/v1/teams/{team_id}/races",
            get(list_races).post(create_race),
        )
}

async fn health() -> &'static str {
    "ok"
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Me {
    subject: String,
    email: Option<String>,
    display_name: String,
    teams: Vec<TeamMembership>,
}

async fn me(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<Me>> {
    let teams = teams::teams_for(&state.db, &user).await?;
    Ok(Json(Me {
        subject: user.subject,
        email: user.email,
        display_name: user.display_name,
        teams,
    }))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Car {
    id: Uuid,
    number: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewCar {
    number: String,
    #[serde(default)]
    name: String,
}

async fn list_cars(
    State(state): State<AppState>,
    user: AuthUser,
    Path(team_id): Path<Uuid>,
) -> ApiResult<Json<Vec<Car>>> {
    teams::require_member(&state.db, &user, team_id).await?;
    let cars = sqlx::query_as::<_, Car>(
        "SELECT id, number, name FROM cars WHERE team_id = $1 ORDER BY number",
    )
    .bind(team_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(cars))
}

async fn create_car(
    State(state): State<AppState>,
    user: AuthUser,
    Path(team_id): Path<Uuid>,
    AppJson(body): AppJson<NewCar>,
) -> ApiResult<(StatusCode, Json<Car>)> {
    teams::require_member(&state.db, &user, team_id).await?;
    let number = body.number.trim();
    if number.is_empty() || number.chars().count() > 6 {
        return Err(ApiError::BadRequest(
            "car number must be 1 to 6 characters".to_owned(),
        ));
    }
    let name = body.name.trim();
    if name.chars().count() > MAX_CAR_NAME {
        return Err(ApiError::BadRequest(format!(
            "car name must be at most {MAX_CAR_NAME} characters"
        )));
    }
    let car = sqlx::query_as::<_, Car>(
        "INSERT INTO cars (id, team_id, number, name) VALUES ($1, $2, $3, $4) RETURNING id, number, name",
    )
    .bind(Uuid::now_v7())
    .bind(team_id)
    .bind(number)
    .bind(name)
    .fetch_one(&state.db)
    .await?;
    Ok((StatusCode::CREATED, Json(car)))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Race {
    id: Uuid,
    name: String,
    starts_at: DateTime<Utc>,
    duration_minutes: i32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewRace {
    name: String,
    starts_at: DateTime<Utc>,
    duration_minutes: i32,
}

async fn list_races(
    State(state): State<AppState>,
    user: AuthUser,
    Path(team_id): Path<Uuid>,
) -> ApiResult<Json<Vec<Race>>> {
    teams::require_member(&state.db, &user, team_id).await?;
    let races = sqlx::query_as::<_, Race>(
        "SELECT id, name, starts_at, duration_minutes FROM races WHERE team_id = $1 ORDER BY starts_at DESC",
    )
    .bind(team_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(races))
}

async fn create_race(
    State(state): State<AppState>,
    user: AuthUser,
    Path(team_id): Path<Uuid>,
    AppJson(body): AppJson<NewRace>,
) -> ApiResult<(StatusCode, Json<Race>)> {
    teams::require_member(&state.db, &user, team_id).await?;
    let name = body.name.trim();
    if name.is_empty() || name.chars().count() > MAX_RACE_NAME {
        return Err(ApiError::BadRequest(format!(
            "race name must be 1 to {MAX_RACE_NAME} characters"
        )));
    }
    if body.duration_minutes <= 0 {
        return Err(ApiError::BadRequest("duration must be positive".to_owned()));
    }
    let race = sqlx::query_as::<_, Race>(
        "INSERT INTO races (id, team_id, name, starts_at, duration_minutes) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, starts_at, duration_minutes",
    )
    .bind(Uuid::now_v7())
    .bind(team_id)
    .bind(name)
    .bind(body.starts_at)
    .bind(body.duration_minutes)
    .fetch_one(&state.db)
    .await?;
    Ok((StatusCode::CREATED, Json(race)))
}
