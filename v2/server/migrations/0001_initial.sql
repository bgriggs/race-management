-- Teams are the tenants. Every team-owned row carries team_id.
CREATE TABLE teams (
    id          uuid PRIMARY KEY,
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- A member is invited by email. On their first sign-in with that verified email the row is
-- bound to their Keycloak user id (subject), and from then on only the subject is matched,
-- so a different account that later holds the same email gets nothing.
CREATE TABLE team_members (
    team_id     uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    email       text NOT NULL CHECK (email = lower(email) AND email LIKE '%_@_%'),
    subject     text,
    role        text NOT NULL CHECK (role IN ('admin', 'member')),
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (team_id, email),
    UNIQUE (team_id, subject)
);
CREATE INDEX team_members_email_idx ON team_members (email) WHERE subject IS NULL;
CREATE INDEX team_members_subject_idx ON team_members (subject);

CREATE TABLE cars (
    id          uuid PRIMARY KEY,
    team_id     uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    number      text NOT NULL CHECK (length(number) BETWEEN 1 AND 6),
    name        text NOT NULL DEFAULT '' CHECK (length(name) <= 100),
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (team_id, number)
);

CREATE TABLE races (
    id                uuid PRIMARY KEY,
    team_id           uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    starts_at         timestamptz NOT NULL,
    duration_minutes  integer NOT NULL CHECK (duration_minutes > 0),
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX races_team_starts_idx ON races (team_id, starts_at DESC);
