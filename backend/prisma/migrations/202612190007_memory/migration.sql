-- AlterTable
ALTER TABLE `users` ADD COLUMN `memory_forget_before` DATETIME(3) NULL,
    ADD COLUMN `memory_version` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `ai_generation_tasks` ADD COLUMN `memory_valid_until` DATETIME(3) NULL,
    ADD COLUMN `memory_version` INTEGER NULL;

-- CreateTable
CREATE TABLE `user_memories` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `category` VARCHAR(40) NOT NULL,
    `content` TEXT NULL,
    `source` VARCHAR(16) NOT NULL,
    `confirmed_at` DATETIME(3) NOT NULL,
    `valid_until` DATETIME(3) NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'active',
    `version` INTEGER NOT NULL DEFAULT 1,
    `deleted_at` DATETIME(3) NULL,

    INDEX `user_memories_user_id_status_valid_until_idx`(`user_id`, `status`, `valid_until`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `memory_candidates` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `source_message_id` VARCHAR(36) NOT NULL,
    `source_version` INTEGER NOT NULL,
    `requested_session_id` VARCHAR(36) NOT NULL,
    `requested_auth_version` INTEGER NOT NULL,
    `proposal_key` VARCHAR(36) NOT NULL,
    `request_digest` CHAR(64) NOT NULL,
    `proposed_category` VARCHAR(40) NULL,
    `proposed_text` TEXT NULL,
    `proposed_until` DATETIME(3) NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `target_id` VARCHAR(36) NULL,
    `target_version` INTEGER NULL,
    `confirmed_memory_id` VARCHAR(36) NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `conflict_status` VARCHAR(24) NULL,
    `decided_at` DATETIME(3) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,

    INDEX `memory_candidates_user_id_status_idx`(`user_id`, `status`),
    UNIQUE INDEX `memory_candidates_user_id_proposal_key_key`(`user_id`, `proposal_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `memory_change_logs` (
    `id` VARCHAR(36) NOT NULL,
    `memory_id` VARCHAR(36) NOT NULL,
    `candidate_id` VARCHAR(36) NULL,
    `version` INTEGER NOT NULL,
    `operation` VARCHAR(24) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `memory_change_logs_memory_id_version_key`(`memory_id`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `user_memories` ADD CONSTRAINT `user_memories_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `memory_candidates` ADD CONSTRAINT `memory_candidates_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `memory_candidates` ADD CONSTRAINT `memory_candidates_source_message_id_fkey` FOREIGN KEY (`source_message_id`) REFERENCES `messages`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `memory_candidates` ADD CONSTRAINT `memory_candidates_target_id_fkey` FOREIGN KEY (`target_id`) REFERENCES `user_memories`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `memory_candidates` ADD CONSTRAINT `memory_candidates_confirmed_memory_id_fkey` FOREIGN KEY (`confirmed_memory_id`) REFERENCES `user_memories`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `memory_change_logs` ADD CONSTRAINT `memory_change_logs_memory_id_fkey` FOREIGN KEY (`memory_id`) REFERENCES `user_memories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `memory_change_logs` ADD CONSTRAINT `memory_change_logs_candidate_id_fkey` FOREIGN KEY (`candidate_id`) REFERENCES `memory_candidates`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
