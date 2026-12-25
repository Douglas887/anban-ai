-- CreateTable
CREATE TABLE `semesters` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `starts_on` DATE NOT NULL,
    `weeks` INTEGER NOT NULL,
    `timezone` VARCHAR(64) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `semesters_user_id_starts_on_key`(`user_id`, `starts_on`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `class_time_slots` (
    `id` VARCHAR(36) NOT NULL,
    `semester_id` VARCHAR(36) NOT NULL,
    `slot_no` INTEGER NOT NULL,
    `starts_at` CHAR(5) NOT NULL,
    `ends_at` CHAR(5) NOT NULL,

    UNIQUE INDEX `class_time_slots_semester_id_slot_no_key`(`semester_id`, `slot_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `courses` (
    `id` VARCHAR(36) NOT NULL,
    `semester_id` VARCHAR(36) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `teacher` VARCHAR(64) NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `courses_semester_id_name_idx`(`semester_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `course_schedules` (
    `id` VARCHAR(36) NOT NULL,
    `course_id` VARCHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,
    `active_position` INTEGER NULL,
    `weekday` INTEGER NOT NULL,
    `first_slot_id` VARCHAR(36) NOT NULL,
    `last_slot_id` VARCHAR(36) NOT NULL,
    `weeks` JSON NOT NULL,
    `location` VARCHAR(128) NULL,
    `archived_at` DATETIME(3) NULL,

    UNIQUE INDEX `course_schedules_course_id_active_position_key`(`course_id`, `active_position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_exceptions` (
    `id` VARCHAR(36) NOT NULL,
    `schedule_id` VARCHAR(36) NOT NULL,
    `occurrence_key` VARCHAR(100) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `original_day` DATE NULL,
    `starts_at` DATETIME(3) NULL,
    `ends_at` DATETIME(3) NULL,
    `location` VARCHAR(128) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `schedule_exceptions_schedule_id_occurrence_key_key`(`schedule_id`, `occurrence_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `personal_events` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `title` VARCHAR(150) NOT NULL,
    `starts_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NOT NULL,
    `timezone` VARCHAR(64) NOT NULL,
    `recurrence` JSON NULL,
    `reminder_min` INTEGER NULL,
    `mute_care` BOOLEAN NOT NULL,
    `location` VARCHAR(128) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `reminder_generation` INTEGER NOT NULL DEFAULT 1,
    `active_from` DATE NULL,
    `active_until` DATE NULL,
    `parent_event_id` VARCHAR(36) NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `personal_events_user_id_starts_at_idx`(`user_id`, `starts_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `personal_event_exceptions` (
    `id` VARCHAR(36) NOT NULL,
    `event_id` VARCHAR(36) NOT NULL,
    `occurrence_date` DATE NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `overrides` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `personal_event_exceptions_event_id_occurrence_date_key`(`event_id`, `occurrence_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `timetable_import_tasks` (
    `id` VARCHAR(36) NOT NULL,
    `semester_id` VARCHAR(36) NOT NULL,
    `base_version` INTEGER NOT NULL,
    `requested_auth_version` INTEGER NOT NULL,
    `requested_session_id` VARCHAR(36) NOT NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'queued',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `error_code` INTEGER NULL,
    `snapshot` JSON NULL,
    `draft` JSON NULL,
    `issues` JSON NULL,
    `diff` JSON NULL,
    `mode` VARCHAR(16) NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `timetable_import_tasks_semester_id_status_idx`(`semester_id`, `status`),
    INDEX `timetable_import_tasks_status_expires_at_idx`(`status`, `expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `timetable_import_files` (
    `task_id` VARCHAR(36) NOT NULL,
    `file_id` VARCHAR(36) NOT NULL,

    INDEX `timetable_import_files_file_id_idx`(`file_id`),
    PRIMARY KEY (`task_id`, `file_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_change_logs` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `resource_kind` VARCHAR(24) NOT NULL,
    `resource_id` VARCHAR(36) NOT NULL,
    `action` VARCHAR(32) NOT NULL,
    `version_before` INTEGER NULL,
    `version_after` INTEGER NOT NULL,
    `snapshot_before` JSON NULL,
    `snapshot_after` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `schedule_change_logs_user_id_created_at_id_idx`(`user_id`, `created_at`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `semesters` ADD CONSTRAINT `semesters_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `class_time_slots` ADD CONSTRAINT `class_time_slots_semester_id_fkey` FOREIGN KEY (`semester_id`) REFERENCES `semesters`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `courses` ADD CONSTRAINT `courses_semester_id_fkey` FOREIGN KEY (`semester_id`) REFERENCES `semesters`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `course_schedules` ADD CONSTRAINT `course_schedules_course_id_fkey` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `course_schedules` ADD CONSTRAINT `course_schedules_first_slot_id_fkey` FOREIGN KEY (`first_slot_id`) REFERENCES `class_time_slots`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `course_schedules` ADD CONSTRAINT `course_schedules_last_slot_id_fkey` FOREIGN KEY (`last_slot_id`) REFERENCES `class_time_slots`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_exceptions` ADD CONSTRAINT `schedule_exceptions_schedule_id_fkey` FOREIGN KEY (`schedule_id`) REFERENCES `course_schedules`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `personal_events` ADD CONSTRAINT `personal_events_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `personal_event_exceptions` ADD CONSTRAINT `personal_event_exceptions_event_id_fkey` FOREIGN KEY (`event_id`) REFERENCES `personal_events`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `timetable_import_tasks` ADD CONSTRAINT `timetable_import_tasks_semester_id_fkey` FOREIGN KEY (`semester_id`) REFERENCES `semesters`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `timetable_import_files` ADD CONSTRAINT `timetable_import_files_task_id_fkey` FOREIGN KEY (`task_id`) REFERENCES `timetable_import_tasks`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `timetable_import_files` ADD CONSTRAINT `timetable_import_files_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `files`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_change_logs` ADD CONSTRAINT `schedule_change_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
