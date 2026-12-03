-- Existing feeds and executions retain Redfox. New provider identity never rewrites receipts.
ALTER TABLE account_feeds ADD COLUMN provider text NOT NULL DEFAULT 'redfox'
 CHECK (provider IN ('redfox','agentkey'));
ALTER TABLE account_feeds ADD CONSTRAINT account_feeds_agentkey_recipe CHECK
 (provider='redfox' OR (platform='xiaohongshu' AND operation_id='XN3ULENA' AND locator_kind='userid'));
ALTER TABLE account_feeds DROP CONSTRAINT account_feeds_recipe_locator_key;
ALTER TABLE account_feeds ADD CONSTRAINT account_feeds_provider_recipe_locator_key
 UNIQUE(provider,platform,operation_id,locator_kind,normalized_locator);
