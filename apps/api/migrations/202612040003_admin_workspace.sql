-- The private owner/administrator workspace.
--
-- Membership in `admin_members` is the only thing that grants administrative
-- access. Knowing the address of the console grants nothing: every request is
-- checked against this table on the server.
ALTER TABLE sessions
ADD COLUMN second_factor_at timestamptz,
ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now(),
ADD COLUMN user_agent text,
ADD COLUMN ip_prefix text;

CREATE INDEX sessions_user_devices ON sessions(user_id, last_seen_at DESC);

CREATE TABLE admin_members (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    level text NOT NULL CHECK (level IN ('owner', 'moderation', 'finance', 'read_only')),
    invited_by uuid REFERENCES users ON DELETE SET NULL,
    totp_secret text,
    totp_confirmed_at timestamptz,
    recovery_code_hash text,
    recovery_code_used_at timestamptz,
    revoked_at timestamptz,
    revoked_by uuid REFERENCES users ON DELETE SET NULL,
    -- Guessing a six-digit code is cheap, so failures are counted and the
    -- second-factor check locks out for a while once they add up.
    second_factor_failures smallint NOT NULL DEFAULT 0
        CHECK (second_factor_failures >= 0),
    second_factor_locked_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- A confirmed second factor always has a secret behind it.
    CHECK (totp_confirmed_at IS NULL OR totp_secret IS NOT NULL)
);

CREATE INDEX admin_members_active ON admin_members(level) WHERE revoked_at IS NULL;

-- Any existing administrator becomes the first owner so access is never lost
-- when this migration runs.
INSERT INTO admin_members(user_id, level)
SELECT id, 'owner' FROM users WHERE role = 'admin'
ON CONFLICT (user_id) DO NOTHING;

CREATE TABLE admin_invitations (
    id uuid PRIMARY KEY,
    email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
    level text NOT NULL CHECK (level IN ('owner', 'moderation', 'finance', 'read_only')),
    token_hash text NOT NULL UNIQUE,
    note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
    invited_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
    expires_at timestamptz NOT NULL,
    accepted_at timestamptz,
    accepted_by uuid REFERENCES users ON DELETE SET NULL,
    revoked_at timestamptz,
    revoked_by uuid REFERENCES users ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX one_open_admin_invitation
ON admin_invitations(email)
WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX admin_invitations_recent ON admin_invitations(created_at DESC, id DESC);

-- Devices an administrator has already signed in from, so a sign-in from an
-- unrecognised device can be reported rather than passing unnoticed.
CREATE TABLE admin_known_devices (
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    fingerprint text NOT NULL,
    user_agent text,
    ip_prefix text,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, fingerprint)
);

-- Append-only record of administrative actions and sensitive-document access.
CREATE TABLE admin_audit_events (
    id uuid PRIMARY KEY,
    actor_id uuid REFERENCES users ON DELETE SET NULL,
    actor_email text NOT NULL,
    actor_level text,
    action text NOT NULL CHECK (length(action) BETWEEN 3 AND 80),
    target_type text NOT NULL CHECK (length(target_type) BETWEEN 2 AND 40),
    target_id uuid,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    ip_prefix text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admin_audit_recent ON admin_audit_events(created_at DESC, id DESC);
CREATE INDEX admin_audit_actor ON admin_audit_events(actor_id, created_at DESC);
CREATE INDEX admin_audit_target ON admin_audit_events(target_type, target_id, created_at DESC);

-- The application account can insert history but never rewrite it.
CREATE FUNCTION admin_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'admin_audit_events is append-only';
END;
$$;

CREATE TRIGGER admin_audit_no_rewrite
BEFORE UPDATE OR DELETE ON admin_audit_events
FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_append_only();
