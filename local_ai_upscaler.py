"""Video2X-style native PC AI upscaler for images and full videos using Real-ESRGAN x4v3 ONNX.

Uses your local GPU (CUDA / DirectML if onnxruntime-gpu/directml is installed) or CPU + FFmpeg.
Usage:
  pip install onnxruntime pillow numpy
  python local_ai_upscaler.py input.mp4 --res 4k
  python local_ai_upscaler.py photo.jpg --res 4k
"""

from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.request

import numpy as np
import onnxruntime as ort
from PIL import Image


MODEL_URL = "https://oajdeeptturbo.github.io/models/realesr-general-x4v3.onnx"
TARGETS = {"2k": (2560, 1440), "4k": (3840, 2160)}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def ensure_model(model_path: Path) -> Path:
    if model_path.is_file() and model_path.stat().st_size > 1_000_000:
        return model_path
    model_path.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading Real-ESRGAN x4v3 ONNX model to {model_path}...")
    urllib.request.urlretrieve(MODEL_URL, model_path)
    return model_path


def create_session(model_path: Path) -> tuple[ort.InferenceSession, str]:
    available = ort.get_available_providers()
    preferred = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider") if p in available]
    if not preferred:
        preferred = available
    session = ort.InferenceSession(str(model_path), providers=preferred)
    active = session.get_providers()[0] if session.get_providers() else "CPUExecutionProvider"
    return session, active


def upscale_pil(session: ort.InferenceSession, img: Image.Image, max_w: int, max_h: int) -> Image.Image:
    input_name = session.get_inputs()[0].name
    output_name = session.get_outputs()[0].name
    rgb = img.convert("RGB")
    src_w, src_h = rgb.size

    max_in_w, max_in_h = max(64, max_w // 4), max(64, max_h // 4)
    if src_w > max_in_w or src_h > max_in_h:
        ratio = min(max_in_w / src_w, max_in_h / src_h)
        rgb = rgb.resize((max(2, int(round(src_w * ratio))), max(2, int(round(src_h * ratio)))), Image.Resampling.LANCZOS)
        src_w, src_h = rgb.size

    arr = np.asarray(rgb, dtype=np.float32) / 255.0
    out_w, out_h = src_w * 4, src_h * 4
    out_arr = np.zeros((out_h, out_w, 3), dtype=np.uint8)

    tile, pad = 256, 12
    for y0 in range(0, src_h, tile):
        for x0 in range(0, src_w, tile):
            x1, y1 = min(x0 + tile, src_w), min(y0 + tile, src_h)
            px0, py0 = max(0, x0 - pad), max(0, y0 - pad)
            px1, py1 = min(src_w, x1 + pad), min(src_h, y1 + pad)
            chw = np.transpose(arr[py0:py1, px0:px1, :], (2, 0, 1))[None, ...]
            pred = session.run([output_name], {input_name: chw})[0][0]
            hwc = np.clip(np.transpose(pred, (1, 2, 0)) * 255.0, 0.0, 255.0).astype(np.uint8)
            cx0, cy0 = (x0 - px0) * 4, (y0 - py0) * 4
            out_arr[y0 * 4 : y1 * 4, x0 * 4 : x1 * 4, :] = hwc[cy0 : cy0 + (y1 - y0) * 4, cx0 : cx0 + (x1 - x0) * 4, :]

    result = Image.fromarray(out_arr, mode="RGB")
    if out_w < max_w and out_h < max_h:
        ratio = min(max_w / out_w, max_h / out_h)
        result = result.resize(
            (max(2, int(round((out_w * ratio) / 2) * 2)), max(2, int(round((out_h * ratio) / 2) * 2))),
            Image.Resampling.LANCZOS,
        )
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Video2X-style local AI 4K upscaler (Real-ESRGAN x4v3).")
    parser.add_argument("input", type=Path, help="Input image or video file")
    parser.add_argument("--res", choices=("2k", "4k"), default="4k", help="Target resolution")
    parser.add_argument("--output", type=Path, default=None, help="Optional output path")
    args = parser.parse_args()

    src = args.input.resolve()
    if not src.is_file():
        raise SystemExit(f"Input file not found: {src}")

    model_path = ensure_model(Path(__file__).resolve().parent / "models" / "realesr-general-x4v3.onnx")
    session, provider = create_session(model_path)
    print(f"Using ONNX provider: {provider}")
    max_w, max_h = TARGETS[args.res]

    if src.suffix.lower() in IMAGE_EXTS:
        dst = args.output or src.with_name(f"{src.stem}_{args.res}_ai.png")
        with Image.open(src) as im:
            upscale_pil(session, im, max_w, max_h).save(dst, format="PNG")
        print(f"Saved: {dst}")
        return

    if shutil.which("ffmpeg") is None:
        raise SystemExit("FFmpeg is required on PATH for video upscaling.")

    dst = args.output or src.with_name(f"{src.stem}_{args.res}_ai.mp4")
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        in_dir, out_dir = tmp_dir / "in", tmp_dir / "out"
        in_dir.mkdir()
        out_dir.mkdir()
        subprocess.run(["ffmpeg", "-y", "-i", str(src), str(in_dir / "f_%06d.png")], check=True)
        frames = sorted(in_dir.glob("f_*.png"))
        for idx, fp in enumerate(frames, start=1):
            with Image.open(fp) as im:
                upscale_pil(session, im, max_w, max_h).save(out_dir / fp.name, format="PNG")
            if idx % 10 == 0 or idx == len(frames):
                print(f"Upscaled frame {idx}/{len(frames)}")
        subprocess.run(
            [
                "ffmpeg", "-y", "-i", str(out_dir / "f_%06d.png"), "-i", str(src),
                "-map", "0:v:0", "-map", "1:a?", "-c:v", "libx264", "-preset", "medium", "-crf", "18",
                "-c:a", "copy", "-pix_fmt", "yuv420p", str(dst),
            ],
            check=True,
        )
    print(f"Saved 4K AI video: {dst}")


if __name__ == "__main__":
    main()
