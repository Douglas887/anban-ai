-- CreateTable
CREATE TABLE `external_authorizations` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `provider` VARCHAR(32) NOT NULL DEFAULT 'huawei',
    `status` VARCHAR(20) NOT NULL DEFAULT 'none',
    `scopes` JSON NOT NULL,
    `generation` INTEGER NOT NULL DEFAULT 0,
    `flow_version` INTEGER NOT NULL DEFAULT 0,
    `last_synced_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `cleanup_job_id` VARCHAR(36) NULL,
    `cleanup_status` VARCHAR(20) NULL,
    `cleanup_mode` VARCHAR(8) NULL,
    `cleanup_generation` INTEGER NULL,
    `cleanup_error` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `external_authorizations_cleanup_job_id_key`(`cleanup_job_id`),
    UNIQUE INDEX `external_authorizations_user_id_provider_key`(`user_id`, `provider`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `authorization_credentials` (
    `authorization_id` VARCHAR(36) NOT NULL,
    `access_cipher` TEXT NOT NULL,
    `refresh_cipher` TEXT NULL,
    `key_ref` VARCHAR(128) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`authorization_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `authorization_cleanup_tasks` (
    `id` VARCHAR(36) NOT NULL,
    `authorization_id` VARCHAR(36) NOT NULL,
    `generation` INTEGER NOT NULL,
    `mode` VARCHAR(8) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'queued',
    `error_code` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `authorization_cleanup_tasks_status_updated_at_idx`(`status`, `updated_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `health_sync_batches` (
    `id` VARCHAR(36) NOT NULL,
    `authorization_id` VARCHAR(36) NOT NULL,
    `generation` INTEGER NOT NULL,
    `trigger_type` VARCHAR(20) NOT NULL,
    `phase` VARCHAR(20) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'queued',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `health_sync_batches_authorization_id_created_at_idx`(`authorization_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `health_sync_tasks` (
    `id` VARCHAR(36) NOT NULL,
    `batch_id` VARCHAR(36) NOT NULL,
    `metric` VARCHAR(24) NOT NULL,
    `phase` VARCHAR(20) NOT NULL,
    `range_start` DATETIME(3) NOT NULL,
    `range_end` DATETIME(3) NOT NULL,
    `state` VARCHAR(20) NOT NULL DEFAULT 'queued',
    `cursor_value` TEXT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `error_code` INTEGER NULL,
    `covered_from` DATETIME(3) NULL,
    `covered_to` DATETIME(3) NULL,
    `last_success_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `health_sync_tasks_state_updated_at_idx`(`state`, `updated_at`),
    UNIQUE INDEX `health_sync_tasks_batch_id_metric_phase_key`(`batch_id`, `metric`, `phase`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `health_sync_logs` (
    `id` VARCHAR(36) NOT NULL,
    `task_id` VARCHAR(36) NOT NULL,
    `attempt` INTEGER NOT NULL,
    `status` VARCHAR(20) NOT NULL,
    `received` INTEGER NOT NULL DEFAULT 0,
    `applied` INTEGER NOT NULL DEFAULT 0,
    `error_code` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finished_at` DATETIME(3) NULL,

    UNIQUE INDEX `health_sync_logs_task_id_attempt_key`(`task_id`, `attempt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `external_authorizations` ADD CONSTRAINT `external_authorizations_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `authorization_credentials` ADD CONSTRAINT `authorization_credentials_authorization_id_fkey` FOREIGN KEY (`authorization_id`) REFERENCES `external_authorizations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `authorization_cleanup_tasks` ADD CONSTRAINT `authorization_cleanup_tasks_authorization_id_fkey` FOREIGN KEY (`authorization_id`) REFERENCES `external_authorizations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `health_sync_batches` ADD CONSTRAINT `health_sync_batches_authorization_id_fkey` FOREIGN KEY (`authorization_id`) REFERENCES `external_authorizations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `health_sync_tasks` ADD CONSTRAINT `health_sync_tasks_batch_id_fkey` FOREIGN KEY (`batch_id`) REFERENCES `health_sync_batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `health_sync_logs` ADD CONSTRAINT `health_sync_logs_task_id_fkey` FOREIGN KEY (`task_id`) REFERENCES `health_sync_tasks`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
