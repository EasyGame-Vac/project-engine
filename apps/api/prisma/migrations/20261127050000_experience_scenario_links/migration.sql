-- 体验场景关联真实目标与系统；goal_ids 支持场景与目标多对多。
ALTER TABLE `experience_scenarios`
    ADD COLUMN `goal_id` VARCHAR(64) NULL AFTER `goal_ref`,
    ADD COLUMN `goal_ids` JSON NULL AFTER `goal_id`,
    ADD COLUMN `system_ids` JSON NULL AFTER `goal_ids`;
