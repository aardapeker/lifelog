package expo.modules.comicvideo

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.view.Surface
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * A comic page as an MP4, made on the phone with Android's own encoders (no FFmpeg, nothing added to the app's
 * size). Picture: every frame of the camera path (JS works it out: lib/comicMotion videoTimeline) is drawn onto
 * the H.264 encoder's input surface. Sound: the voices and the music bed are decoded, mixed into one mono track
 * at 24 kHz (the voices' own rate) and encoded as AAC. Both go into one .mp4.
 */
class ComicVideoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ComicVideo")

    /** Where the panels are on a page: [[x, y, w, h], …] in fractions, in reading order (empty if unclear). */
    AsyncFunction("panels") { uri: String, promise: Promise ->
      Thread {
        try {
          promise.resolve(findPanels(pathOf(uri)))
        } catch (e: Throwable) {
          promise.reject("ERR_COMIC_PANELS", e.message ?: e.toString(), e)
        }
      }.start()
    }

    AsyncFunction("render") { spec: Map<String, Any?>, promise: Promise ->
      Thread {
        try {
          promise.resolve(Renderer(spec).run())
        } catch (e: Throwable) {
          promise.reject("ERR_COMIC_VIDEO", e.message ?: e.toString(), e)
        }
      }.start()
    }
  }
}

private const val RATE = 24000
private const val TIMEOUT_US = 10_000L

private fun pathOf(uri: String) = if (uri.startsWith("file://")) uri.removePrefix("file://") else uri

/**
 * Panels found by their gutters: comic pages have light gaps between the panels. Rows that are almost all light
 * split the page into bands; inside a band, columns that are almost all light split it into panels. Small bits
 * (the title, a stray line) are left out. Done on a small copy of the page, so it takes a moment.
 */
private fun findPanels(path: String): List<List<Double>> {
  val opts = BitmapFactory.Options().apply { inSampleSize = 4 }
  val bmp = BitmapFactory.decodeFile(path, opts) ?: return emptyList()
  val w = bmp.width
  val h = bmp.height
  val px = IntArray(w * h)
  bmp.getPixels(px, 0, w, 0, 0, w, h)
  bmp.recycle()
  fun light(c: Int): Boolean {
    val r = (c shr 16) and 0xff
    val g = (c shr 8) and 0xff
    val b = c and 0xff
    return r * 0.299 + g * 0.587 + b * 0.114 > 222
  }
  fun lightRow(y: Int, x0: Int, x1: Int): Boolean {
    var n = 0
    for (x in x0 until x1) if (light(px[y * w + x])) n++
    return n >= (x1 - x0) * 0.93
  }
  fun lightCol(x: Int, y0: Int, y1: Int): Boolean {
    var n = 0
    for (y in y0 until y1) if (light(px[y * w + x])) n++
    return n >= (y1 - y0) * 0.93
  }
  /** Runs of "not a gap" in 0 until n, at least `min` long. */
  fun runs(n: Int, min: Int, gap: (Int) -> Boolean): List<IntRange> {
    val out = mutableListOf<IntRange>()
    var start = -1
    for (i in 0..n) {
      val inside = i < n && !gap(i)
      if (inside && start < 0) start = i
      if (!inside && start >= 0) {
        if (i - start >= min) out.add(start until i)
        start = -1
      }
    }
    return out
  }
  val panels = mutableListOf<List<Double>>()
  for (band in runs(h, (h * 0.12).toInt()) { lightRow(it, 0, w) }) {
    for (col in runs(w, (w * 0.18).toInt()) { lightCol(it, band.first, band.last + 1) }) {
      panels.add(listOf(col.first.toDouble() / w, band.first.toDouble() / h, (col.last + 1 - col.first).toDouble() / w, (band.last + 1 - band.first).toDouble() / h))
    }
  }
  return panels
}

private class Shot(val from: FloatArray, val to: FloatArray, val ms: Double, val ease: String)

private class Renderer(spec: Map<String, Any?>) {
  private val image = pathOf(spec["image"] as String)
  private val out = pathOf(spec["out"] as String)
  private val width = (spec["width"] as Number).toInt()
  private val height = (spec["height"] as Number).toInt()
  private val fps = (spec["fps"] as Number).toInt()
  private val bedVolume = (spec["bedVolume"] as? Number)?.toFloat() ?: 0.1f
  private val bed = (spec["bed"] as? String)?.let { pathOf(it) }
  @Suppress("UNCHECKED_CAST")
  private val shots = (spec["shots"] as List<Map<String, Any?>>).map { s ->
    fun rect(k: String) = (s[k] as List<Number>).map { it.toFloat() }.toFloatArray()
    Shot(rect("from"), rect("to"), (s["ms"] as Number).toDouble(), s["ease"] as? String ?: "linear")
  }
  @Suppress("UNCHECKED_CAST")
  private val clips = (spec["clips"] as List<Map<String, Any?>>).map { pathOf(it["path"] as String) to (it["atMs"] as Number).toDouble() }
  private val totalMs = shots.sumOf { it.ms }

