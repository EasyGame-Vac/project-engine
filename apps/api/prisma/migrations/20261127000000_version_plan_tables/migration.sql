-- 版本规划完全分表：版本 / 预期历史 / 目标挂载 / 目标进度变化各自成表。
-- 旧 JSON 列与 nodes(type='version') 行暂不清理，读取一律以新表为准并排除旧行。

CREATE TABLE `versions` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `parent_id` VARCHAR(64) NULL,
    `name` VARCHAR(200) NOT NULL,
    `goal` TEXT NOT NULL,
    `status` VARCHAR(20) NOT NULL,
    `weight` DOUBLE NOT NULL,
    `sort_order` INT NOT NULL,
    `evaluation_type` VARCHAR(20) NOT NULL,
    `evaluation_config` JSON NOT NULL,
    `metadata` JSON NOT NULL,
    `constraints` JSON NOT NULL,
    `measured_progress` DOUBLE NULL,
    `owner` VARCHAR(64) NULL,
    `planned_start` VARCHAR(10) NULL,
    `planned_end` VARCHAR(10) NULL,
    `version` INT NOT NULL DEFAULT 1,
    `reopened_count` INT NOT NULL DEFAULT 0,
    `completed_at` VARCHAR(32) NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    `deleted_at` VARCHAR(32) NULL,
    INDEX `versions_project_parent`(`project_id`, `parent_id`, `sort_order`),
    INDEX `versions_project_status`(`project_id`, `status`),
    PRIMARY KEY (`id`),
    CONSTRAINT `versions_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `expectation_entries` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `expectation_id` VARCHAR(64) NOT NULL,
    `text` TEXT NOT NULL,
    `reason` VARCHAR(500) NOT NULL DEFAULT '',
    `changed_at` VARCHAR(32) NOT NULL,
    INDEX `entries_expectation`(`project_id`, `expectation_id`, `changed_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `entries_expectation_fkey` FOREIGN KEY (`expectation_id`) REFERENCES `version_expectations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `goal_items` (
    `goal_id` VARCHAR(64) NOT NULL,
    `node_id` VARCHAR(64) NOT NULL,
    INDEX `goal_items_node`(`node_id`),
    PRIMARY KEY (`goal_id`, `node_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `goal_deltas` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `record_id` VARCHAR(64) NOT NULL,
    `goal_id` VARCHAR(64) NOT NULL,
    `goal_name` VARCHAR(200) NOT NULL,
    `goal_content` TEXT NOT NULL,
    `before_value` DOUBLE NULL,
    `after_value` DOUBLE NULL,
    INDEX `deltas_record`(`project_id`, `record_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `deltas_record_fkey` FOREIGN KEY (`record_id`) REFERENCES `progress_records`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 版本：从旧 nodes(type='version') 全量搬迁。
INSERT INTO versions (id, project_id, parent_id, name, goal, status, weight, sort_order,
                      evaluation_type, evaluation_config, metadata, constraints, measured_progress,
                      owner, planned_start, planned_end, version, reopened_count, completed_at,
                      created_at, updated_at, deleted_at)
SELECT id, project_id, parent_id, name, goal, status, weight, sort_order,
       evaluation_type, evaluation_config, metadata, constraints, measured_progress,
       owner, planned_start, planned_end, version, reopened_count, completed_at,
       created_at, updated_at, deleted_at
FROM nodes WHERE type = 'version';

-- 预期历史：展开 version_expectations.history JSON。
INSERT INTO expectation_entries (id, project_id, expectation_id, text, reason, changed_at)
SELECT CONCAT('exentry_', e.id, '_', jt.ord), e.project_id, e.id,
       COALESCE(jt.text, ''), COALESCE(jt.reason, ''), COALESCE(jt.changed_at, e.updated_at)
FROM version_expectations e,
JSON_TABLE(e.history, '$[*]' COLUMNS (
    ord FOR ORDINALITY,
    text VARCHAR(4000) PATH '$.text',
    reason VARCHAR(500) PATH '$.reason',
    changed_at VARCHAR(32) PATH '$.changedAt'
)) AS jt;

-- 目标挂载：展开 goals.item_ids JSON。
INSERT INTO goal_items (goal_id, node_id)
SELECT g.id, jt.node_id
FROM goals g,
JSON_TABLE(g.item_ids, '$[*]' COLUMNS (node_id VARCHAR(64) PATH '$')) AS jt;

-- 目标进度变化：展开 progress_records.goal_deltas JSON。
INSERT INTO goal_deltas (id, project_id, record_id, goal_id, goal_name, goal_content, before_value, after_value)
SELECT CONCAT('gdelta_', r.id, '_', jt.ord), r.project_id, r.id,
       COALESCE(jt.goal_id, ''), COALESCE(jt.goal_name, ''), COALESCE(jt.goal_content, ''),
       jt.before_value, jt.after_value
FROM progress_records r,
JSON_TABLE(r.goal_deltas, '$[*]' COLUMNS (
    ord FOR ORDINALITY,
    goal_id VARCHAR(64) PATH '$.goalId',
    goal_name VARCHAR(200) PATH '$.goalName',
    goal_content VARCHAR(4000) PATH '$.goalContent',
    before_value DOUBLE PATH '$.before',
    after_value DOUBLE PATH '$.after'
)) AS jt;

-- 数据已搬到独立表，移除三个 NOT NULL 旧 JSON 列，否则新代码插入会失败。
ALTER TABLE `goals` DROP COLUMN `item_ids`;
ALTER TABLE `progress_records` DROP COLUMN `goal_deltas`;
ALTER TABLE `version_expectations` DROP COLUMN `history`;
