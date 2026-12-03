/**
 * PNG dimension reader and lossless VP8L WebP encoder.
 * Uses `cwebp` if installed, otherwise falls back to `python3` + `ctypes`
 * calling `libpng16` + `libwebp` (`WebPEncodeLosslessRGBA` / `WebPEncodeLosslessRGB`).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Read `{ width, height }` from a PNG buffer's IHDR chunk.
 * Throws if the buffer is not a valid PNG with an IHDR chunk.
 */
export function readPngDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    throw new Error("Invalid PNG: buffer too short");
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG: missing PNG signature");
  }
  const chunkType = buf.subarray(12, 16).toString("ascii");
  if (chunkType !== "IHDR") {
    throw new Error(`Invalid PNG: expected IHDR chunk, got ${chunkType}`);
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width === 0 || height === 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  return { width, height };
}

function isLosslessWebp(filePath) {
  if (!existsSync(filePath)) return false;
  const buf = readFileSync(filePath);
  if (buf.length < 16) return false;
  return (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 16).toString("ascii") === "WEBPVP8L"
  );
}

const PYTHON_WEBP_SCRIPT = `
import ctypes, ctypes.util, sys

png_path, webp_path = sys.argv[1], sys.argv[2]

png_lib_name = ctypes.util.find_library("png16") or ctypes.util.find_library("png")
webp_lib_name = ctypes.util.find_library("webp")
if not png_lib_name or not webp_lib_name:
    sys.exit(2)

libpng = ctypes.CDLL(png_lib_name)
libwebp = ctypes.CDLL(webp_lib_name)

class png_image(ctypes.Structure):
    _fields_ = [
        ("opaque", ctypes.c_void_p),
        ("version", ctypes.c_uint32),
        ("width", ctypes.c_uint32),
        ("height", ctypes.c_uint32),
        ("format", ctypes.c_uint32),
        ("flags", ctypes.c_uint32),
        ("colormap_entries", ctypes.c_uint32),
        ("warning_or_error", ctypes.c_uint32),
        ("message", ctypes.c_char * 64),
    ]

PNG_IMAGE_VERSION = 1
PNG_FORMAT_FLAG_ALPHA = 0x01
PNG_FORMAT_FLAG_COLOR = 0x02
PNG_FORMAT_RGBA = PNG_FORMAT_FLAG_COLOR | PNG_FORMAT_FLAG_ALPHA

libpng.png_image_begin_read_from_file.argtypes = [ctypes.POINTER(png_image), ctypes.c_char_p]
libpng.png_image_begin_read_from_file.restype = ctypes.c_int
libpng.png_image_finish_read.argtypes = [
    ctypes.POINTER(png_image), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int32, ctypes.c_void_p
]
libpng.png_image_finish_read.restype = ctypes.c_int
libpng.png_image_free.argtypes = [ctypes.POINTER(png_image)]

libwebp.WebPEncodeLosslessRGBA.argtypes = [
    ctypes.POINTER(ctypes.c_uint8), ctypes.c_int, ctypes.c_int, ctypes.c_int,
    ctypes.POINTER(ctypes.POINTER(ctypes.c_uint8))
]
libwebp.WebPEncodeLosslessRGBA.restype = ctypes.c_size_t
libwebp.WebPFree.argtypes = [ctypes.c_void_p]

img = png_image()
img.version = PNG_IMAGE_VERSION
if not libpng.png_image_begin_read_from_file(ctypes.byref(img), png_path.encode("utf-8")):
    sys.exit(1)

try:
    img.format = PNG_FORMAT_RGBA
    stride = img.width * 4
    buf = (ctypes.c_uint8 * (stride * img.height))()
    if not libpng.png_image_finish_read(ctypes.byref(img), None, buf, stride, None):
        sys.exit(1)
finally:
    libpng.png_image_free(ctypes.byref(img))

out_ptr = ctypes.POINTER(ctypes.c_uint8)()
size = libwebp.WebPEncodeLosslessRGBA(buf, img.width, img.height, stride, ctypes.byref(out_ptr))
if size == 0 or not out_ptr:
    sys.exit(1)

try:
    data = ctypes.string_at(out_ptr, size)
    with open(webp_path, "wb") as f:
        f.write(data)
finally:
    libwebp.WebPFree(out_ptr)
`;

/**
 * Encode a PNG file to a bit-exact lossless VP8L WebP file.
 * Returns `true` if a valid `RIFF....WEBPVP8L` file was emitted, or `false`
 * cleanly if neither `cwebp` nor `libwebp`+`libpng16` is available.
 */
export function encodeLosslessWebp(pngPath, webpPath) {
  try {
    execFileSync("cwebp", ["-lossless", "-z", "9", "-quiet", pngPath, "-o", webpPath], {
      stdio: "ignore",
    });
    if (isLosslessWebp(webpPath)) return true;
  } catch {
    // cwebp not installed or failed; fall back to python3 + libwebp
  }

  try {
    execFileSync("python3", ["-c", PYTHON_WEBP_SCRIPT, pngPath, webpPath], {
      stdio: "ignore",
    });
    if (isLosslessWebp(webpPath)) return true;
  } catch {
    // python3 / libwebp / libpng16 unavailable
  }

  if (existsSync(webpPath)) {
    try {
      unlinkSync(webpPath);
    } catch {
      // ignore cleanup failure
    }
  }
  return false;
}