  fun run(): String {
    val bmp = BitmapFactory.decodeFile(image) ?: throw IllegalStateException("Couldn't read the comic page.")
    File(out).delete()
    val (audioFormat, audioSamples) = encodeAudio(mixAudio())
    val muxer = MediaMuxer(out, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    try {
      encodeVideo(bmp, muxer, audioFormat, audioSamples)
    } finally {
      try { muxer.stop() } catch (_: Throwable) {}
      muxer.release()
      bmp.recycle()
    }
    return out
  }

  // ---- picture ----

  /** Where the camera is at `t` ms: the part of the page to show (x, y, w, h in fractions of the page). */
  private fun cameraAt(t: Double): FloatArray {
    var start = 0.0
    for (s in shots) {
      if (t < start + s.ms || s === shots.last()) {
        val k = if (s.ms <= 0) 1.0 else ((t - start) / s.ms).coerceIn(0.0, 1.0)
        val e = if (s.ease == "inout") (if (k < 0.5) 4 * k * k * k else 1 - Math.pow(-2 * k + 2, 3.0) / 2) else k
        return FloatArray(4) { i -> (s.from[i] + (s.to[i] - s.from[i]) * e).toFloat() }
      }
      start += s.ms
    }
    return floatArrayOf(0f, 0f, 1f, 1f)
  }

  private fun encodeVideo(bmp: Bitmap, muxer: MediaMuxer, audioFormat: MediaFormat, audioSamples: List<Pair<ByteArray, MediaCodec.BufferInfo>>) {
    val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
      setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
      setInteger(MediaFormat.KEY_BIT_RATE, 6_000_000)
      setInteger(MediaFormat.KEY_FRAME_RATE, fps)
      setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
    }
    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
    codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    val surface: Surface = codec.createInputSurface()
    codec.start()
    val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    val matrix = Matrix()
    val info = MediaCodec.BufferInfo()
    var videoTrack = -1
    var started = false
    var framesOut = 0L

    fun drain(end: Boolean) {
      while (true) {
        val i = codec.dequeueOutputBuffer(info, TIMEOUT_US)
        when {
          i == MediaCodec.INFO_TRY_AGAIN_LATER -> if (!end) return
          i == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            videoTrack = muxer.addTrack(codec.outputFormat)
            val audioTrack = muxer.addTrack(audioFormat)
            muxer.start()
            started = true
            for ((bytes, ai) in audioSamples) muxer.writeSampleData(audioTrack, ByteBuffer.wrap(bytes), ai)
          }
          i >= 0 -> {
            val buf = codec.getOutputBuffer(i)!!
            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) info.size = 0
            if (info.size > 0 && started) {
              // the frames are drawn faster than real time: their times are set here, one frame apart
              info.presentationTimeUs = framesOut * 1_000_000L / fps
              framesOut++
              buf.position(info.offset)
              buf.limit(info.offset + info.size)
              muxer.writeSampleData(videoTrack, buf, info)
            }
            codec.releaseOutputBuffer(i, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
          }
        }
      }
    }

