-- Existing feeds and in-flight runs retain the premium recipe. No data or receipts are rewritten.
ALTER TABLE account_feeds ADD COLUMN operation_id text NOT NULL DEFAULT 'QEQLCKD6'
 CHECK (operation_id IN ('QEQLCKD6','QSL2ZSXM'));
ALTER TABLE account_feeds ADD CONSTRAINT account_feeds_wide_locator CHECK(operation_id<>'QSL2ZSXM' OR locator_kind='accountId');
ALTER TABLE account_feeds DROP CONSTRAINT account_feeds_platform_locator_kind_normalized_locator_key;
ALTER TABLE account_feeds ADD CONSTRAINT account_feeds_recipe_locator_key UNIQUE(platform,operation_id,locator_kind,normalized_locator);
