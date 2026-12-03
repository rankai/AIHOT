-- Expand the existing four-table model; old Douyin rows and immutable runs retain their recipe.
ALTER TABLE account_feeds DROP CONSTRAINT account_feeds_platform_check;
ALTER TABLE account_feeds DROP CONSTRAINT account_feeds_locator_kind_check;
ALTER TABLE account_feeds DROP CONSTRAINT account_feeds_operation_id_check;
ALTER TABLE account_feeds ADD CHECK(platform IN ('douyin','xiaohongshu','wechat'));
ALTER TABLE account_feeds ADD CHECK(locator_kind IN ('accountId','authorUrl','secUserId','redId','userid','account','wxId'));
ALTER TABLE account_feeds ADD CHECK (
 (platform='douyin' AND operation_id IN ('QEQLCKD6','QSL2ZSXM') AND locator_kind IN ('accountId','authorUrl','secUserId')) OR
 (platform='xiaohongshu' AND operation_id='XN3ULENA' AND locator_kind IN ('redId','userid')) OR
 (platform='wechat' AND operation_id='8IQD0BJC' AND locator_kind IN ('account','wxId'))
);
