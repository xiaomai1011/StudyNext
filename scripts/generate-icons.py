"""Render StudyNext's application icon and publish the Windows build assets.

Usage:
    python scripts/generate-icons.py            # redraw the artwork, refresh every asset
    python scripts/generate-icons.py --reuse    # only rebuild build/ from resources/icon.png

Requires Pillow and NumPy.

The artwork is the charcoal circular medallion carrying the three-orbit atom
emblem. It is drawn from analytic vector geometry (exact signed distance to the
elliptical orbits with exact coverage anti-aliasing) at 2048x2048 and reduced
with an exact box filter in premultiplied alpha, so every emitted size is an
accurate area average of the supersampled master: edges stay razor sharp, the
transparent circular rim never picks up a dark fringe, and no resampling
overshoot can push a rendered pixel off the calibrated palette.
"""

from __future__ import annotations

import sys
from io import BytesIO
from math import cos, radians, sin
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
RESOURCES = ROOT / "resources"
BUILD = ROOT / "build"
ICON = RESOURCES / "icon.png"
TRAY = RESOURCES / "tray.png"
ICO_SIZES = [(size, size) for size in (16, 24, 32, 48, 64, 128, 256)]

MASTER = 2048  # supersampled render size, 8x the canonical 256px icon
CANVAS = 1024.0  # design-space edge length
CENTER = (512.0, 512.0)  # medallion centre, which is also the nucleus
RADIUS = 0.95 * CANVAS / 2.0  # medallion radius: 95% of the canvas, clean transparent rim
EMBLEM = (512.0, 534.0)  # orbit centre, a touch below the medallion centre like the original

# Three orbits at 120 degree symmetry. Each one is an ellipse whose major axis
# points at its electron; the stroke runs from the electron around the far tip
# and stops short of closing, leaving the classic arc break beside the electron.
ORBIT_MAJOR = 308.0
ORBIT_MINOR = 152.0
ORBIT_STROKE = 40.0
ORBIT_SWEEP = 236.0  # degrees drawn per orbit; the remaining 124 form the break
ELECTRON_RADIUS = 48.0
NUCLEUS_RADIUS = 28.0
ELECTRON_ANGLES = (270.0, 30.0, 150.0)  # top, lower right, lower left

# Charcoal medallion: flat neutral core easing into a slightly deeper rim.
BACKGROUND_CORE = (0x2C, 0x2E, 0x3A)
BACKGROUND_RIM = (0x28, 0x2A, 0x36)
# Misty silver-cyan emblem. The orbits stay calm and desaturated (never neon) so
# the three electrons can carry the only full-white highlights of the artwork.
ORBIT_INNER = (0xB3, 0xD3, 0xDC)
ORBIT_OUTER = (0xAF, 0xCE, 0xD7)
NUCLEUS = (0xC8, 0xEF, 0xF6)
ELECTRON_CORE = (0xE9, 0xFF, 0xFF)
ELECTRON_RIM = (0xE5, 0xFD, 0xFF)


def _grid(size: int) -> tuple[np.ndarray, np.ndarray]:
    axis = (np.arange(size, dtype=np.float64) + 0.5) * (CANVAS / size)
    return np.meshgrid(axis, axis)


def _coverage(distance: np.ndarray, scale: float) -> np.ndarray:
    """Exact coverage anti-aliasing from a signed distance in design units."""
    return np.clip(0.5 - distance * scale, 0.0, 1.0)


def _mix(start: tuple[int, ...], end: tuple[int, ...], t: np.ndarray) -> np.ndarray:
    return np.stack(
        [np.interp(t, [0.0, 1.0], [start[channel] / 255.0, end[channel] / 255.0]) for channel in range(3)],
        axis=-1,
    )


def _ellipse_distance(
    u: np.ndarray, v: np.ndarray, major: float, minor: float
) -> tuple[np.ndarray, np.ndarray]:
    """Signed distance to an axis-aligned ellipse plus the nearest point's parameter.

    Newton iteration refines the initial elliptic-angle guess, which keeps the
    stroke width exact all the way round instead of thinning at the orbit tips.
    """
    t = np.arctan2(v / minor, u / major)
    for _ in range(14):
        cos_t, sin_t = np.cos(t), np.sin(t)
        dx, dy = major * cos_t - u, minor * sin_t - v
        gradient = -dx * major * sin_t + dy * minor * cos_t
        curvature = (
            major * major * sin_t * sin_t
            - dx * major * cos_t
            + minor * minor * cos_t * cos_t
            - dy * minor * sin_t
        )
        step = np.clip(gradient / np.where(np.abs(curvature) < 1e-12, 1e-12, curvature), -0.35, 0.35)
        t = t - step
    cos_t, sin_t = np.cos(t), np.sin(t)
    distance = np.hypot(major * cos_t - u, minor * sin_t - v)
    inside = (u / major) ** 2 + (v / minor) ** 2 < 1.0
    return np.where(inside, -distance, distance), t


