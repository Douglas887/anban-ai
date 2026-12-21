-- CreateTable
CREATE TABLE `activity_categories` (
    `id` VARCHAR(64) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(80) NOT NULL,

    UNIQUE INDEX `activity_categories_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `activity_templates` (
    `id` VARCHAR(64) NOT NULL,
    `category_id` VARCHAR(64) NOT NULL,
    `title` VARCHAR(128) NOT NULL,
    `instructions` TEXT NOT NULL,
    `duration_min` INTEGER NOT NULL,
    `constraints` JSON NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `catalog_version` INTEGER NOT NULL DEFAULT 1,

    INDEX `activity_templates_category_id_enabled_idx`(`category_id`, `enabled`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `activity_recommendations` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `template_id` VARCHAR(64) NULL,
    `message_id` VARCHAR(36) NULL,
    `category_id` VARCHAR(64) NOT NULL,
    `title` VARCHAR(128) NOT NULL,
    `instructions` TEXT NOT NULL,
    `rationale` TEXT NOT NULL,
    `duration_min` INTEGER NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'recommended',
    `expires_at` DATETIME(3) NOT NULL,
    `direction` VARCHAR(24) NOT NULL,
    `snapshot` JSON NOT NULL,
    `catalog_version` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `activity_recommendations_user_id_status_created_at_idx`(`user_id`, `status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_activities` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `recommendation_id` VARCHAR(36) NOT NULL,
    `planned_min` INTEGER NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'accepted',
    `started_at` DATETIME(3) NULL,
    `ended_at` DATETIME(3) NULL,
    `elapsed_sec` INTEGER NOT NULL DEFAULT 0,
    `elapsed_ms` BIGINT NOT NULL DEFAULT 0,
    `segment_started_at` DATETIME(3) NULL,
    `paused_at` DATETIME(3) NULL,
    `total_paused_seconds` INTEGER NOT NULL DEFAULT 0,
    `version` INTEGER NOT NULL DEFAULT 1,
    `planned_event_id` VARCHAR(36) NULL,
    `running_owner_id` VARCHAR(36) NULL,
    `snapshot` JSON NOT NULL,
    `catalog_version` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `user_activities_recommendation_id_key`(`recommendation_id`),
    UNIQUE INDEX `user_activities_planned_event_id_key`(`planned_event_id`),
    UNIQUE INDEX `user_activities_running_owner_id_key`(`running_owner_id`),
    INDEX `user_activities_user_id_status_created_at_idx`(`user_id`, `status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `activity_status_logs` (
    `id` VARCHAR(36) NOT NULL,
    `activity_id` VARCHAR(36) NOT NULL,
    `seq` INTEGER NOT NULL,
    `from_status` VARCHAR(20) NULL,
    `to_status` VARCHAR(20) NOT NULL,
    `created_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `activity_status_logs_activity_id_seq_key`(`activity_id`, `seq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `activity_checkins` (
    `id` VARCHAR(36) NOT NULL,
    `activity_id` VARCHAR(36) NOT NULL,
    `confirmed_at` DATETIME(3) NOT NULL,
    `note` TEXT NULL,

    UNIQUE INDEX `activity_checkins_activity_id_key`(`activity_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `activity_health_links` (
    `id` VARCHAR(36) NOT NULL,
    `activity_id` VARCHAR(36) NOT NULL,
    `source_id` VARCHAR(36) NOT NULL,
    `metric` VARCHAR(24) NOT NULL,
    `range_start` DATETIME(3) NOT NULL,
    `range_end` DATETIME(3) NOT NULL,

    UNIQUE INDEX `activity_health_links_activity_id_source_id_metric_range_sta_key`(`activity_id`, `source_id`, `metric`, `range_start`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `achievements` (
    `id` VARCHAR(64) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `rule` JSON NOT NULL,

    UNIQUE INDEX `achievements_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_achievements` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `achievement_id` VARCHAR(64) NOT NULL,
    `awarded_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `user_achievements_user_id_achievement_id_key`(`user_id`, `achievement_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `activity_favorites` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `recommendation_id` VARCHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `activity_favorites_user_id_recommendation_id_key`(`user_id`, `recommendation_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `activity_templates` ADD CONSTRAINT `activity_templates_category_id_fkey` FOREIGN KEY (`category_id`) REFERENCES `activity_categories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_recommendations` ADD CONSTRAINT `activity_recommendations_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_recommendations` ADD CONSTRAINT `activity_recommendations_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `activity_templates`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_recommendations` ADD CONSTRAINT `activity_recommendations_message_id_fkey` FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_recommendations` ADD CONSTRAINT `activity_recommendations_category_id_fkey` FOREIGN KEY (`category_id`) REFERENCES `activity_categories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_activities` ADD CONSTRAINT `user_activities_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_activities` ADD CONSTRAINT `user_activities_running_owner_id_fkey` FOREIGN KEY (`running_owner_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_activities` ADD CONSTRAINT `user_activities_recommendation_id_fkey` FOREIGN KEY (`recommendation_id`) REFERENCES `activity_recommendations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_activities` ADD CONSTRAINT `user_activities_planned_event_id_fkey` FOREIGN KEY (`planned_event_id`) REFERENCES `personal_events`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_status_logs` ADD CONSTRAINT `activity_status_logs_activity_id_fkey` FOREIGN KEY (`activity_id`) REFERENCES `user_activities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_checkins` ADD CONSTRAINT `activity_checkins_activity_id_fkey` FOREIGN KEY (`activity_id`) REFERENCES `user_activities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_health_links` ADD CONSTRAINT `activity_health_links_activity_id_fkey` FOREIGN KEY (`activity_id`) REFERENCES `user_activities`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_health_links` ADD CONSTRAINT `activity_health_links_source_id_fkey` FOREIGN KEY (`source_id`) REFERENCES `health_data_sources`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_achievements` ADD CONSTRAINT `user_achievements_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_achievements` ADD CONSTRAINT `user_achievements_achievement_id_fkey` FOREIGN KEY (`achievement_id`) REFERENCES `achievements`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_favorites` ADD CONSTRAINT `activity_favorites_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `activity_favorites` ADD CONSTRAINT `activity_favorites_recommendation_id_fkey` FOREIGN KEY (`recommendation_id`) REFERENCES `activity_recommendations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- Versioned reference catalog only; no user or activity fixtures.
INSERT INTO activity_categories(id,code,name) VALUES ('photography','photography','摄影');
INSERT INTO activity_templates(id,category_id,title,instructions,duration_min,constraints,enabled,catalog_version) VALUES ('ref_photography_v1','photography','观察光影','观察身边物品的光影，可自行拍照记录。',5,'{"location": "indoor", "intensity": "low", "social_mode": "solo", "energy_level": "any", "materials": []}',true,1);
INSERT INTO activity_categories(id,code,name) VALUES ('music','music','音乐');
INSERT INTO activity_templates(id,category_id,title,instructions,duration_min,constraints,enabled,catalog_version) VALUES ('ref_music_v1','music','听一段音乐','选择一首自己喜欢的音乐，安静听完。',5,'{"location": "indoor", "intensity": "low", "social_mode": "solo", "energy_level": "any", "materials": []}',true,1);
INSERT INTO activity_categories(id,code,name) VALUES ('reading','reading','阅读');
INSERT INTO activity_templates(id,category_id,title,instructions,duration_min,constraints,enabled,catalog_version) VALUES ('ref_reading_v1','reading','阅读几页','选择手边读物，自主阅读几页。',5,'{"location": "indoor", "intensity": "low", "social_mode": "solo", "energy_level": "any", "materials": []}',true,1);
INSERT INTO activity_categories(id,code,name) VALUES ('creative','creative','创作');
INSERT INTO activity_templates(id,category_id,title,instructions,duration_min,constraints,enabled,catalog_version) VALUES ('ref_creative_v1','creative','自由涂画','用纸笔或已有工具画一些线条。',5,'{"location": "indoor", "intensity": "low", "social_mode": "solo", "energy_level": "any", "materials": []}',true,1);
INSERT INTO achievements(id,code,name,rule) VALUES ('first_completion','first_completion','首次完成','{"completed":1}');