    val frames = ceil(totalMs / 1000.0 * fps).toInt()
    for (f in 0 until frames) {
      val cam = cameraAt(f * 1000.0 / fps)
      val canvas = try { surface.lockHardwareCanvas() } catch (_: Throwable) { surface.lockCanvas(null) }
      canvas.drawColor(Color.BLACK)
      // the camera's part of the page fills the frame
      val scale = width / (cam[2] * bmp.width)
      matrix.reset()
      matrix.postTranslate(-cam[0] * bmp.width, -cam[1] * bmp.height)
      matrix.postScale(scale, scale)
      canvas.drawBitmap(bmp, matrix, paint)
      surface.unlockCanvasAndPost(canvas)
      drain(false)
    }
    codec.signalEndOfInputStream()
    drain(true)
    codec.stop()
    codec.release()
    surface.release()
  }

  // ---- sound ----

  /** Voices placed at their times, the bed looped quietly under everything: one mono track at 24 kHz. */
  private fun mixAudio(): ShortArray {
    val n = (totalMs / 1000.0 * RATE).toInt()
    val mix = FloatArray(n)
    bed?.let { path ->
      try {
        val b = decodeMono(path)
        if (b.isNotEmpty()) for (i in 0 until n) mix[i] += b[i % b.size] * bedVolume
      } catch (_: Throwable) {} // no music is fine
    }
    for ((path, atMs) in clips) {
      val v = decodeMono(path)
      val at = (atMs / 1000.0 * RATE).toInt()
      for (i in v.indices) if (at + i in 0 until n) mix[at + i] += v[i]
    }
    return ShortArray(n) { i -> (mix[i].coerceIn(-1f, 1f) * 32767).roundToInt().toShort() }
  }

  /** Any audio file as mono floats at 24 kHz (WAV read directly; anything else through Android's decoder). */
  private fun decodeMono(path: String): FloatArray {
    val f = File(path)
    val head = ByteArray(12)
    f.inputStream().use { it.read(head) }
    return if (String(head, 0, 4) == "RIFF" && String(head, 8, 4) == "WAVE") wavMono(f.readBytes()) else decodedMono(path)
  }

  private fun wavMono(bytes: ByteArray): FloatArray {
    val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    var channels = 1
    var rate = RATE
    var pos = 12
    while (pos + 8 <= bytes.size) {
      val id = String(bytes, pos, 4)
      val size = b.getInt(pos + 4)
      if (id == "fmt ") {
        channels = b.getShort(pos + 10).toInt()
        rate = b.getInt(pos + 12)
      } else if (id == "data") {
        val count = min(size, bytes.size - pos - 8) / 2
        val samples = ShortArray(count) { i -> b.getShort(pos + 8 + i * 2) }
        return toMono(samples, channels, rate)
      }
      pos += 8 + size + (size and 1)
    }
    return FloatArray(0)
  }

  private fun decodedMono(path: String): FloatArray {
    val ex = MediaExtractor()
    ex.setDataSource(path)
    val track = (0 until ex.trackCount).first { ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)!!.startsWith("audio/") }
    ex.selectTrack(track)
    val fmt = ex.getTrackFormat(track)
    val codec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME)!!)
    codec.configure(fmt, null, null, 0)
    codec.start()
    var channels = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
    var rate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    val pcm = java.io.ByteArrayOutputStream()
    val info = MediaCodec.BufferInfo()
    var inDone = false
    while (true) {
      if (!inDone) {
        val i = codec.dequeueInputBuffer(TIMEOUT_US)
        if (i >= 0) {
          val n = ex.readSampleData(codec.getInputBuffer(i)!!, 0)
          if (n < 0) {
            codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            inDone = true
          } else {
            codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0)
            ex.advance()
          }
        }
      }
      val o = codec.dequeueOutputBuffer(info, TIMEOUT_US)
      if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
        channels = codec.outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        rate = codec.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      } else if (o >= 0) {
        val buf = codec.getOutputBuffer(o)!!
        val chunk = ByteArray(info.size)
        buf.position(info.offset)
        buf.get(chunk)
        pcm.write(chunk)
        codec.releaseOutputBuffer(o, false)
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
      }
    }
    codec.stop()
    codec.release()
    ex.release()
    val bytes = pcm.toByteArray()
    val sb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
    val samples = ShortArray(sb.remaining()).also { sb.get(it) }
    return toMono(samples, channels, rate)
  }

  /** Interleaved 16-bit samples → mono floats, resampled to 24 kHz (linear: fine for voices and a quiet bed). */
  private fun toMono(s: ShortArray, channels: Int, rate: Int): FloatArray {
    val ch = max(1, channels)
    val frames = s.size / ch
    val mono = FloatArray(frames) { f -> var sum = 0f; for (c in 0 until ch) sum += s[f * ch + c]; sum / ch / 32768f }
    if (rate == RATE) return mono
    val outN = (frames.toLong() * RATE / rate).toInt()
    val ratio = rate.toDouble() / RATE
    return FloatArray(outN) { i ->
      val at = i * ratio
      val k = at.toInt()
      val a = mono[min(k, frames - 1)]
      val b = mono[min(k + 1, frames - 1)]
      (a + (b - a) * (at - k)).toFloat()
    }
  }

  /** The mixed track as AAC, kept in memory (a minute is a few hundred KB) until the muxer starts. */
  private fun encodeAudio(pcm: ShortArray): Pair<MediaFormat, List<Pair<ByteArray, MediaCodec.BufferInfo>>> {
    val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, RATE, 1).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, 96_000)
      setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
    }
    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    codec.start()
    val bytes = ByteBuffer.allocate(pcm.size * 2).order(ByteOrder.LITTLE_ENDIAN)
    for (v in pcm) bytes.putShort(v)
    val all = bytes.array()
    val samples = mutableListOf<Pair<ByteArray, MediaCodec.BufferInfo>>()
    var outFormat: MediaFormat? = null
    var pos = 0
    var inDone = false
    val info = MediaCodec.BufferInfo()
    while (true) {
      if (!inDone) {
        val i = codec.dequeueInputBuffer(TIMEOUT_US)
        if (i >= 0) {
          val buf = codec.getInputBuffer(i)!!
          buf.clear()
          val n = min(buf.capacity(), min(4096, all.size - pos))
          val pts = (pos / 2).toLong() * 1_000_000L / RATE
          if (n <= 0) {
            codec.queueInputBuffer(i, 0, 0, pts, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            inDone = true
          } else {
            buf.put(all, pos, n)
            codec.queueInputBuffer(i, 0, n, pts, 0)
            pos += n
          }
        }
      }
      val o = codec.dequeueOutputBuffer(info, TIMEOUT_US)
      if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) outFormat = codec.outputFormat
      else if (o >= 0) {
        val buf = codec.getOutputBuffer(o)!!
        if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 && info.size > 0) {
          val chunk = ByteArray(info.size)
          buf.position(info.offset)
          buf.get(chunk)
          samples.add(chunk to MediaCodec.BufferInfo().also { it.set(0, info.size, info.presentationTimeUs, info.flags) })
        }
        codec.releaseOutputBuffer(o, false)
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
      }
    }
    codec.stop()
    codec.release()
    return (outFormat ?: throw IllegalStateException("The sound couldn't be encoded.")) to samples
  }
}
