#!/bin/sh
# Remakes pgssub.mks, which holds only one English Blu-ray (PGS) picture subtitle track, from
# text written here. ffmpeg has no PGS encoder, so a small Python script draws each line with
# Pillow and writes the PGS segments itself. Run it in Docker from this folder:
#   docker run --rm -v "$PWD":/work -w /work debian:bookworm-slim sh make-pgssub.sh
set -eu
apt-get update -qq
apt-get install -y -qq --no-install-recommends ffmpeg python3-pil fonts-dejavu-core >/dev/null
tmp=$(mktemp -d)
cat >"$tmp/pgs.py" <<'PY'
import struct, sys
from PIL import Image, ImageDraw, ImageFont

W, H = 1920, 1080
CUES = [(0.5, 2.0, "Hello from the test"), (2.5, 4.0, "The second line reads well")]
FONT = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 40)


def segment(pts, kind, data):
    return b"PG" + struct.pack(">IIBH", pts, 0, kind, len(data)) + data


def picture(text):
    # Two colors only: 0 is clear, 1 is white text.
    box = FONT.getbbox(text)
    img = Image.new("L", (box[2] + 8, box[3] + 8))
    ImageDraw.Draw(img).text((4, 4), text, font=FONT, fill=255)
    return img.point(lambda v: 1 if v > 127 else 0)


def rle(img):
    w, h = img.size
    px = img.load()
    out = bytearray()
    for y in range(h):
        x = 0
        while x < w:
            c, n = px[x, y], 1
            while x + n < w and px[x + n, y] == c and n < 16383:
                n += 1
            if c == 0:
                out += bytes([0, n]) if n < 64 else bytes([0, 0x40 | n >> 8, n & 0xFF])
            elif n < 3:
                out += bytes([c]) * n
            else:
                out += bytes([0, 0x80 | n, c]) if n < 64 else bytes([0, 0xC0 | n >> 8, n & 0xFF, c])
            x += n
        out += b"\0\0"
    return bytes(out)


def composition(number, state, window):
    x, y, _, _ = window
    head = struct.pack(">HHBHBBBB", W, H, 0x10, number, state, 0, 0, 1 if state else 0)
    return head + (struct.pack(">HBBHH", 0, 0, 0, x, y) if state else b"")


out = bytearray()
for i, (start, end, text) in enumerate(CUES):
    img = picture(text)
    w, h = img.size
    window = ((W - w) // 2, H - h - 80, w, h)
    on, off = int(start * 90000), int(end * 90000)
    data = struct.pack(">HH", w, h) + rle(img)
    out += segment(on, 0x16, composition(2 * i, 0x80, window))
    out += segment(on, 0x17, struct.pack(">BBHHHH", 1, 0, *window))
    out += segment(on, 0x14, bytes([0, 0, 0, 16, 128, 128, 0, 1, 235, 128, 128, 255]))
    out += segment(on, 0x15, struct.pack(">HBB", 0, 0, 0xC0) + len(data).to_bytes(3, "big") + data)
    out += segment(on, 0x80, b"")
    out += segment(off, 0x16, composition(2 * i + 1, 0, window))
    out += segment(off, 0x17, struct.pack(">BBHHHH", 1, 0, *window))
    out += segment(off, 0x80, b"")
open(sys.argv[1], "wb").write(out)
PY
python3 "$tmp/pgs.py" "$tmp/track.sup"
ffmpeg -v error -y -i "$tmp/track.sup" -map 0 -c copy -metadata:s:s:0 language=eng -f matroska pgssub.mks
