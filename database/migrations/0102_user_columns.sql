CREATE TABLE user_columns (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id bigint NOT NULL REFERENCES site_users(id),
 platform text NOT NULL CHECK(platform IN ('douyin','xiaohongshu','wechat')), name text NOT NULL,
 edit_version integer NOT NULL DEFAULT 1, creation_key text NOT NULL, input_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
 UNIQUE(id,platform), UNIQUE(owner_user_id,creation_key)
);
CREATE INDEX user_columns_owner ON user_columns(owner_user_id);
CREATE TABLE account_feeds (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), platform text NOT NULL CHECK(platform='douyin'),
 locator_kind text NOT NULL CHECK(locator_kind IN ('accountId','authorUrl','secUserId')), normalized_locator text NOT NULL,
 recipe_version integer NOT NULL DEFAULT 1, validated_config jsonb NOT NULL, execution_version integer NOT NULL DEFAULT 1,
 active_run_id bigint REFERENCES operation_runs(id), next_run_at timestamptz NOT NULL DEFAULT now(), last_success_at timestamptz,
 progress jsonb NOT NULL DEFAULT '{}', shared_homepage jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(platform,locator_kind,normalized_locator), UNIQUE(id,platform)
);
CREATE TABLE user_column_accounts (
 column_id uuid NOT NULL, feed_id uuid NOT NULL, platform text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(column_id,feed_id),
 FOREIGN KEY(column_id,platform) REFERENCES user_columns(id,platform), FOREIGN KEY(feed_id,platform) REFERENCES account_feeds(id,platform)
);
CREATE INDEX user_column_accounts_feed ON user_column_accounts(feed_id);
CREATE TABLE account_feed_items (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, feed_id uuid NOT NULL REFERENCES account_feeds(id), material_identity_key text NOT NULL,
 title text NOT NULL, original_url text NOT NULL, excerpt text, published_at timestamptz,
 first_seen_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 revision integer NOT NULL DEFAULT 1, content_hash text NOT NULL, sampled_at timestamptz NOT NULL,
 last_run_id bigint NOT NULL REFERENCES operation_runs(id), receipt_id bigint NOT NULL REFERENCES receipts(id), result_id bigint NOT NULL REFERENCES operation_results(id),
 withdrawn_at timestamptz, UNIQUE(feed_id,material_identity_key)
);
CREATE INDEX account_feed_items_read ON account_feed_items(feed_id,expires_at);
