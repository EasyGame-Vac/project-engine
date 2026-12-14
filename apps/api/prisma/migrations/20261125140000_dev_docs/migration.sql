-- 开发文档：项目设计与开发记录，按项目隔离
-- kind=local 只记录本地 md 路径；kind=remote 的正文存 content
CREATE TABLE `dev_docs` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `title` VARCHAR(200) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `content` TEXT NOT NULL,
    `url` VARCHAR(1000) NOT NULL,
    `sort_order` INT NOT NULL DEFAULT 0,
    `created_by` VARCHAR(64) NOT NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    INDEX `dev_docs_project`(`project_id`, `sort_order`),
    PRIMARY KEY (`id`),
    CONSTRAINT `dev_docs_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
