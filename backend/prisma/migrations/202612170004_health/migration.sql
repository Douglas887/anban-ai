-- AlterTable
ALTER TABLE `idempotency_records` ADD COLUMN `resource_id` VARCHAR(36) NULL,
    ADD COLUMN `resource_kind` VARCHAR(24) NULL;

-- CreateTable
CREATE TABLE `health_data_sources` (
    `id` VARCHAR(36) NOT NULL,
    `authorization_id` VARCHAR(36) NOT NULL,
    `source_key` VARCHAR(64) NOT NULL,
    `device_label` VARCHAR(96) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `health_data_sources_authorization_id_source_key_key`(`authorization_id`, `source_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sleep_records` (
    `id` VARCHAR(36) NOT NULL,
    `source_id` VARCHAR(36) NOT NULL,
    `record_key` VARCHAR(64) NOT NULL,
    `upstream_id` VARCHAR(160) NULL,
    `measured_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NULL,
    `source_offset_min` INTEGER NULL,
    `synced_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `generation` INTEGER NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `current_correction_id` VARCHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `duration_sec` INTEGER NOT NULL,
    `stages` JSON NULL,

    INDEX `sleep_records_source_id_measured_at_idx`(`source_id`, `measured_at`),
    INDEX `sleep_records_ends_at_source_id_idx`(`ends_at`, `source_id`),
    UNIQUE INDEX `sleep_records_source_id_record_key_key`(`source_id`, `record_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `heart_rate_records` (
    `id` VARCHAR(36) NOT NULL,
    `source_id` VARCHAR(36) NOT NULL,
    `record_key` VARCHAR(64) NOT NULL,
    `upstream_id` VARCHAR(160) NULL,
    `measured_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NULL,
    `source_offset_min` INTEGER NULL,
    `synced_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `generation` INTEGER NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `current_correction_id` VARCHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `bpm` INTEGER NOT NULL,

    INDEX `heart_rate_records_source_id_measured_at_idx`(`source_id`, `measured_at`),
    UNIQUE INDEX `heart_rate_records_source_id_record_key_key`(`source_id`, `record_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `step_records` (
    `id` VARCHAR(36) NOT NULL,
    `source_id` VARCHAR(36) NOT NULL,
    `record_key` VARCHAR(64) NOT NULL,
    `upstream_id` VARCHAR(160) NULL,
    `measured_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NULL,
    `source_offset_min` INTEGER NULL,
    `synced_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `generation` INTEGER NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `current_correction_id` VARCHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `steps` INTEGER NOT NULL,

    INDEX `step_records_source_id_measured_at_idx`(`source_id`, `measured_at`),
    UNIQUE INDEX `step_records_source_id_record_key_key`(`source_id`, `record_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `activity_records` (
    `id` VARCHAR(36) NOT NULL,
    `source_id` VARCHAR(36) NOT NULL,
    `record_key` VARCHAR(64) NOT NULL,
    `upstream_id` VARCHAR(160) NULL,
    `measured_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NULL,
    `source_offset_min` INTEGER NULL,
    `synced_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `generation` INTEGER NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `current_correction_id` VARCHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `activity_type` VARCHAR(48) NOT NULL,
    `distance_m` DECIMAL(16, 4) NULL,
    `duration_sec` INTEGER NULL,

    INDEX `activity_records_source_id_measured_at_idx`(`source_id`, `measured_at`),
    UNIQUE INDEX `activity_records_source_id_record_key_key`(`source_id`, `record_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `health_daily_summaries` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `local_day` DATE NOT NULL,
    `timezone` VARCHAR(64) NOT NULL,
    `metric` VARCHAR(24) NOT NULL,
    `unit` VARCHAR(16) NOT NULL,
    `value` DECIMAL(16, 4) NULL,
    `stats` JSON NULL,
    `sample_count` INTEGER NOT NULL DEFAULT 0,
    `coverage` VARCHAR(20) NOT NULL DEFAULT 'missing',
    `revision` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `health_daily_summaries_user_id_metric_local_day_key`(`user_id`, `metric`, `local_day`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `health_baselines` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `metric` VARCHAR(24) NOT NULL,
    `as_of_day` DATE NOT NULL,
    `window_days` INTEGER NOT NULL,
    `cutoff_min` INTEGER NOT NULL DEFAULT 1440,
    `mean_value` DECIMAL(16, 4) NULL,
    `valid_days` INTEGER NOT NULL DEFAULT 0,
    `change_label` VARCHAR(32) NOT NULL DEFAULT 'insufficient_data',
    `computed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `health_baselines_user_id_metric_as_of_day_window_days_cutoff_key`(`user_id`, `metric`, `as_of_day`, `window_days`, `cutoff_min`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `health_record_corrections` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `source_id` VARCHAR(36) NOT NULL,
    `metric` VARCHAR(24) NOT NULL,
    `record_id` VARCHAR(36) NOT NULL,
    `generation` INTEGER NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `value` DECIMAL(16, 4) NULL,
    `note` TEXT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `record_version` INTEGER NOT NULL,
    `is_current` BOOLEAN NOT NULL DEFAULT true,
    `revoked_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `health_record_corrections_source_id_metric_record_id_idx`(`source_id`, `metric`, `record_id`),
    INDEX `health_record_corrections_source_id_generation_idx`(`source_id`, `generation`),
    INDEX `health_record_corrections_user_id_created_at_id_idx`(`user_id`, `created_at`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `manual_health_records` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `duration_minutes` INTEGER NULL,
    `description` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `manual_health_records_user_id_at_id_idx`(`user_id`, `at`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `idempotency_records_user_id_resource_kind_resource_id_idx` ON `idempotency_records`(`user_id`, `resource_kind`, `resource_id`);

-- AddForeignKey
ALTER TABLE `health_data_sources` ADD CONSTRAINT `health_data_sources_authorization_id_fkey` FOREIGN KEY (`authorization_id`) REFERENCES `external_authorizations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sleep_records` ADD CONSTRAINT `sleep_records_source_id_fkey` FOREIGN KEY (`source_id`) REFERENCES `health_data_sources`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `heart_rate_records` ADD CONSTRAINT `heart_rate_records_source_id_fkey` FOREIGN KEY (`source_id`) REFERENCES `health_data_sources`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `step_records` ADD CONSTRAINT `step_records_source_id_fkey` FOREIGN KEY (`source_id`) REFERENCES `health_data_sources`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_records` ADD CONSTRAINT `activity_records_source_id_fkey` FOREIGN KEY (`source_id`) REFERENCES `health_data_sources`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `health_daily_summaries` ADD CONSTRAINT `health_daily_summaries_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `health_baselines` ADD CONSTRAINT `health_baselines_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `health_record_corrections` ADD CONSTRAINT `health_record_corrections_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `health_record_corrections` ADD CONSTRAINT `health_record_corrections_source_id_fkey` FOREIGN KEY (`source_id`) REFERENCES `health_data_sources`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `manual_health_records` ADD CONSTRAINT `manual_health_records_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
