BEGIN;

CREATE TABLE relief.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (char_length(btrim(slug)) BETWEEN 1 AND 100),
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 300)
);

CREATE TABLE relief.needs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (char_length(btrim(slug)) BETWEEN 1 AND 100),
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 200)
);

CREATE TABLE relief.campaign_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disaster_id uuid NOT NULL REFERENCES relief.disasters,
  organization_id uuid NOT NULL REFERENCES relief.organizations,
  campaign_name text NOT NULL CHECK (char_length(btrim(campaign_name)) BETWEEN 1 AND 500),
  official_channel_url text CHECK (official_channel_url IS NULL OR official_channel_url ~ '^https://[^[:space:]]+$'),
  limitations text[] NOT NULL DEFAULT '{}',
  effective_from date,
  effective_until date,
  reviewed_at timestamptz NOT NULL,
  review_expires_at timestamptz NOT NULL CHECK (review_expires_at > reviewed_at),
  state text NOT NULL CHECK (state IN ('approved', 'withdrawn')),
  CHECK (effective_until IS NULL OR effective_from IS NULL OR effective_until >= effective_from)
);

CREATE TABLE relief.campaign_needs (
  campaign_version_id uuid NOT NULL REFERENCES relief.campaign_versions,
  need_id uuid NOT NULL REFERENCES relief.needs,
  PRIMARY KEY (campaign_version_id, need_id)
);

CREATE TABLE relief.release_campaigns (
  release_id uuid NOT NULL REFERENCES relief.releases,
  campaign_version_id uuid NOT NULL REFERENCES relief.campaign_versions,
  PRIMARY KEY (release_id, campaign_version_id)
);

CREATE TABLE relief.record_evidence (
  campaign_version_id uuid NOT NULL REFERENCES relief.campaign_versions,
  source_version_id uuid NOT NULL REFERENCES relief.source_versions,
  field_key text NOT NULL CHECK (char_length(btrim(field_key)) BETWEEN 1 AND 100),
  locator text NOT NULL CHECK (char_length(btrim(locator)) BETWEEN 1 AND 500),
  excerpt text NOT NULL CHECK (char_length(btrim(excerpt)) BETWEEN 1 AND 12000),
  PRIMARY KEY (campaign_version_id, source_version_id, field_key, locator)
);

CREATE VIEW relief.published_campaigns AS
SELECT cv.id AS campaign_version_id, cv.organization_id, o.slug AS organization_slug,
       o.display_name AS organization_name, cv.campaign_name, cv.disaster_id, cv.official_channel_url,
       cv.limitations, cv.reviewed_at, cv.review_expires_at,
       (cv.state = 'approved' AND cv.review_expires_at > now()
         AND (cv.effective_from IS NULL OR cv.effective_from <= current_date)
         AND (cv.effective_until IS NULL OR cv.effective_until >= current_date)) AS current,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'slug', n.slug, 'label', n.label) ORDER BY n.label)
                 FROM relief.campaign_needs cn JOIN relief.needs n ON n.id = cn.need_id
                 WHERE cn.campaign_version_id = cv.id), '[]'::jsonb) AS needs,
       COALESCE((SELECT array_agg(n.id) FROM relief.campaign_needs cn JOIN relief.needs n ON n.id = cn.need_id
                 WHERE cn.campaign_version_id = cv.id), '{}') AS need_ids,
       ev.source_version_id, sv.title AS source_title, s.canonical_url AS source_url, sv.publication_date,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('citationId', 'C-' || ev2.source_version_id || '-' || md5(ev2.field_key || ev2.locator),
                                      'fieldKey', ev2.field_key, 'locator', ev2.locator, 'excerpt', ev2.excerpt)
                 ORDER BY ev2.field_key, ev2.locator)
                 FROM relief.record_evidence ev2 WHERE ev2.campaign_version_id = cv.id), '[]'::jsonb) AS evidence
FROM relief.campaign_versions cv
JOIN relief.organizations o ON o.id = cv.organization_id
JOIN relief.release_campaigns rc ON rc.campaign_version_id = cv.id
JOIN relief.active_corpus ac ON ac.release_id = rc.release_id
JOIN LATERAL (SELECT e.source_version_id FROM relief.record_evidence e WHERE e.campaign_version_id = cv.id ORDER BY e.source_version_id LIMIT 1) ev ON true
JOIN relief.source_versions sv ON sv.id = ev.source_version_id AND sv.review_state = 'approved'
JOIN relief.sources s ON s.id = sv.source_id;

CREATE INDEX campaign_versions_disaster_idx ON relief.campaign_versions (disaster_id, state, review_expires_at);
CREATE INDEX release_campaigns_campaign_idx ON relief.release_campaigns (campaign_version_id, release_id);

COMMIT;
