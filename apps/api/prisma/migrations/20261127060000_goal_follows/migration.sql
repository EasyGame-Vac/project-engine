-- 用户个人的目标跟进标记：按用户 + 项目隔离，只用于侧边栏「跟进目标」。
CREATE TABLE `goal_follows` (
    `user_id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `goal_id` VARCHAR(64) NOT NULL,
    `created_at` VARCHAR(32) NOT NULL,
    INDEX `goal_follows_project_user`(`project_id`, `user_id`),
    PRIMARY KEY (`user_id`, `goal_id`),
    CONSTRAINT `goal_follows_user_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `goal_follows_project_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `goal_follows_goal_fkey` FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
