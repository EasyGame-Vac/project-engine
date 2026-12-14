-- 事项 ↔ 系统 的多对多归属。parentId 只表示项目/版本容器，系统与事项不是父子。
CREATE TABLE `system_links` (
    `project_id` VARCHAR(64) NOT NULL,
    `node_id` VARCHAR(64) NOT NULL,
    `system_id` VARCHAR(64) NOT NULL,
    INDEX `system_links_system`(`project_id`, `system_id`),
    PRIMARY KEY (`project_id`, `node_id`, `system_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `system_links` ADD CONSTRAINT `system_links_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `system_links` ADD CONSTRAINT `system_links_node_id_fkey` FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `system_links` ADD CONSTRAINT `system_links_system_id_fkey` FOREIGN KEY (`system_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
