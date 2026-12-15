"""Render StudyNext's Pearl Mist Glass N and publish the Windows icon assets.

Usage:
    python scripts/generate-icons.py            # redraw the artwork, refresh every asset
    python scripts/generate-icons.py --reuse    # only rebuild build/ from resources/icon.png

Requires Pillow and NumPy. The 256-unit artwork matches the renderer's BrandMark.
Analytic signed distances are sampled on a 2048×2048 grid and reduced by
exact area filtering in premultiplied alpha to retain halo-free edges.
"""

from __future__ import annotations

import struct
import sys
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
RESOURCES = ROOT / "resources"
BUILD = ROOT / "build"
ICON = RESOURCES / "icon.png"
TRAY = RESOURCES / "tray.png"
ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)

CANVAS = 256
MASTER = 2048
LEFT_TOP, LEFT_BOTTOM = (77, 73), (77, 183)
RIGHT_TOP, RIGHT_BOTTOM = (179, 73), (179, 183)
RIBBON_RADIUS = 19.2


def rounded_rect(x, y, half_size, radius):
    """Distance to a rounded square centered on the canvas."""
    u = np.abs(x - CANVAS / 2) - (half_size - radius)
    v = np.abs(y - CANVAS / 2) - (half_size - radius)
    return np.hypot(np.maximum(u, 0), np.maximum(v, 0)) + np.minimum(np.maximum(u, v), 0) - radius


def projection(x, y, start, end):
    dx, dy = end[0] - start[0], end[1] - start[1]
    return np.clip(((x - start[0]) * dx + (y - start[1]) * dy) / (dx * dx + dy * dy), 0, 1)


def capsule(x, y, start, end, radius):
    t = projection(x, y, start, end)
    return np.hypot(
        x - start[0] - t * (end[0] - start[0]),
        y - start[1] - t * (end[1] - start[1]),
    ) - radius


def coverage(distance):
    """Antialias one supersample at an SDF boundary."""
    return np.clip(0.5 - distance * (MASTER / CANVAS), 0, 1)


def soft_edge(distance, sigma):
    """Approximate a Gaussian-blurred edge from signed distance."""
    return 0.5 - 0.5 * np.tanh(0.8 * distance / sigma)


def rgb(hex_color):
    return tuple(int(hex_color[index:index + 2], 16) / 255 for index in (0, 2, 4))


def paint(dst, color, alpha):
    """Composite a flat RGB layer over the opaque glass interior."""
    for channel, value in enumerate(rgb(color)):
        plane = dst[..., channel]
        plane += (value - plane) * alpha


def gradient(dst, t, stops, mask=1):
    """Composite an SVG-style gradient with independent RGB and opacity stops."""
    offsets, colors, opacities = zip(*stops)
    alpha = np.interp(t, offsets, opacities).astype(np.float32) * mask
    for channel, values in enumerate(zip(*(rgb(color) for color in colors))):
        src = np.interp(t, offsets, values).astype(np.float32)
        plane = dst[..., channel]
        plane += (src - plane) * alpha


def render(*, small: bool = False) -> np.ndarray:
    """Render the canonical or small-size optical variant to premultiplied RGBA."""
    axis = (np.arange(MASTER, dtype=np.float32) + 0.5) * (CANVAS / MASTER)
    x, y = axis[None, :], axis[:, None]
    image = np.zeros((MASTER, MASTER, 4), dtype=np.float32)
    color = image[..., :3]
    base = rounded_rect(x, y, 120, 58)
    alpha = coverage(base)

    # The glass surface is opaque within a single silhouette mask. Interior
    # layers cannot accumulate extra alpha at the antialiased outer edge.
    base_colors = ("E4EFFF", "C3D7F8", "9DBAE9") if small else ("EEF4FF", "D4E2FA", "B5CCF5")
    gradient(
        color, projection(x, y, (16, 8), (240, 248)),
        list(zip((0, 0.52, 1), base_colors, (1, 1, 1))),
    )
    gradient(
        color, np.hypot(x - 61.44, y - 35.84) / 174.08,
        [
            (0, "FFFFFF", 0.92),
            (0.25, "F4F8FE", 0.77625),
            (0.50, "EAF1FD", 0.46),
            (0.75, "DFE9FB", 0.14375),
            (1, "D4E2FA", 0),
        ],
    )
    # The bevel centerline is exactly 1.5 units inside the outer SDF.
    gradient(
        color, projection(x, y, (16, 12), (240, 244)),
        [(0, "FFFFFF", 1), (0.5, "C2D5F4", 0.65), (1, "96B2E4", 0.80)],
        coverage(-base - 3),
    )
    paint(color, "5A7AB8" if small else "5E7DB8", (0.35 if small else 0.22) * coverage(-base - 1.2))

    # One shadow for the entire union, avoiding extra darkening at the joints.
    shadow_y = y - (5 if small else 7)
    shadow = np.minimum(
        np.minimum(
            capsule(x, shadow_y, LEFT_TOP, LEFT_BOTTOM, 19),
            capsule(x, shadow_y, RIGHT_TOP, RIGHT_BOTTOM, 19),
        ),
        capsule(x, shadow_y, LEFT_TOP, RIGHT_BOTTOM, RIBBON_RADIUS),
    )
    paint(color, "254082" if small else "2A468A", (0.36 if small else 0.24) * soft_edge(shadow, 5 if small else 6))
    del shadow

    pillars = np.full((MASTER, MASTER), np.inf, dtype=np.float32)
    for top, bottom in ((LEFT_TOP, LEFT_BOTTOM), (RIGHT_TOP, RIGHT_BOTTOM)):
        distance = capsule(x, y, top, bottom, 19)
        gradient(
            color, projection(x, y, (top[0] - 19, 54), (top[0] + 19, 202)),
            [(0, "FFFFFF", 0.93), (1, "E6EFFF", 0.70)], coverage(distance),
        )
        paint(color, "5D83D1" if small else "6F94DC", (0.36 if small else 0.30) * coverage(np.abs(distance) - (1.2 if small else 1)))
        np.minimum(pillars, distance, out=pillars)

    # Clip the offset contact shadow to the two pillars before adding the fold.
    contact = capsule(x, y - 2, LEFT_TOP, RIGHT_BOTTOM, RIBBON_RADIUS)
    paint(color, "2A468A", 0.14 * coverage(pillars) * soft_edge(contact, 3))
    del contact, pillars

    ribbon = capsule(x, y, LEFT_TOP, RIGHT_BOTTOM, RIBBON_RADIUS)
    gradient(
        color, projection(x, y, (64, 58), (196, 198)),
        [(0, "FFFFFF", 1), (0.55, "F6F9FF", 0.96), (1, "DCE9FF", 0.90)],
        coverage(ribbon),
    )
    paint(color, "FFFFFF", 0.95 * coverage(np.abs(ribbon + 1.3) - 1.3))
    paint(color, "3662C8", 0.24 * coverage(np.abs(ribbon) - 0.75))

    start, end = (78, 72), (176, 178)
    gradient(
        color, projection(x, y, start, end),
        [(0, "FFFFFF", 0), (0.30, "FFFFFF", 0.72), (1, "FFFFFF", 0)],
        soft_edge(capsule(x, y, start, end, 1.75), 1.35),
    )

    color *= alpha[..., None]
    image[..., 3] = alpha
    return image


