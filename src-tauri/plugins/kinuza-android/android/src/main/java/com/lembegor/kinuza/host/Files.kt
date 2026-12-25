package com.lembegor.kinuza.host

import android.app.Activity
import android.content.ContentValues
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import java.io.File

/** Android hands files over as content addresses, while the torrent engine and mpv read paths; this goes between them. */
class Files(private val activity: Activity) {
    private val folder = File(activity.cacheDir, "picked")

    /** Copies a chosen document into the app under its own name and returns the path. */
    fun import(address: String): String {
        val uri = Uri.parse(address)
        val target = File(folder, "${System.nanoTime()}").apply { mkdirs() }
        val file = File(target, nameOf(uri).replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").takeLast(120))
        val source = activity.contentResolver.openInputStream(uri) ?: throw IllegalStateException("cannot open the file")
        source.use { input ->
            file.outputStream().use { output ->
                val buffer = ByteArray(64 * 1024)
                var total = 0L
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    total += read
                    if (total > MAX_BYTES) {
                        target.deleteRecursively()
                        throw IllegalStateException("the file is too large")
                    }
                    output.write(buffer, 0, read)
                }
            }
        }
        return file.absolutePath
    }

    fun write(address: String, text: String) {
        val stream = activity.contentResolver.openOutputStream(Uri.parse(address), "wt") ?: throw IllegalStateException("cannot write the file")
        stream.use { it.write(text.toByteArray()) }
    }

    /** Files from earlier runs: whatever they were for is long done. */
    fun forget() {
        folder.deleteRecursively()
    }

    /** Puts a screenshot where the gallery shows it. */
    fun saveToGallery(path: String) {
        val file = File(path)
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, file.name)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Kinuza")
        }
        val resolver = activity.contentResolver
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: throw IllegalStateException("the gallery is not available")
        resolver.openOutputStream(uri)?.use { output -> file.inputStream().use { it.copyTo(output) } }
        file.delete()
    }

    private fun nameOf(uri: Uri): String {
        val shown = runCatching {
            activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
        }.getOrNull()
        return shown ?: uri.lastPathSegment ?: "file"
    }

    private companion object {
        const val MAX_BYTES = 64L * 1024 * 1024
    }
}
