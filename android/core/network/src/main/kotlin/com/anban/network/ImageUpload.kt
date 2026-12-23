package com.anban.network

import com.anban.common.ApiError
import com.anban.model.*
import com.anban.network.Op.*

class UploadPermitExpired : Exception()

suspend fun Gateway.uploadImage(purpose: String, bytes: ByteArray, mime: String): String {
    if (bytes.isEmpty()) throw ApiError(15004)
    val prepare =
        obj(
            "purpose" to purpose,
            "mime" to mime,
            "size_bytes" to bytes.size,
            "keep_original" to false,
        )
    val target = call(CallSpec(postFilesPrepare, body = prepare)).obj()
    val id = target.str("file_id")
    check(id.isNotBlank())
    try {
        upload(target, bytes, mime)
    } catch (e: ApiError) {
        // Local file permits and revoked sessions both use 10002. Verify the business
        // session before treating a stale file URL as a sign-out.
        if (e.code != 10002 || target.str("mode") != "local") throw e
        call(CallSpec(getAuthMe))
        throw UploadPermitExpired()
    }
    val file = call(CallSpec(postFilesComplete, body = obj("file_id" to id))).obj()
    check(file.id == id && file.str("status") == "ready")
    val detail = call(CallSpec(getFilesId, id)).obj()
    check(detail.id == id && detail.str("purpose") == purpose && detail.str("status") == "ready")
    return id
}
