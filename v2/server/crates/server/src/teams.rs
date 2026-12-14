use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "lowercase")]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    Member,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct TeamMembership {
    pub id: Uuid,
    pub name: String,
    pub role: Role,
}

/// Binds any pending invitations for the caller's verified email to their Keycloak subject.
/// Runs on every membership lookup; after the first sign-in it matches nothing.
async fn claim_invites(db: &PgPool, user: &AuthUser) -> ApiResult<()> {
    if user.local {
        return Ok(());
    }
    let Some(email) = &user.email else {
        return Ok(());
    };
    sqlx::query(
        "UPDATE team_members m SET subject = $1
         WHERE m.email = $2 AND m.subject IS NULL
           AND NOT EXISTS (SELECT 1 FROM team_members o WHERE o.team_id = m.team_id AND o.subject = $1)",
    )
    .bind(&user.subject)
    .bind(email)
    .execute(db)
    .await?;
    Ok(())
}

/// Teams the caller belongs to.
pub async fn teams_for(db: &PgPool, user: &AuthUser) -> ApiResult<Vec<TeamMembership>> {
    if user.local {
        let rows = sqlx::query_as::<_, TeamMembership>(
            "SELECT t.id, t.name, m.role
             FROM team_members m JOIN teams t ON t.id = m.team_id
             WHERE m.email = $1
             ORDER BY t.name",
        )
        .bind(user.email.as_deref().unwrap_or_default())
        .fetch_all(db)
        .await?;
        return Ok(rows);
    }
    claim_invites(db, user).await?;
    let rows = sqlx::query_as::<_, TeamMembership>(
        "SELECT t.id, t.name, m.role
         FROM team_members m JOIN teams t ON t.id = m.team_id
         WHERE m.subject = $1
         ORDER BY t.name",
    )
    .bind(&user.subject)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

/// Returns the caller's role in `team_id`, or `Forbidden` when they are not a member.
pub async fn require_member(db: &PgPool, user: &AuthUser, team_id: Uuid) -> ApiResult<Role> {
    if user.local {
        return sqlx::query_scalar::<_, Role>(
            "SELECT role FROM team_members WHERE team_id = $1 AND email = $2",
        )
        .bind(team_id)
        .bind(user.email.as_deref().unwrap_or_default())
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Forbidden);
    }
    let role = sqlx::query_scalar::<_, Role>(
        "SELECT role FROM team_members WHERE team_id = $1 AND subject = $2",
    )
    .bind(team_id)
    .bind(&user.subject)
    .fetch_optional(db)
    .await?;
    if let Some(role) = role {
        return Ok(role);
    }

    // Not bound yet: the caller may hold a pending invitation for this team.
    claim_invites(db, user).await?;
    sqlx::query_scalar::<_, Role>(
        "SELECT role FROM team_members WHERE team_id = $1 AND subject = $2",
    )
    .bind(team_id)
    .bind(&user.subject)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::Forbidden)
}

/// Creates the first team and its admin when the database has no teams yet.
pub async fn bootstrap(db: &PgPool, team_name: &str, admin_email: &str) -> anyhow::Result<()> {
    let mut tx = db.begin().await?;
    // Serialize concurrent bootstraps on the same database.
    sqlx::query("LOCK TABLE teams IN EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let existing: i64 = sqlx::query_scalar("SELECT count(*) FROM teams")
        .fetch_one(&mut *tx)
        .await?;
    if existing > 0 {
        return Ok(());
    }

    let team_id = Uuid::now_v7();
    sqlx::query("INSERT INTO teams (id, name) VALUES ($1, $2)")
        .bind(team_id)
        .bind(team_name)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO team_members (team_id, email, role) VALUES ($1, $2, 'admin')")
        .bind(team_id)
        .bind(admin_email.trim().to_lowercase())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    tracing::warn!(%team_id, team_name, admin_email, "database had no teams; created the bootstrap team");
    Ok(())
}
