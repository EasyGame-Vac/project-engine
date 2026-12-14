-- 版本体验场景：某个版本里用户可以完成哪些实际操作与业务流程
-- steps 存 JSON 字符串数组；goal_ref 为关联目标标号（如 G1）
CREATE TABLE `experience_scenarios` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `version_id` VARCHAR(64) NOT NULL,
    `title` VARCHAR(200) NOT NULL,
    `description` TEXT NOT NULL,
    `steps` JSON NOT NULL,
    `goal_ref` VARCHAR(64) NOT NULL,
    `sort_order` INT NOT NULL DEFAULT 0,
    `created_by` VARCHAR(64) NOT NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    INDEX `experience_scenarios_version`(`project_id`, `version_id`, `sort_order`),
    PRIMARY KEY (`id`),
    CONSTRAINT `experience_scenarios_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
