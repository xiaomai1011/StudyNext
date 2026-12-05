"""Generate the Windows build icons from resources/icon.png.

Usage: python scripts/generate-icons.py
Requires Pillow. The existing resources/tray.png is kept as the tray artwork.
"""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
SOURCE = ROOT / "resources" / "icon.png"
ICO_SIZES = [(size, size) for size in (16, 24, 32, 48, 64, 128, 256)]


def main() -> None:
    try:
        source_bytes = SOURCE.read_bytes()
    except FileNotFoundError:
        raise SystemExit(f"Canonical icon is missing: {SOURCE}") from None

    with Image.open(BytesIO(source_bytes)) as icon:
        if icon.format != "PNG" or icon.mode != "RGBA" or min(icon.size) < 256:
            raise SystemExit(f"{SOURCE} must be an RGBA PNG at least 256x256 pixels")

        frames = [icon.resize(size, Image.Resampling.LANCZOS) for size in ICO_SIZES]
        BUILD.mkdir(parents=True, exist_ok=True)
        frames[-1].save(BUILD / "icon.ico", sizes=ICO_SIZES, append_images=frames[:-1])
        (BUILD / "icon.png").write_bytes(source_bytes)

    print("Wrote build/icon.png and build/icon.ico from resources/icon.png")


if __name__ == "__main__":
    main()
