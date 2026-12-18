pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "Anban"

include(":app")

listOf("common", "designsystem", "model", "network", "database", "datastore", "data", "testing")
    .forEach { include(":core:$it") }

listOf(
        "auth",
        "onboarding",
        "chat",
        "health",
        "schedule",
        "explore",
        "action",
        "feedback",
        "memory",
        "notification",
        "profile",
    )
    .forEach { include(":feature:$it") }
