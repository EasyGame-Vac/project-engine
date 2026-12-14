-- CreateTable
CREATE TABLE `projects` (
    `id` VARCHAR(64) NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `goal` TEXT NOT NULL,
    `root_id` VARCHAR(64) NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `nodes` (
    `id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `parent_id` VARCHAR(64) NULL,
    `name` VARCHAR(200) NOT NULL,
    `goal` TEXT NOT NULL,
    `type` VARCHAR(40) NOT NULL,
    `status` VARCHAR(20) NOT NULL,
    `weight` DOUBLE NOT NULL,
    `sort_order` INTEGER NOT NULL,
    `evaluation_type` VARCHAR(20) NOT NULL,
    `evaluation_config` JSON NOT NULL,
    `metadata` JSON NOT NULL,
    `constraints` JSON NOT NULL,
    `measured_progress` DOUBLE NULL,
    `owner` VARCHAR(64) NULL,
    `planned_start` VARCHAR(10) NULL,
    `planned_end` VARCHAR(10) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `reopened_count` INTEGER NOT NULL DEFAULT 0,
    `completed_at` VARCHAR(32) NULL,
    `created_at` VARCHAR(32) NOT NULL,
    `updated_at` VARCHAR(32) NOT NULL,
    `deleted_at` VARCHAR(32) NULL,

    INDEX `nodes_project_parent`(`project_id`, `parent_id`, `sort_order`),
    INDEX `nodes_project_status`(`project_id`, `status`),
    INDEX `nodes_parent`(`parent_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `criteria` (
    `node_id` VARCHAR(64) NOT NULL,
    `id` VARCHAR(64) NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `required` BOOLEAN NOT NULL DEFAULT true,
    `status` VARCHAR(16) NOT NULL DEFAULT 'unknown',
    `sort_order` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`node_id`, `id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `evidence` (
    `id` VARCHAR(64) NOT NULL,
    `node_id` VARCHAR(64) NOT NULL,
    `uri` VARCHAR(1000) NOT NULL,
    `description` TEXT NOT NULL,
    `created_at` VARCHAR(32) NOT NULL,

    INDEX `evidence_node`(`node_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `evidence_criteria` (
    `evidence_id` VARCHAR(64) NOT NULL,
    `criterion_id` VARCHAR(64) NOT NULL,

    PRIMARY KEY (`evidence_id`, `criterion_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `dependencies` (
    `project_id` VARCHAR(64) NOT NULL,
    `prerequisite_id` VARCHAR(64) NOT NULL,
    `dependent_id` VARCHAR(64) NOT NULL,

    INDEX `dependencies_reverse`(`project_id`, `dependent_id`),
    PRIMARY KEY (`project_id`, `prerequisite_id`, `dependent_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `events` (
    `event_id` VARCHAR(64) NOT NULL,
    `project_id` VARCHAR(64) NOT NULL,
    `node_id` VARCHAR(64) NULL,
    `actor_id` VARCHAR(64) NOT NULL,
    `actor_type` VARCHAR(10) NOT NULL,
    `type` VARCHAR(40) NOT NULL,
    `project_revision` INTEGER NOT NULL,
    `occurred_at` VARCHAR(32) NOT NULL,
    `payload` JSON NOT NULL,
    `correlation_id` VARCHAR(64) NULL,
    `reason` TEXT NULL,

    INDEX `events_project_revision`(`project_id`, `project_revision`),
    PRIMARY KEY (`event_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `nodes` ADD CONSTRAINT `nodes_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `criteria` ADD CONSTRAINT `criteria_node_id_fkey` FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `evidence` ADD CONSTRAINT `evidence_node_id_fkey` FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `evidence_criteria` ADD CONSTRAINT `evidence_criteria_evidence_id_fkey` FOREIGN KEY (`evidence_id`) REFERENCES `evidence`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dependencies` ADD CONSTRAINT `dependencies_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dependencies` ADD CONSTRAINT `dependencies_prerequisite_id_fkey` FOREIGN KEY (`prerequisite_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dependencies` ADD CONSTRAINT `dependencies_dependent_id_fkey` FOREIGN KEY (`dependent_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `events` ADD CONSTRAINT `events_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
