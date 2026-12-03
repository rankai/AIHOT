-- Local projection only: old rows retain unknown facts; no supplier calls or historical backfill.
ALTER TABLE account_feed_items ADD COLUMN IF NOT EXISTS content_kind text NOT NULL DEFAULT 'unknown'
 CHECK (content_kind IN ('unknown','text','image','video'));
ALTER TABLE account_feed_items ADD COLUMN IF NOT EXISTS media jsonb NOT NULL DEFAULT '[]'::jsonb
 CHECK (jsonb_typeof(media)='array');