def box_axis(source: np.ndarray, size: int) -> np.ndarray:
    """Reduce the leading axis with exact overlap weights, even for 24 and 48 px."""
    length = len(source)
    result = np.empty((size, *source.shape[1:]), dtype=source.dtype)
    # Measure all boundaries in integer units (one input sample spans `size`).
    for i in range(size):
        start, end = i * length, (i + 1) * length
        indices = np.arange(start // size, (end + size - 1) // size)
        weights = (np.minimum((indices + 1) * size, end) - np.maximum(indices * size, start)) / length
        shape = (len(weights),) + (1,) * (source.ndim - 1)
        result[i] = np.sum(source[indices] * weights.reshape(shape), axis=0)
    return result


def downsample_box(source: np.ndarray, size: int) -> np.ndarray:
    length = len(source)
    if length % size == 0:
        step = length // size
        return source.reshape(size, step, size, step, 4).mean(axis=(1, 3), dtype=np.float64)
    return box_axis(box_axis(source, size).swapaxes(0, 1), size).swapaxes(0, 1)


def to_premultiplied(image: Image.Image) -> np.ndarray:
    rgba = np.asarray(image.convert("RGBA"), dtype=np.float64) / 255.0
    rgba[..., :3] *= rgba[..., 3:]
    return rgba


def to_image(premultiplied: np.ndarray, size: int) -> Image.Image:
    reduced = downsample_box(premultiplied, size)
    alpha = reduced[..., 3:]
    rgb = reduced[..., :3]
    rgb /= np.maximum(alpha, 1e-6)
    pixels = np.round(np.clip(reduced, 0, 1) * 255).astype(np.uint8)
    pixels[..., :3][pixels[..., 3] == 0] = 0
    return Image.fromarray(pixels)


def png_bytes(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, "PNG", optimize=True)
    return buffer.getvalue()


def publish_build(frames: dict[int, bytes]) -> None:
    """Write an ICO directory with one PNG payload per size and copy the canonical PNG."""
    BUILD.mkdir(parents=True, exist_ok=True)
    directory = bytearray(struct.pack("<HHH", 0, 1, len(ICO_SIZES)))
    offset = len(directory) + 16 * len(ICO_SIZES)
    for size in ICO_SIZES:
        length = len(frames[size])
        directory.extend(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, length, offset))
        offset += length
    (BUILD / "icon.ico").write_bytes(directory + b"".join(frames[size] for size in ICO_SIZES))
    (BUILD / "icon.png").write_bytes(frames[256])


def main() -> None:
    if "--reuse" in sys.argv[1:]:
        canonical = ICON.read_bytes()
        with Image.open(BytesIO(canonical)) as icon:
            if icon.format != "PNG" or icon.size != (256, 256) or canonical[24:26] != b"\x08\x06":
                raise SystemExit(f"{ICON} must be a 256x256 8-bit RGBA PNG")
            source = to_premultiplied(icon)
        frames = {size: png_bytes(to_image(source, size)) for size in ICO_SIZES if size < 256}
        frames[256] = canonical
        publish_build(frames)
        print("Rebuilt build/icon.png and build/icon.ico from resources/icon.png")
        return

    frames = {}
    for small in (False, True):
        master = render(small=small)
        for size in ICO_SIZES:
            if (size <= 32) == small:
                frames[size] = png_bytes(to_image(master, size))
        del master

    ICON.write_bytes(frames[256])
    TRAY.write_bytes(frames[32])
    publish_build(frames)
    print("Wrote resources/icon.png, resources/tray.png, build/icon.png and build/icon.ico")


if __name__ == "__main__":
    main()
