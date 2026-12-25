-- AlterTable
ALTER TABLE `files` ADD COLUMN `sha256` CHAR(64) NULL;

-- CreateTable
CREATE TABLE `conversations` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `main_owner_id` VARCHAR(36) NULL,
    `title` VARCHAR(128) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `content_epoch` INTEGER NOT NULL DEFAULT 1,
    `next_seq` INTEGER NOT NULL DEFAULT 1,
    `deleted_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `conversations_main_owner_id_key`(`main_owner_id`),
    INDEX `conversations_user_id_updated_at_id_idx`(`user_id`, `updated_at`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `messages` (
    `id` VARCHAR(36) NOT NULL,
    `conversation_id` VARCHAR(36) NOT NULL,
    `seq` INTEGER NOT NULL,
    `sender` VARCHAR(16) NOT NULL,
    `kind` VARCHAR(32) NOT NULL DEFAULT 'text',
    `body` MEDIUMTEXT NULL,
    `status` VARCHAR(16) NOT NULL,
    `request_key` VARCHAR(64) NOT NULL,
    `parent_message_id` VARCHAR(36) NULL,
    `version_no` INTEGER NULL,
    `is_selected` BOOLEAN NOT NULL DEFAULT false,
    `selected_parent_id` VARCHAR(36) NULL,
    `generation_task_id` VARCHAR(36) NULL,
    `blocks` JSON NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `deleted_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `messages_selected_parent_id_key`(`selected_parent_id`),
    UNIQUE INDEX `messages_generation_task_id_key`(`generation_task_id`),
    UNIQUE INDEX `messages_conversation_id_seq_key`(`conversation_id`, `seq`),
    UNIQUE INDEX `messages_conversation_id_request_key_key`(`conversation_id`, `request_key`),
    UNIQUE INDEX `messages_parent_message_id_version_no_key`(`parent_message_id`, `version_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `message_attachments` (
    `message_id` VARCHAR(36) NOT NULL,
    `file_id` VARCHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,

    INDEX `message_attachments_file_id_idx`(`file_id`),
    UNIQUE INDEX `message_attachments_message_id_position_key`(`message_id`, `position`),
    PRIMARY KEY (`message_id`, `file_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `message_actions` (
    `id` VARCHAR(36) NOT NULL,
    `message_id` VARCHAR(36) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `payload` JSON NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `expires_at` DATETIME(3) NULL,
    `executed_at` DATETIME(3) NULL,
    `action_key` VARCHAR(64) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `preview_id` VARCHAR(64) NULL,

    UNIQUE INDEX `message_actions_action_key_key`(`action_key`),
    INDEX `message_actions_message_id_status_idx`(`message_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `conversation_summaries` (
    `id` VARCHAR(36) NOT NULL,
    `conversation_id` VARCHAR(36) NOT NULL,
    `from_seq` INTEGER NOT NULL,
    `to_seq` INTEGER NOT NULL,
    `summary` TEXT NOT NULL,

    UNIQUE INDEX `conversation_summaries_conversation_id_from_seq_to_seq_key`(`conversation_id`, `from_seq`, `to_seq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ai_generation_tasks` (
    `id` VARCHAR(36) NOT NULL,
    `conversation_id` VARCHAR(36) NOT NULL,
    `input_message_id` VARCHAR(36) NOT NULL,
    `input_version` INTEGER NOT NULL,
    `conversation_epoch` INTEGER NOT NULL,
    `requested_session_id` VARCHAR(36) NOT NULL,
    `requested_auth_version` INTEGER NOT NULL,
    `state` VARCHAR(20) NOT NULL DEFAULT 'queued',
    `attempt` INTEGER NOT NULL DEFAULT 0,
    `last_event_id` INTEGER NOT NULL DEFAULT 0,
    `lease_until` DATETIME(3) NULL,
    `finished_at` DATETIME(3) NULL,
    `error_code` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ai_generation_tasks_conversation_id_state_created_at_id_idx`(`conversation_id`, `state`, `created_at`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `generation_events` (
    `task_id` VARCHAR(36) NOT NULL,
    `seq` INTEGER NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `payload` JSON NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,

    INDEX `generation_events_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`task_id`, `seq`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `file_references` (
    `id` VARCHAR(36) NOT NULL,
    `file_id` VARCHAR(36) NOT NULL,
    `owner_type` VARCHAR(32) NOT NULL,
    `owner_id` VARCHAR(36) NOT NULL,
    `purpose` VARCHAR(32) NOT NULL,

    INDEX `file_references_owner_type_owner_id_idx`(`owner_type`, `owner_id`),
    UNIQUE INDEX `file_references_file_id_owner_type_owner_id_purpose_key`(`file_id`, `owner_type`, `owner_id`, `purpose`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_main_owner_id_fkey` FOREIGN KEY (`main_owner_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `messages` ADD CONSTRAINT `messages_conversation_id_fkey` FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `messages` ADD CONSTRAINT `messages_parent_message_id_fkey` FOREIGN KEY (`parent_message_id`) REFERENCES `messages`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE `messages` ADD CONSTRAINT `messages_generation_task_id_fkey` FOREIGN KEY (`generation_task_id`) REFERENCES `ai_generation_tasks`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE `message_attachments` ADD CONSTRAINT `message_attachments_message_id_fkey` FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_attachments` ADD CONSTRAINT `message_attachments_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `files`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_actions` ADD CONSTRAINT `message_actions_message_id_fkey` FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `conversation_summaries` ADD CONSTRAINT `conversation_summaries_conversation_id_fkey` FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_generation_tasks` ADD CONSTRAINT `ai_generation_tasks_conversation_id_fkey` FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ai_generation_tasks` ADD CONSTRAINT `ai_generation_tasks_input_message_id_fkey` FOREIGN KEY (`input_message_id`) REFERENCES `messages`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE `generation_events` ADD CONSTRAINT `generation_events_task_id_fkey` FOREIGN KEY (`task_id`) REFERENCES `ai_generation_tasks`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `file_references` ADD CONSTRAINT `file_references_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `files`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
