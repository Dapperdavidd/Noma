-- Lead and inspection history, inspection meeting points, and strictly
-- time-limited location sharing between the two people attending one inspection.

ALTER TABLE inquiries
ADD COLUMN channel text NOT NULL DEFAULT 'on_platform'
    CHECK (channel IN ('on_platform', 'whatsapp', 'telegram', 'phone', 'instagram')),
ADD COLUMN owner_note text CHECK (owner_note IS NULL OR length(owner_note) BETWEEN 1 AND 2000),
ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- NOMA records what happened on NOMA. It never claims knowledge of what was
-- said in a private WhatsApp or phone conversation; `channel` records only
-- where the lister said they continued the conversation.
CREATE TABLE inquiry_events (
    id uuid PRIMARY KEY,
    inquiry_id uuid NOT NULL REFERENCES inquiries ON DELETE CASCADE,
    actor_id uuid REFERENCES users ON DELETE SET NULL,
    status text NOT NULL CHECK (status IN ('new', 'contacted', 'closed')),
    channel text CHECK (channel IS NULL OR channel IN ('on_platform', 'whatsapp', 'telegram', 'phone', 'instagram')),
    note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX inquiry_events_timeline ON inquiry_events(inquiry_id, created_at);

INSERT INTO inquiry_events(id, inquiry_id, actor_id, status, channel, created_at)
SELECT gen_random_uuid(), id, user_id, 'new', 'on_platform', created_at FROM inquiries;

ALTER TABLE inspections
ADD COLUMN meeting_point text
    CHECK (meeting_point IS NULL OR length(meeting_point) BETWEEN 3 AND 300),
ADD COLUMN meeting_latitude numeric(9,6)
    CHECK (meeting_latitude IS NULL OR meeting_latitude BETWEEN -90 AND 90),
ADD COLUMN meeting_longitude numeric(9,6)
    CHECK (meeting_longitude IS NULL OR meeting_longitude BETWEEN -180 AND 180),
ADD COLUMN meeting_note text
    CHECK (meeting_note IS NULL OR length(meeting_note) BETWEEN 1 AND 1000),
ADD COLUMN confirmed_at timestamptz,
ADD CONSTRAINT inspections_meeting_pin_pairs
    CHECK ((meeting_latitude IS NULL) = (meeting_longitude IS NULL));

CREATE TABLE inspection_events (
    id uuid PRIMARY KEY,
    inspection_id uuid NOT NULL REFERENCES inspections ON DELETE CASCADE,
    actor_id uuid REFERENCES users ON DELETE SET NULL,
    status text NOT NULL CHECK (status IN ('requested', 'confirmed', 'completed', 'cancelled')),
    note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 1000),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX inspection_events_timeline ON inspection_events(inspection_id, created_at);

INSERT INTO inspection_events(id, inspection_id, actor_id, status, created_at)
SELECT gen_random_uuid(), id, seeker_id, 'requested', created_at FROM inspections;

-- Location sharing for a single confirmed inspection.
--
-- Deliberate constraints: a share belongs to one inspection, is visible only to
-- that inspection's two participants, always carries an expiry, can be stopped
-- at once, and keeps only the latest position. There is no position history and
-- no public map of people.
CREATE TABLE inspection_location_shares (
    id uuid PRIMARY KEY,
    inspection_id uuid NOT NULL REFERENCES inspections ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    latitude numeric(9,6) CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
    longitude numeric(9,6) CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
    accuracy_m integer CHECK (accuracy_m IS NULL OR (accuracy_m >= 0 AND accuracy_m <= 100000)),
    position_updated_at timestamptz,
    started_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    stopped_at timestamptz,
    CHECK (expires_at > started_at),
    CHECK ((latitude IS NULL) = (longitude IS NULL))
);

CREATE UNIQUE INDEX one_live_location_share
ON inspection_location_shares(inspection_id, user_id)
WHERE stopped_at IS NULL;

CREATE INDEX inspection_location_shares_expiry
ON inspection_location_shares(expires_at)
WHERE stopped_at IS NULL;

-- New activity notifications introduced by this release.
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (
    'inquiry_received',
    'inquiry_updated',
    'inspection_requested',
    'inspection_updated',
    'inspection_meeting_set',
    'location_share_started',
    'listing_confirmation_due',
    'review_received',
    'admin_access_granted',
    'admin_sign_in_alert'
));
