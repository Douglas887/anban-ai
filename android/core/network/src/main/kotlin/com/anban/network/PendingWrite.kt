package com.anban.network

import com.anban.common.ApiError
import com.anban.model.*
import kotlinx.serialization.json.JsonElement

/** One UI operation, retained only while the result is uncertain. Never retries automatically. */
class PendingWrite {
    private var pending: CallSpec? = null

    suspend fun submit(api: Gateway, next: CallSpec): JsonElement {
        require(next.op.keyed && next.key != null)
        val previous = pending?.takeIf { it.copy(key = next.key) == next }
        val request = previous ?: next
        pending = request
        try {
            // A lost profile response can be reconciled by reading the fields back.
            if (previous != null && request.op == Op.patchUsersMeProfile) {
                val current = api.call(CallSpec(Op.getUsersMeProfile)).obj()
                val patch = requireNotNull(request.body)
                if (patch.isNotEmpty() && patch.all { (key, value) -> current[key] == value }) {
                    pending = null
                    return current
                }
            }
            return api.call(request).also { pending = null }
        } catch (e: ApiError) {
            if (e.code !in setOf(90003, 90007, 90008)) pending = null
            throw e
        }
    }
}