def _orbit_point(angle: float, t: float) -> tuple[float, float]:
    """Design-space point on an orbit, t in degrees measured from its electron."""
    theta, param = radians(angle), radians(t)
    u, v = ORBIT_MAJOR * cos(param), ORBIT_MINOR * sin(param)
    cos_a, sin_a = cos(theta), sin(theta)
    return EMBLEM[0] + u * cos_a - v * sin_a, EMBLEM[1] + u * sin_a + v * cos_a


def _orbit_coverage(
    px: np.ndarray, py: np.ndarray, angle: float, stroke: float, scale: float
) -> np.ndarray:
    """Coverage of one open orbit: an elliptical arc with round caps."""
    theta = radians(angle)
    cos_a, sin_a = cos(theta), sin(theta)
    u = (px - EMBLEM[0]) * cos_a + (py - EMBLEM[1]) * sin_a
    v = -(px - EMBLEM[0]) * sin_a + (py - EMBLEM[1]) * cos_a

    # Cheap first-order distance selects the band around the orbit; the exact
    # distance is only needed where a stroke can actually land.
    level = np.sqrt((u / ORBIT_MAJOR) ** 2 + (v / ORBIT_MINOR) ** 2)
    slope = np.sqrt((u / ORBIT_MAJOR**2) ** 2 + (v / ORBIT_MINOR**2) ** 2) / np.maximum(level, 1e-6)
    coarse = np.abs((level - 1.0) / np.maximum(slope, 1e-6))
    band = (level > 0.5) & (coarse < stroke + 8.0)
    coverage = np.zeros(px.shape, dtype=np.float64)
    if not band.any():
        return coverage

    ub, vb = u[band], v[band]
    distance, parameter = _ellipse_distance(ub, vb, ORBIT_MAJOR, ORBIT_MINOR)
    drawn = np.mod(np.degrees(parameter), 360.0) <= ORBIT_SWEEP
    start = np.hypot(ub - ORBIT_MAJOR, vb)
    end = np.hypot(
        ub - ORBIT_MAJOR * cos(radians(ORBIT_SWEEP)), vb - ORBIT_MINOR * sin(radians(ORBIT_SWEEP))
    )
    arc = np.where(drawn, np.abs(distance), np.minimum(start, end))
    coverage[band] = _coverage(arc - stroke / 2.0, scale)
    return coverage


def _disc(
    px: np.ndarray, py: np.ndarray, x: float, y: float, radius: float, scale: float
) -> tuple[np.ndarray, np.ndarray]:
    """Coverage of a disc plus its normalised radius, for the subtle inner shading."""
    normalized = np.hypot(px - x, py - y) / radius
    return _coverage(normalized * radius - radius, scale), np.clip(normalized, 0.0, 1.0)


def render(size: int, *, stroke: float, electron: float, nucleus: float) -> np.ndarray:
    """Return the artwork as premultiplied float RGBA in the range 0..1."""
    scale = size / CANVAS
    px, py = _grid(size)
    alpha = _coverage(np.hypot(px - CENTER[0], py - CENTER[1]) - RADIUS, scale)

    # Charcoal medallion: the core stays perfectly flat so the whole field reads
    # as one neutral charcoal, and only the last few percent ease into the rim.
    radial = np.hypot(px - CENTER[0], py - CENTER[1]) / RADIUS
    color = _mix(BACKGROUND_CORE, BACKGROUND_RIM, np.clip((radial - 0.86) / 0.14, 0.0, 1.0) ** 2)

    # Orbits, drawn as open arcs so each electron keeps a clean break beside it.
    orbits = np.zeros(px.shape, dtype=np.float64)
    for angle in ELECTRON_ANGLES:
        orbits = np.maximum(orbits, _orbit_coverage(px, py, angle, stroke, scale))
    orbit_shade = np.clip(np.hypot(px - EMBLEM[0], py - EMBLEM[1]) / ORBIT_MAJOR, 0.0, 1.0)

    # Electrons riding the orbit tips, and the nucleus.
    electrons = np.zeros(px.shape, dtype=np.float64)
    electron_shade = np.ones(px.shape, dtype=np.float64)
    for angle in ELECTRON_ANGLES:
        x, y = _orbit_point(angle, 0.0)
        coverage, shade = _disc(px, py, x, y, electron, scale)
        electrons = np.maximum(electrons, coverage)
        electron_shade = np.minimum(electron_shade, shade)
    # A flat inner plateau keeps each electron's peak exactly ELECTRON_CORE; the
    # shading only whispers in over the outer rim of the disc.
    electron_shade = np.clip((electron_shade - 0.45) / 0.55, 0.0, 1.0)
    core, _ = _disc(px, py, CENTER[0], CENTER[1], nucleus, scale)

    # No bloom: the strokes must stay crisp and calm against a clean charcoal
    # field, so every rendered pixel lands on the calibrated palette above.
    color += (_mix(ORBIT_INNER, ORBIT_OUTER, orbit_shade) - color) * orbits[..., None]
    color += (np.array(NUCLEUS, dtype=np.float64) / 255.0 - color) * core[..., None]
    color += (_mix(ELECTRON_CORE, ELECTRON_RIM, electron_shade) - color) * electrons[..., None]

    return np.concatenate([color * alpha[..., None], alpha[..., None]], axis=-1)


