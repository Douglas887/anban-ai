-- AlterTable
ALTER TABLE `users` ADD COLUMN `profile_version` INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE `ai_tool_grants` (
    `id` VARCHAR(36) NOT NULL,
    `task_id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `attempt` INTEGER NOT NULL,
    `tools` JSON NOT NULL,
    `metrics` JSON NOT NULL,
    `start_date` VARCHAR(10) NULL,
    `end_date` VARCHAR(10) NULL,
    `allow_details` BOOLEAN NOT NULL DEFAULT false,
    `memory_ids` JSON NOT NULL,
    `authorization_id` VARCHAR(36) NULL,
    `authorization_generation` INTEGER NULL,
    `authorization_scopes_digest` CHAR(64) NULL,
    `scope_digest` CHAR(64) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `revoked_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ai_tool_grants_user_id_revoked_at_idx`(`user_id`, `revoked_at`),
    UNIQUE INDEX `ai_tool_grants_task_id_attempt_key`(`task_id`, `attempt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ai_tool_calls` (
    `id` VARCHAR(36) NOT NULL,
    `grant_id` VARCHAR(36) NOT NULL,
    `call_id` VARCHAR(128) NOT NULL,
    `tool_name` VARCHAR(64) NOT NULL,
    `input_digest` CHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ai_tool_calls_grant_id_call_id_key`(`grant_id`, `call_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ai_tool_previews` (
    `id` VARCHAR(36) NOT NULL,
    `grant_id` VARCHAR(36) NOT NULL,
    `call_id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `operation` VARCHAR(64) NOT NULL,
    `arguments` JSON NOT NULL,
    `input_digest` CHAR(64) NOT NULL,
    `changes` JSON NOT NULL,
    `conflicts` JSON NOT NULL,
    `target_snapshot` JSON NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `expires_at` DATETIME(3) NOT NULL,
    `action_id` VARCHAR(36) NULL,
    `action_version` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `executed_at` DATETIME(3) NULL,

    UNIQUE INDEX `ai_tool_previews_call_id_key`(`call_id`),
    UNIQUE INDEX `ai_tool_previews_action_id_key`(`action_id`),
    INDEX `ai_tool_previews_user_id_status_expires_at_idx`(`user_id`, `status`, `expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ai_tool_grants` ADD CONSTRAINT `ai_tool_grants_task_id_fkey` FOREIGN KEY (`task_id`) REFERENCES `ai_generation_tasks`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_tool_grants` ADD CONSTRAINT `ai_tool_grants_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_tool_calls` ADD CONSTRAINT `ai_tool_calls_grant_id_fkey` FOREIGN KEY (`grant_id`) REFERENCES `ai_tool_grants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_tool_previews` ADD CONSTRAINT `ai_tool_previews_grant_id_fkey` FOREIGN KEY (`grant_id`) REFERENCES `ai_tool_grants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_tool_previews` ADD CONSTRAINT `ai_tool_previews_call_id_fkey` FOREIGN KEY (`call_id`) REFERENCES `ai_tool_calls`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_tool_previews` ADD CONSTRAINT `ai_tool_previews_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_tool_previews` ADD CONSTRAINT `ai_tool_previews_action_id_fkey` FOREIGN KEY (`action_id`) REFERENCES `message_actions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
