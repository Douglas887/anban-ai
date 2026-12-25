-- DropForeignKey
ALTER TABLE `memory_candidates` DROP FOREIGN KEY `memory_candidates_source_message_id_fkey`;

-- AlterTable
ALTER TABLE `users` ADD COLUMN `feedback_forget_before` DATETIME(3) NULL,
    ADD COLUMN `feedback_version` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `ai_generation_tasks` ADD COLUMN `feedback_enabled` BOOLEAN NULL,
    ADD COLUMN `feedback_version` INTEGER NULL;

-- AlterTable
ALTER TABLE `memory_candidates` ADD COLUMN `feedback_id` VARCHAR(36) NULL,
    MODIFY `source_message_id` VARCHAR(36) NULL;

-- AlterTable
ALTER TABLE `activity_recommendations` ADD COLUMN `feedback_version` INTEGER NULL;

-- CreateTable
CREATE TABLE `user_feedback` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `recommendation_id` VARCHAR(36) NOT NULL,
    `activity_id` VARCHAR(36) NULL,
    `outcome` VARCHAR(16) NOT NULL,
    `rating` INTEGER NULL,
    `text` TEXT NULL,
    `allow_personalization` BOOLEAN NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `deleted_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `user_feedback_recommendation_id_key`(`recommendation_id`),
    INDEX `user_feedback_user_id_deleted_at_created_at_id_idx`(`user_id`, `deleted_at`, `created_at`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `feedback_tags` (
    `id` VARCHAR(64) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(80) NOT NULL,

    UNIQUE INDEX `feedback_tags_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `feedback_tag_relations` (
    `feedback_id` VARCHAR(36) NOT NULL,
    `tag_id` VARCHAR(64) NOT NULL,

    PRIMARY KEY (`feedback_id`, `tag_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `feedback_analysis` (
    `id` VARCHAR(36) NOT NULL,
    `feedback_id` VARCHAR(36) NOT NULL,
    `source_version` INTEGER NOT NULL,
    `classification` VARCHAR(24) NOT NULL,
    `followup` TEXT NULL,
    `followup_message_id` VARCHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `feedback_analysis_feedback_id_key`(`feedback_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `memory_candidates` ADD CONSTRAINT `memory_candidates_feedback_id_fkey` FOREIGN KEY (`feedback_id`) REFERENCES `user_feedback`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `memory_candidates` ADD CONSTRAINT `memory_candidates_source_message_id_fkey` FOREIGN KEY (`source_message_id`) REFERENCES `messages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_feedback` ADD CONSTRAINT `user_feedback_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_feedback` ADD CONSTRAINT `user_feedback_recommendation_id_fkey` FOREIGN KEY (`recommendation_id`) REFERENCES `activity_recommendations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_feedback` ADD CONSTRAINT `user_feedback_activity_id_fkey` FOREIGN KEY (`activity_id`) REFERENCES `user_activities`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `feedback_tag_relations` ADD CONSTRAINT `feedback_tag_relations_feedback_id_fkey` FOREIGN KEY (`feedback_id`) REFERENCES `user_feedback`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `feedback_tag_relations` ADD CONSTRAINT `feedback_tag_relations_tag_id_fkey` FOREIGN KEY (`tag_id`) REFERENCES `feedback_tags`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `feedback_analysis` ADD CONSTRAINT `feedback_analysis_feedback_id_fkey` FOREIGN KEY (`feedback_id`) REFERENCES `user_feedback`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `feedback_analysis` ADD CONSTRAINT `feedback_analysis_followup_message_id_fkey` FOREIGN KEY (`followup_message_id`) REFERENCES `messages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
INSERT INTO feedback_tags (id,code,name) VALUES ('time','time','时间安排'),('energy','energy','精力状态'),('environment','environment','环境条件'),('interest','interest','兴趣感受'),('difficulty','difficulty','难度体验'),('quality','quality','内容体验');