def to_premultiplied(image: Image.Image) -> np.ndarray:
    """Convert an 8-bit RGBA image to premultiplied float RGBA in the range 0..1."""
    rgba = np.asarray(image.convert("RGBA"), dtype=np.float64) / 255.0
    return np.concatenate([rgba[..., :3] * rgba[..., 3:], rgba[..., 3:]], axis=-1)


def to_image(premultiplied: np.ndarray, size: int) -> Image.Image:
    """Box-reduce premultiplied float RGBA to an 8-bit RGBA image.

    The master is already supersampled with exact coverage anti-aliasing, so an
    exact area average is the correct reduction. A ringing kernel (Lanczos or
    bicubic) would overshoot at every stroke edge and drag rendered pixels off
    the palette, which is precisely what the calm orbit colours must not do.
    """
    channels = [
        np.asarray(
            Image.fromarray(premultiplied[..., index].astype(np.float32)).resize(
                (size, size), Image.Resampling.BOX
            ),
            dtype=np.float64,
        )
        for index in range(4)
    ]
    reduced = np.stack(channels, axis=-1)
    alpha = np.clip(reduced[..., 3], 0.0, 1.0)
    rgb = reduced[..., :3] / np.maximum(alpha[..., None], 1e-6)
    rgba = np.concatenate([np.clip(rgb, 0.0, 1.0), alpha[..., None]], axis=-1)
    return Image.fromarray(np.round(rgba * 255.0).astype(np.uint8), "RGBA")


def png_bytes(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, "PNG", optimize=True)
    return buffer.getvalue()


def publish_build(frames: list[Image.Image]) -> None:
    """Write build/icon.png (byte-identical to resources/icon.png) and build/icon.ico."""
    BUILD.mkdir(parents=True, exist_ok=True)
    (BUILD / "icon.png").write_bytes(ICON.read_bytes())
    frames[-1].save(BUILD / "icon.ico", sizes=ICO_SIZES, append_images=frames[:-1])


def main() -> None:
    if "--reuse" in sys.argv[1:]:
        with Image.open(ICON) as icon:
            if icon.format != "PNG" or icon.mode != "RGBA" or min(icon.size) < 256:
                raise SystemExit(f"{ICON} must be an RGBA PNG at least 256x256 pixels")
            source = to_premultiplied(icon)
        publish_build([to_image(source, size) for size, _ in ICO_SIZES])
        print("Rebuilt build/icon.png and build/icon.ico from resources/icon.png")
        return

    master = render(MASTER, stroke=ORBIT_STROKE, electron=ELECTRON_RADIUS, nucleus=NUCLEUS_RADIUS)
    ICON.write_bytes(png_bytes(to_image(master, 256)))
    # The 32px tray keeps the same artwork with a slightly bolder emblem so the
    # three orbits stay legible at that size.
    TRAY.write_bytes(
        png_bytes(
            to_image(
                render(
                    MASTER,
                    stroke=ORBIT_STROKE * 1.3,
                    electron=ELECTRON_RADIUS * 1.05,
                    nucleus=NUCLEUS_RADIUS * 1.15,
                ),
                32,
            )
        )
    )
    publish_build([to_image(master, size) for size, _ in ICO_SIZES])
    print("Wrote resources/icon.png, resources/tray.png, build/icon.png and build/icon.ico")


if __name__ == "__main__":
    main()
