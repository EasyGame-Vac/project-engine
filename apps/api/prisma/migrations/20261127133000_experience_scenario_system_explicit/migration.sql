-- 场景系统是否由人显式维护；false 时系统仍从目标→事项推导
ALTER TABLE `experience_scenarios`
    ADD COLUMN `system_ids_explicit` BOOLEAN NOT NULL DEFAULT false AFTER `system_ids`;
