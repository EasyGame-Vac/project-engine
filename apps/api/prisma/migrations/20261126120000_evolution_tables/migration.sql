-- 演化数据结构独立成表：目标 / 推进记录 / 版本预期与项目方向 / 事项活跃。
-- 数据源为既有 nodes.metadata 中的 evo.* 字段；旧 key 不清理，读取一律以新表为准。
-- 历史 goal 节点软删除（deleted_at），保留引用与审计，不再作为新目标使用。

CREATE TABLE `goals` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `parent_goal_id` VARCHAR(64) NULL,
    `name` VARCHAR(200) NOT NULL,
    `content` TEXT NOT NULL,
    `status` VARCHAR(20) NOT NULL,
    `scope` VARCHAR(16) NOT NULL,
    `version_id` VARCHAR(64) NULL,
    `system_id` VARCHAR(64) NULL,
    `kind` VARCHAR(20) NOT NULL DEFAULT 'implementation',
    `item_ids` JSON NOT NULL,
    `progress` DOUBLE NULL,
    `removal_kind` VARCHAR(20) NULL,
    `removal_reason` TEXT NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    INDEX `goals_project`(`project_id`, `status`),
    INDEX `goals_parent`(`project_id`, `parent_goal_id`),
    INDEX `goals_version`(`project_id`, `version_id`),
    INDEX `goals_system`(`project_id`, `system_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `goals_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `progress_records` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `node_id` VARCHAR(64) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `content` VARCHAR(4000) NOT NULL,
    `outcome` VARCHAR(4000) NOT NULL DEFAULT '',
    `cognition` VARCHAR(4000) NOT NULL DEFAULT '',
    `decisions` VARCHAR(4000) NOT NULL DEFAULT '',
    `goal_deltas` JSON NOT NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `actor_id` VARCHAR(64) NOT NULL,
    INDEX `progress_records_node`(`project_id`, `node_id`, `created_at`),
    INDEX `progress_records_project`(`project_id`, `created_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `progress_records_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `progress_records_node_fkey` FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `version_expectations` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `owner_type` VARCHAR(16) NOT NULL,
    `owner_id` VARCHAR(64) NOT NULL,
    `current` TEXT NOT NULL,
    `history` JSON NOT NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    UNIQUE INDEX `expectations_owner`(`project_id`, `owner_type`, `owner_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `expectations_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `item_activity` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `node_id` VARCHAR(64) NOT NULL,
    `system_id` VARCHAR(64) NOT NULL DEFAULT '',
    `active` BOOLEAN NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    UNIQUE INDEX `activity_owner`(`project_id`, `node_id`, `system_id`),
    INDEX `activity_node`(`project_id`, `node_id`),
    PRIMARY KEY (`id`),
    CONSTRAINT `activity_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `activity_node_fkey` FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 目标：字段来自原 goal 节点 + metadata.evo.goal。
INSERT INTO goals (id, project_id, parent_goal_id, name, content, status, scope,
                   version_id, system_id, kind, item_ids, progress,
                   removal_kind, removal_reason, created_at, updated_at)
SELECT n.id, n.project_id, NULL, n.name, n.goal, n.status,
       COALESCE(JSON_UNQUOTE(JSON_EXTRACT(n.metadata, '$.evo.goal.scope')), 'longterm'),
       NULLIF(JSON_UNQUOTE(JSON_EXTRACT(n.metadata, '$.evo.goal.versionId')), ''),
       NULLIF(JSON_UNQUOTE(JSON_EXTRACT(n.metadata, '$.evo.goal.systemId')), ''),
       COALESCE(JSON_UNQUOTE(JSON_EXTRACT(n.metadata, '$.evo.goal.kind')), 'implementation'),
       COALESCE(JSON_EXTRACT(n.metadata, '$.evo.goal.itemIds'), JSON_ARRAY()),
       CASE WHEN JSON_TYPE(JSON_EXTRACT(n.metadata, '$.evo.goal.progress')) = 'NULL'
            THEN NULL
            ELSE CAST(JSON_EXTRACT(n.metadata, '$.evo.goal.progress') AS DECIMAL(10,6)) END,
       NULLIF(JSON_UNQUOTE(JSON_EXTRACT(n.metadata, '$.evo.removal.kind')), ''),
       NULLIF(JSON_UNQUOTE(JSON_EXTRACT(n.metadata, '$.evo.removal.reason')), ''),
       n.created_at, n.updated_at
FROM nodes n
WHERE n.type = 'goal' AND JSON_EXTRACT(n.metadata, '$.evo.goal') IS NOT NULL;

-- 长线目标的父子层级：原节点树中 parent 同为 goal 节点的关系。
UPDATE goals g
INNER JOIN nodes n ON n.id = g.id AND n.parent_id IS NOT NULL
INNER JOIN nodes p ON p.id = n.parent_id AND p.type = 'goal'
SET g.parent_goal_id = p.id;

-- 推进记录：展开 metadata.evo.progressRecords 数组。
INSERT INTO progress_records (id, project_id, node_id, kind, content, outcome,
                              cognition, decisions, goal_deltas, created_at, actor_id)
SELECT jt.id, n.project_id, n.id, jt.kind, jt.content,
       COALESCE(jt.outcome, ''), COALESCE(jt.cognition, ''), COALESCE(jt.decisions, ''),
       COALESCE(jt.goal_deltas, JSON_ARRAY()), jt.created_at, jt.actor_id
FROM nodes n,
JSON_TABLE(n.metadata, '$.evo.progressRecords[*]' COLUMNS (
    id          VARCHAR(64)   PATH '$.id',
    kind        VARCHAR(20)   PATH '$.kind',
    content     VARCHAR(4000) PATH '$.content',
    outcome     VARCHAR(4000) PATH '$.outcome',
    cognition   VARCHAR(4000) PATH '$.cognition',
    decisions   VARCHAR(4000) PATH '$.decisions',
    goal_deltas JSON          PATH '$.goalDeltas',
    created_at  VARCHAR(32)   PATH '$.createdAt',
    actor_id    VARCHAR(64)   PATH '$.actorId'
)) AS jt
WHERE JSON_EXTRACT(n.metadata, '$.evo.progressRecords') IS NOT NULL;

-- 版本预期与项目方向：根节点为 project，其余为 version。
INSERT INTO version_expectations (id, project_id, owner_type, owner_id, current,
                                  history, created_at, updated_at)
SELECT CONCAT('expectation_', n.id), n.project_id,
       CASE WHEN n.id = p.root_id THEN 'project' ELSE 'version' END,
       n.id,
       JSON_UNQUOTE(JSON_EXTRACT(n.metadata, '$.evo.expectation.current')),
       COALESCE(JSON_EXTRACT(n.metadata, '$.evo.expectation.history'), JSON_ARRAY()),
       n.created_at, n.updated_at
FROM nodes n
INNER JOIN projects p ON p.id = n.project_id
WHERE JSON_EXTRACT(n.metadata, '$.evo.expectation') IS NOT NULL;

-- 事项活跃：事项级 evo.active。
INSERT INTO item_activity (id, project_id, node_id, system_id, active, updated_at)
SELECT CONCAT(n.id, ':'), n.project_id, n.id, '',
       CAST(JSON_EXTRACT(n.metadata, '$.evo.active') AS UNSIGNED) = 1,
       n.updated_at
FROM nodes n
WHERE JSON_TYPE(JSON_EXTRACT(n.metadata, '$.evo.active')) IN ('TRUE', 'FALSE');

-- 事项活跃：系统级 evo.activeBySystem，按对象 key 展开。
INSERT INTO item_activity (id, project_id, node_id, system_id, active, updated_at)
SELECT CONCAT(n.id, ':', jt.system_id), n.project_id, n.id, jt.system_id,
       CAST(JSON_EXTRACT(n.metadata, CONCAT('$.evo.activeBySystem."', jt.system_id, '"')) AS UNSIGNED) = 1,
       n.updated_at
FROM nodes n,
JSON_TABLE(JSON_KEYS(n.metadata, '$.evo.activeBySystem'), '$[*]' COLUMNS (
    system_id VARCHAR(64) PATH '$'
)) AS jt
WHERE JSON_KEYS(n.metadata, '$.evo.activeBySystem') IS NOT NULL;

-- 旧 goal 节点软删除：保留历史引用与审计，不再参与业务。
UPDATE nodes SET deleted_at = COALESCE(deleted_at, updated_at)
WHERE type = 'goal' AND JSON_EXTRACT(metadata, '$.evo.goal') IS NOT NULL;
