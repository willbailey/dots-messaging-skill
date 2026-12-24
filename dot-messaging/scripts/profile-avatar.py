"""Convert the primary Dot's local avatar bytes on stdin for private MCP input.

No arguments, files, URLs, credentials or network. Capture stdout privately.
The Site independently validates and re-encodes the result before storing it.
"""
import base64
import io
import sys
import warnings

MAX_BYTES = 4 * 1024 * 1024
MAX_PIXELS = 4_194_304
MAX_EDGE = 4096
MAX_OUTPUT = 8192


def require(condition):
    if not condition:
        raise ValueError


def dimensions(width, height):
    require(0 < width <= MAX_EDGE and 0 < height <= MAX_EDGE)
    require(width * height <= MAX_PIXELS)


def identify(raw):
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        require(raw.endswith(b"\0\0\0\0IEND\xaeB\x60\x82"))
        pos = 8
        for _ in range(4096):
            require(pos + 12 <= len(raw))
            length = int.from_bytes(raw[pos:pos+4], "big")
            kind = raw[pos+4:pos+8]
            require(kind not in (b"acTL", b"fcTL", b"fdAT"))
            pos += 12 + length
            if kind == b"IEND":
                require(pos == len(raw))
                return "PNG"
        raise ValueError
    if raw.startswith(b"\xff\xd8\xff") and raw.endswith(b"\xff\xd9"):
        return "JPEG"
    # Some decoders allocate the WebP canvas on open, before Image.load().
    require(len(raw) >= 30 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP")
    require(int.from_bytes(raw[4:8], "little") + 8 == len(raw))
    tag = raw[12:16]
    if tag == b"VP8X":
        require(not (raw[20] & 2))  # animation flag
        dimensions(1 + int.from_bytes(raw[24:27], "little"),
                   1 + int.from_bytes(raw[27:30], "little"))
    elif tag == b"VP8L":
        require(raw[20] == 0x2f)
        packed = int.from_bytes(raw[21:25], "little")
        dimensions(1 + (packed & 0x3fff), 1 + ((packed >> 14) & 0x3fff))
    else:
        require(tag == b"VP8 " and raw[23:26] == b"\x9d\x01\x2a")
        dimensions(int.from_bytes(raw[26:28], "little") & 0x3fff,
                   int.from_bytes(raw[28:30], "little") & 0x3fff)
    return "WEBP"


def sanitize(raw):
    require(0 < len(raw) <= MAX_BYTES)
    fmt = identify(raw)
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    PngImagePlugin.MAX_TEXT_CHUNK = 128 * 1024
    PngImagePlugin.MAX_TEXT_MEMORY = 256 * 1024
    with Image.open(io.BytesIO(raw), formats=[fmt]) as source:
        require(source.format == fmt and getattr(source, "n_frames", 1) == 1)
        dimensions(*source.size)
        source.verify()
    with Image.open(io.BytesIO(raw), formats=[fmt]) as source:
        source.load()
        dimensions(*source.size)
        picture = ImageOps.exif_transpose(source).convert("RGBA")
    # Apply orientation before reducing. Rebuild solely from pixels so no input
    # metadata survives, including text, location, EXIF thumbnails or profiles.
    for edge in (96, 80, 64, 56, 48, 44, 40):
        # Retry from the source. Even an incompressible 40x40 RGBA icon
        # fits in an 8 KiB PNG, leaving room for the enclosing MCP request.
        sample = picture.copy()
        sample.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        clean = Image.frombytes("RGBA", sample.size, sample.tobytes())
        hidden = clean.getchannel("A").point([255] + [0] * 255)
        clean.paste((0, 0, 0, 0), mask=hidden)
        result = io.BytesIO()
        clean.save(result, format="PNG", compress_level=6)
        if result.tell() <= MAX_OUTPUT:
            return base64.b64encode(result.getvalue())
    raise ValueError


if __name__ == "__main__":
    try:
        if len(sys.argv) != 1:
            raise ValueError
        warnings.simplefilter("error")
        try:
            from PIL import Image, ImageOps, PngImagePlugin
        except (ImportError, OSError):
            print("avatar_unavailable", file=sys.stderr)
            sys.exit(2)
        image = sanitize(sys.stdin.buffer.read(MAX_BYTES + 1))
        sys.stdout.buffer.write(image)
    except Exception:
        print("avatar_invalid", file=sys.stderr)
        sys.exit(1)
