-- 项目数据结构：按项目记录配置表、存档、运行时数据等结构定义
-- fields 存 JSON 数组：[{ name, type, note }]
CREATE TABLE `data_structures` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `category` VARCHAR(32) NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `location` VARCHAR(500) NOT NULL,
    `description` TEXT NOT NULL,
    `fields` JSON NOT NULL,
    `sort_order` INT NOT NULL DEFAULT 0,
    `created_by` VARCHAR(64) NOT NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    INDEX `data_structures_project`(`project_id`, `sort_order`),
    PRIMARY KEY (`id`),
    CONSTRAINT `data_structures_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
