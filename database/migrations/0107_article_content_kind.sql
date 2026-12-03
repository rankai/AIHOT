-- Conservative material fact: existing content remains unknown; no backfill or external calls.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS content_kind text NOT NULL DEFAULT 'unknown'
 CHECK (content_kind IN ('unknown','text','image','video'));
