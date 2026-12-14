# Race Management v2

A rewrite of the race management stack: one Rust service for the cloud and a new Angular app.
It runs alongside the current .NET services and has its own database, so the two can live
side by side until cutover.

## Layout

| Path | What it is |
| --- | --- |
| `server/` | Cargo workspace. `crates/server` is the single cloud service (HTTP API, browser WebSockets, and later the car QUIC endpoint and channel processing). |
| `server/migrations/` | Postgres schema, applied by the server on startup. |
| `web/` | Angular app (standalone components, signals, zoneless). |
| `docker-compose.yml` | Local Postgres for development and tests. |

## Decisions so far

- **One service, one instance.** Live state, evaluator state and fan-out to cars and browsers are held in memory. No Redis. Internal boundaries stay clean so a bus could be added later if one box stops being enough.
- **Storage.** Postgres for relational config. Telemetry history will go to DuckLake (Parquet on DigitalOcean Spaces, catalog in Postgres), written in batches. Not wired up yet.
- **Cars.** QUIC (quinn) over cellular, with a compact codec shared with a future car-to-pits LoRa link. The car side is out of scope for now.
- **Auth.** Sign-in is currently **off** (`AUTH_DISABLED=true` on the server, `"keycloak": null` in the web config): every request acts as the bootstrap admin. Keycloak support stays in place for when it is turned back on. Keycloak. The browser uses authorization code with PKCE. The server validates RS256 access tokens against the realm's JWKS (issuer, expiry, `typ = Bearer`, and the issuing client or audience). Team membership is stored in Postgres: a member is invited by email, and on first sign-in with that verified email the row is bound to their Keycloak user id. Every team-owned route checks membership.

## Running locally

Prerequisites: Rust (stable), Node 22 or later, Docker.

```sh
cd v2
docker compose up -d                 # Postgres on localhost:5433

cd server
cp .env.example .env                 # set BOOTSTRAP_ADMIN_EMAIL to your Keycloak email
                                     # (.env is only read by debug builds)
cargo run                            # API on http://localhost:8090

cd ../web
npm install
npx ng serve                         # http://localhost:4200
```

On an empty database the server creates `BOOTSTRAP_TEAM_NAME` with `BOOTSTRAP_ADMIN_EMAIL` as its admin. With sign-in off, every request acts as that admin.

The web app reads `public/config.json` at startup. Put local overrides in `public/config.local.json` (git-ignored).

To turn Keycloak back on: set `AUTH_DISABLED=false` plus the `KEYCLOAK_*` variables on the server, and set `keycloak` in the web config to `{ "url": "...", "realm": "...", "clientId": "..." }`. The Keycloak client must allow `http://localhost:4200/*` as a redirect URI and web origin.

## Tests

```sh
cd v2/server
DATABASE_URL=postgres://race:race@localhost:5433/race cargo test
```

The API tests use `#[sqlx::test]`, which creates and drops a throwaway database per test, so they need the Postgres container running. Auth tests generate their own RSA key and need nothing external.

```sh
cd v2/web
npx ng test --watch=false
```

## API

With Keycloak on, all routes except `/health` require `Authorization: Bearer <Keycloak access token>`.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | Liveness. |
| GET | `/v1/me` | Caller and the teams they belong to. |
| GET, POST | `/v1/teams/{teamId}/cars` | Team members only. |
| GET, POST | `/v1/teams/{teamId}/races` | Team members only. |

## Configuration

| Variable | Required | Default |
| --- | --- | --- |
| `DATABASE_URL` | yes | |
| `AUTH_DISABLED` | no | `false`. `true` turns sign-in off; needs a loopback `BIND_ADDR` and the `BOOTSTRAP_*` variables |
| `KEYCLOAK_URL` | unless auth disabled | |
| `KEYCLOAK_REALM` | unless auth disabled | |
| `KEYCLOAK_ALLOWED_CLIENTS` | one of these two | comma separated client ids (`azp`) whose tokens are accepted |
| `KEYCLOAK_AUDIENCE` | one of these two | required `aud`, needs an audience mapper in Keycloak |
| `BIND_ADDR` | no | `0.0.0.0:8090` |
| `CORS_ORIGINS` | no | comma separated origins such as `http://localhost:4200`, none by default |
| `BOOTSTRAP_TEAM_NAME`, `BOOTSTRAP_ADMIN_EMAIL` | no | only acts on an empty database; leave unset in production after first run |
| `RUST_LOG` | no | `info,tower_http=info` |
