package com.anban.profile

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import coil.imageLoader
import coil.request.CachePolicy
import coil.request.ImageRequest
import coil.request.SuccessResult
import com.anban.designsystem.*
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.*

internal fun cropAvatar(source: Bitmap, zoom: Float, x: Float, y: Float): Bitmap {
    val side = (minOf(source.width, source.height) / zoom).toInt().coerceAtLeast(1)
    val left = ((source.width - side) * x).toInt()
    val top = ((source.height - side) * y).toInt()
    val output = Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(output)
    canvas.drawColor(android.graphics.Color.WHITE)
    canvas.drawBitmap(
        source,
        Rect(left, top, left + side, top + side),
        Rect(0, 0, 512, 512),
        Paint(Paint.FILTER_BITMAP_FLAG),
    )
    return output
}

@Composable
internal fun AvatarPicker(avatar: Bitmap?, current: String, change: (Bitmap?) -> Unit) {
    val context = LocalContext.current
    var uri by remember { mutableStateOf<Uri?>(null) }
    var error by remember { mutableStateOf(false) }
    Row {
        if (avatar != null)
            Image(avatar.asImageBitmap(), "待保存头像", Modifier.size(54.dp).clip(CircleShape))
        Pick("选择头像") {
            error = false
            uri = it
        }
        if (avatar != null || current.isNotBlank()) Link("移除头像") { change(null) }
    }
    if (error) Hint("图片无法打开，请换一张图片")
    val input = uri ?: return
    var image by remember(input) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(input) {
        val request =
            ImageRequest.Builder(context)
                .data(input)
                .size(1536)
                .allowHardware(false)
                .memoryCachePolicy(CachePolicy.DISABLED)
                .diskCachePolicy(CachePolicy.DISABLED)
                .build()
        val result = context.imageLoader.execute(request)
        image =
            ((result as? SuccessResult)?.drawable as? android.graphics.drawable.BitmapDrawable)
                ?.bitmap
        if (image == null) {
            error = true
            uri = null
        }
    }
    var zoom by remember { mutableFloatStateOf(1f) }
    var x by remember { mutableFloatStateOf(.5f) }
    var y by remember { mutableFloatStateOf(.5f) }
    val preview = remember(image, zoom, x, y) { image?.let { cropAvatar(it, zoom, x, y) } }
    AlertDialog(
        onDismissRequest = { uri = null },
        title = { Heading("裁剪头像") },
        text = {
            Column(horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally) {
                if (preview != null)
                    Image(preview.asImageBitmap(), "头像预览", Modifier.size(148.dp).clip(CircleShape))
                else CircularProgressIndicator()
                Hint("缩放")
                Slider(zoom, { zoom = it }, valueRange = 1f..3f)
                Hint("左右位置")
                Slider(x, { x = it })
                Hint("上下位置")
                Slider(y, { y = it })
                Hint("保存资料时仅上传裁剪后的头像。")
            }
        },
        confirmButton = {
            Link("使用头像", preview != null) {
                change(preview)
                uri = null
            }
        },
        dismissButton = { Link("取消") { uri = null } },
    )
}

internal suspend fun avatarBytes(image: Bitmap) =
    withContext(Dispatchers.Default) {
        ByteArrayOutputStream().use { out ->
            check(image.compress(Bitmap.CompressFormat.JPEG, 90, out))
            out.toByteArray()
        }
    }
