-- 版本 Q&A：沉淀版本相关的疑问与结论，保存讨论上下文与决策依据
-- related_ref 为关联目标/事项标号（如 G1 或事项名）
-- confirmed 区分「讨论中」与「已定论」，confirmed_by 记录谁确认
CREATE TABLE `version_qa` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `version_id` VARCHAR(64) NOT NULL,
    `question` VARCHAR(500) NOT NULL,
    `answer` TEXT NOT NULL,
    `related_ref` VARCHAR(200) NOT NULL,
    `confirmed` BOOLEAN NOT NULL DEFAULT false,
    `sort_order` INT NOT NULL DEFAULT 0,
    `created_by` VARCHAR(64) NOT NULL,
    `updated_by` VARCHAR(64) NOT NULL,
    `confirmed_by` VARCHAR(64) NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    INDEX `version_qa_version`(`project_id`, `version_id`, `sort_order`),
    PRIMARY KEY (`id`),
    CONSTRAINT `version_qa_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
