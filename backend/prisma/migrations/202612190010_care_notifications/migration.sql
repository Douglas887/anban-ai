-- AlterTable
ALTER TABLE `user_settings` ADD COLUMN `care_version` INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE `messages` ADD COLUMN `read_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `ai_generation_tasks` ADD COLUMN `care_refs` JSON NULL;

-- CreateTable
CREATE TABLE `care_rules` (
    `id` VARCHAR(36) NOT NULL,
    `code` VARCHAR(48) NOT NULL,
    `trigger_kind` VARCHAR(32) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `conditions` JSON NOT NULL,

    UNIQUE INDEX `care_rules_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `care_tasks` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `rule_id` VARCHAR(36) NOT NULL,
    `event_key` VARCHAR(64) NOT NULL,
    `due_at` DATETIME(3) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'queued',
    `actor` JSON NOT NULL,
    `proof` JSON NULL,
    `source` JSON NOT NULL,
    `care_version` INTEGER NOT NULL,
    `lease_until` DATETIME(3) NULL,
    `lease_key` VARCHAR(36) NULL,
    `delivered_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `care_tasks_status_due_at_idx`(`status`, `due_at`),
    UNIQUE INDEX `care_tasks_user_id_rule_id_event_key_key`(`user_id`, `rule_id`, `event_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `care_decision_logs` (
    `id` VARCHAR(36) NOT NULL,
    `task_id` VARCHAR(36) NOT NULL,
    `seq` INTEGER NOT NULL,
    `stage` VARCHAR(24) NOT NULL,
    `decision` VARCHAR(16) NOT NULL,
    `reason_code` VARCHAR(48) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `care_decision_logs_task_id_seq_key`(`task_id`, `seq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notifications` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `care_task_id` VARCHAR(36) NULL,
    `message_id` VARCHAR(36) NULL,
    `event_key` VARCHAR(64) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `title` VARCHAR(128) NOT NULL,
    `body` TEXT NOT NULL,
    `source` JSON NULL,
    `read_at` DATETIME(3) NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `notifications_care_task_id_key`(`care_task_id`),
    INDEX `notifications_user_id_read_at_created_at_idx`(`user_id`, `read_at`, `created_at`),
    INDEX `notifications_message_id_idx`(`message_id`),
    UNIQUE INDEX `notifications_user_id_event_key_key`(`user_id`, `event_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `push_devices` (
    `id` VARCHAR(36) NOT NULL,
    `device_id` VARCHAR(36) NOT NULL,
    `session_id` VARCHAR(36) NOT NULL,
    `channel` VARCHAR(32) NOT NULL,
    `token_cipher` BLOB NOT NULL,
    `generation` INTEGER NOT NULL DEFAULT 1,
    `revoked_at` DATETIME(3) NULL,

    INDEX `push_devices_device_id_revoked_at_idx`(`device_id`, `revoked_at`),
    UNIQUE INDEX `push_devices_session_id_channel_key`(`session_id`, `channel`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_deliveries` (
    `lease_until` DATETIME(3) NULL,
    `id` VARCHAR(36) NOT NULL,
    `notification_id` VARCHAR(36) NOT NULL,
    `push_device_id` VARCHAR(36) NOT NULL,
    `generation` INTEGER NOT NULL,
    `attempt` INTEGER NOT NULL,
    `status` VARCHAR(20) NOT NULL,
    `error_code` VARCHAR(48) NULL,
    `sent_at` DATETIME(3) NULL,

    INDEX `notification_deliveries_push_device_id_idx`(`push_device_id`),
    UNIQUE INDEX `notification_deliveries_notification_id_push_device_id_attem_key`(`notification_id`, `push_device_id`, `attempt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `care_tasks` ADD CONSTRAINT `care_tasks_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `care_tasks` ADD CONSTRAINT `care_tasks_rule_id_fkey` FOREIGN KEY (`rule_id`) REFERENCES `care_rules`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `care_decision_logs` ADD CONSTRAINT `care_decision_logs_task_id_fkey` FOREIGN KEY (`task_id`) REFERENCES `care_tasks`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_care_task_id_fkey` FOREIGN KEY (`care_task_id`) REFERENCES `care_tasks`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_message_id_fkey` FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `push_devices` ADD CONSTRAINT `push_devices_device_id_fkey` FOREIGN KEY (`device_id`) REFERENCES `user_devices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `push_devices` ADD CONSTRAINT `push_devices_session_id_fkey` FOREIGN KEY (`session_id`) REFERENCES `user_sessions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notification_deliveries` ADD CONSTRAINT `notification_deliveries_notification_id_fkey` FOREIGN KEY (`notification_id`) REFERENCES `notifications`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notification_deliveries` ADD CONSTRAINT `notification_deliveries_push_device_id_fkey` FOREIGN KEY (`push_device_id`) REFERENCES `push_devices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
