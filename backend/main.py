"""24/7 FastAPI cloud backend for NovaLaunch / YT Unlocked on Render & Linux.

Runs continuously; yt-dlp, FFmpeg, and Gemini API execute only on user requests.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
import gc
import importlib.util
import ipaddress
import json
import logging
import mimetypes
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import threading
import time
from typing import Any, Callable, Optional
from urllib.parse import urlparse
import uuid

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
import httpx
from pydantic import BaseModel, Field
import yt_dlp


logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("novalaunch.api")


def _env_int(name: str, default: int, minimum: int = 1) -> int:
    try:
        return max(minimum, int(os.getenv(name, str(default))))
    except ValueError:
        return default


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


ALLOWED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.getenv("ALLOWED_ORIGINS", "https://oajdeeptturbo.github.io").split(",")
    if origin.strip()
]
if _env_bool("ALLOW_LOCAL_ORIGINS", default=False):
    for local_origin in ("http://localhost:8000", "http://127.0.0.1:8000"):
        if local_origin not in ALLOWED_ORIGINS:
            ALLOWED_ORIGINS.append(local_origin)

ALLOWED_VIDEO_HOSTS = {
    host.strip().lower()
    for host in os.getenv(
        "ALLOWED_VIDEO_HOSTS",
        "youtube.com,www.youtube.com,m.youtube.com,music.youtube.com,youtu.be",
    ).split(",")
    if host.strip()
}

TEMP_ROOT = Path(os.getenv("TEMP_DOWNLOAD_DIR", "/tmp/novalaunch_dl")).resolve()
BACKEND_LABEL = os.getenv("BACKEND_LABEL", "Render Cloud")
MAX_CONCURRENT_DOWNLOADS = _env_int("MAX_CONCURRENT_DOWNLOADS", 1, minimum=1)
MAX_FILESIZE_MB = _env_int("MAX_FILESIZE_MB", 250, minimum=10)
MAX_FILESIZE_BYTES = MAX_FILESIZE_MB * 1024 * 1024
MAX_UPLOAD_MB = _env_int("MAX_UPLOAD_MB", 100, minimum=5)
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
FILE_TTL_SECONDS = _env_int("FILE_TTL_SECONDS", 900, minimum=60)
SEARCH_RATE_LIMIT = _env_int("SEARCH_RATE_LIMIT_PER_MIN", 20, minimum=1)
DOWNLOAD_RATE_LIMIT = _env_int("DOWNLOAD_RATE_LIMIT_PER_10MIN", 6, minimum=1)
MEDIA_RATE_LIMIT = _env_int("MEDIA_RATE_LIMIT_PER_10MIN", 8, minimum=1)
CONTACT_RATE_LIMIT = _env_int("CONTACT_RATE_LIMIT_PER_10MIN", 5, minimum=1)
AI_RATE_LIMIT = _env_int("AI_RATE_LIMIT_PER_10MIN", 10, minimum=1)
MAX_SEARCH_RESULTS = _env_int("MAX_SEARCH_RESULTS", 10, minimum=1)

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()
CONTACT_WEBHOOK_URL = os.getenv("CONTACT_WEBHOOK_URL", "").strip()
AI_UPSCALE_MODEL_PATH = Path(
    os.getenv(
        "AI_UPSCALE_MODEL_PATH",
        str(Path(__file__).resolve().parent.parent / "models" / "realesr-general-x4v3.onnx"),
    )
).resolve()
_ORT_SESSION_LOCK = threading.Lock()
_ORT_SESSION: Any = None

QUALITY_HEIGHTS = {
    "720p": 720,
    "1080p": 1080,
    "2K (1440p)": 1440,
    "4K (2160p)": 2160,
}

STREAM_MODES = {
    "Video + Audio": "video_audio",
    "Video Only": "video_only",
    "Audio Only": "audio_only",
}

ALLOWED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
ALLOWED_MEDIA_EXTENSIONS = {
    ".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v",
    ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg",
}
MEDIA_OPERATIONS = {"trim", "extract-mp3", "compress", "mute", "convert-mp4"}
AI_MODES = {"titles-tags", "description-chapters", "hook-outline"}
UPSCALE_TARGETS = {"2k": (2560, 1440), "4k": (3840, 2160)}
UPSCALE_SHARPEN = {
    "low": "unsharp=3:3:0.45:3:3:0.2",
    "medium": "unsharp=5:5:0.85:3:3:0.35",
    "high": "unsharp=5:5:1.2:5:5:0.5",
}

_JOB_ID_RE = re.compile(r"^[a-f0-9]{12}$")
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


class DownloadCancelled(Exception):
    """Raised inside yt-dlp progress hook when a job is cancelled."""


class SearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=240)
    max_results: int = Field(default=10, ge=1, le=20)


class DownloadRequest(BaseModel):
    url: str = Field(..., min_length=8, max_length=500)
    quality: str = Field(default="1080p")
    stream_mode: str = Field(default="Video + Audio")
    trim_start: str = Field(default="", max_length=20)
    trim_end: str = Field(default="", max_length=20)


class ContactRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    email: str = Field(..., min_length=5, max_length=150)
    message: str = Field(default="", max_length=1000)


class AiGenerateRequest(BaseModel):
    topic: str = Field(..., min_length=2, max_length=400)
    mode: str = Field(default="titles-tags")
    tone: str = Field(default="Clear & Engaging", max_length=60)


@dataclass
class RateBucket:
    events: deque[float]


_RATE_LOCK = threading.Lock()
_SEARCH_BUCKETS: dict[str, RateBucket] = defaultdict(lambda: RateBucket(deque()))
_DOWNLOAD_BUCKETS: dict[str, RateBucket] = defaultdict(lambda: RateBucket(deque()))
_MEDIA_BUCKETS: dict[str, RateBucket] = defaultdict(lambda: RateBucket(deque()))
_CONTACT_BUCKETS: dict[str, RateBucket] = defaultdict(lambda: RateBucket(deque()))
_AI_BUCKETS: dict[str, RateBucket] = defaultdict(lambda: RateBucket(deque()))

_JOBS_LOCK = threading.Lock()
_JOBS: dict[str, dict[str, Any]] = {}
_STATS_LOCK = threading.Lock()
_STATS = {"jobs_completed": 0, "waitlist_count": 0}
_WORK_SEMAPHORE = threading.Semaphore(MAX_CONCURRENT_DOWNLOADS)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("X-Forwarded-For", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _enforce_rate_limit(
    buckets: dict[str, RateBucket],
    client_ip: str,
    limit: int,
    window_seconds: int,
    action_label: str,
) -> None:
    now = time.monotonic()
    with _RATE_LOCK:
        bucket = buckets[client_ip]
        while bucket.events and (now - bucket.events[0]) > window_seconds:
            bucket.events.popleft()
        if len(bucket.events) >= limit:
            raise HTTPException(
                status_code=429,
                detail=f"Rate limit exceeded for {action_label}. Please wait a moment and try again.",
            )
        bucket.events.append(now)


def _validate_supported_url(raw_url: str) -> str:
    cleaned = raw_url.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Please enter a valid http/https YouTube URL.")

    hostname = (parsed.hostname or "").lower()
    if hostname not in ALLOWED_VIDEO_HOSTS:
        allowed = ", ".join(sorted(ALLOWED_VIDEO_HOSTS))
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported URL host '{hostname}'. Allowed hosts: {allowed}.",
        )

    try:
        infos = socket.getaddrinfo(hostname, None)
        for info in infos:
            ip_obj = ipaddress.ip_address(info[4][0])
            if (
                ip_obj.is_private
                or ip_obj.is_loopback
                or ip_obj.is_link_local
                or ip_obj.is_reserved
                or ip_obj.is_multicast
            ):
                raise HTTPException(status_code=400, detail="Target host resolves to a restricted network.")
    except socket.gaierror as exc:
        raise HTTPException(status_code=502, detail="Could not resolve video host DNS.") from exc

    return cleaned


def _parse_timestamp(value: str) -> float:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Timestamp cannot be empty.")
    if re.fullmatch(r"\d+(\.\d+)?", cleaned):
        return float(cleaned)
    parts = cleaned.split(":")
    if len(parts) == 2:
        return int(parts[0]) * 60 + float(parts[1])
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    raise ValueError(f"Invalid timestamp '{value}'. Use SS, MM:SS, or HH:MM:SS.")


def _format_duration(seconds: Optional[float | int]) -> str:
    if seconds is None:
        return "Live / Unknown"
    total = max(0, int(round(seconds)))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def _format_views(view_count: Optional[int]) -> str:
    if view_count is None:
        return ""
    if view_count >= 1_000_000_000:
        return f"{view_count / 1_000_000_000:.1f}B views"
    if view_count >= 1_000_000:
        return f"{view_count / 1_000_000:.1f}M views"
    if view_count >= 1_000:
        return f"{view_count / 1_000:.1f}K views"
    return f"{view_count} views"


def _format_speed(speed_bps: Optional[float]) -> str:
    if not speed_bps:
        return "--"
    if speed_bps >= 1_048_576:
        return f"{speed_bps / 1_048_576:.2f} MB/s"
    if speed_bps >= 1024:
        return f"{speed_bps / 1024:.1f} KB/s"
    return f"{speed_bps:.0f} B/s"


def _ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


def _ai_upscaler_available() -> bool:
    return (
        AI_UPSCALE_MODEL_PATH.is_file()
        and importlib.util.find_spec("onnxruntime") is not None
        and importlib.util.find_spec("PIL") is not None
        and importlib.util.find_spec("numpy") is not None
    )


def _get_ort_session() -> Any:
    global _ORT_SESSION
    if _ORT_SESSION is not None:
        return _ORT_SESSION
    with _ORT_SESSION_LOCK:
        if _ORT_SESSION is not None:
            return _ORT_SESSION
        import onnxruntime as ort  # noqa: PLC0415

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.enable_mem_pattern = False
        opts.enable_cpu_mem_arena = False
        _ORT_SESSION = ort.InferenceSession(
            str(AI_UPSCALE_MODEL_PATH),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        return _ORT_SESSION


def _ai_upscale_pil_image(
    src_img: Any,
    max_w: int,
    max_h: int,
    on_progress: Optional[Callable[[float], None]] = None,
) -> Any:
    import numpy as np  # noqa: PLC0415
    from PIL import Image  # noqa: PLC0415

    session = _get_ort_session()
    input_name = session.get_inputs()[0].name
    output_name = session.get_outputs()[0].name

    rgb = src_img.convert("RGB")
    src_w, src_h = rgb.size

    # Cap base input so 4x Real-ESRGAN lands cleanly at or below target 4K/2K dimensions
    max_in_w = max(64, max_w // 4)
    max_in_h = max(64, max_h // 4)
    if src_w > max_in_w or src_h > max_in_h:
        ratio = min(max_in_w / src_w, max_in_h / src_h)
        rgb = rgb.resize(
            (max(2, int(round(src_w * ratio))), max(2, int(round(src_h * ratio)))),
            Image.Resampling.LANCZOS,
        )
        src_w, src_h = rgb.size

    arr = np.asarray(rgb, dtype=np.float32) / 255.0
    out_w, out_h = src_w * 4, src_h * 4
    out_arr = np.zeros((out_h, out_w, 3), dtype=np.uint8)

    tile = 160
    pad = 8
    tiles_x = (src_w + tile - 1) // tile
    tiles_y = (src_h + tile - 1) // tile
    total_tiles = max(1, tiles_x * tiles_y)
    done = 0

    for ty in range(tiles_y):
        for tx in range(tiles_x):
            x0 = tx * tile
            y0 = ty * tile
            x1 = min(x0 + tile, src_w)
            y1 = min(y0 + tile, src_h)

            px0 = max(0, x0 - pad)
            py0 = max(0, y0 - pad)
            px1 = min(src_w, x1 + pad)
            py1 = min(src_h, y1 + pad)

            patch = arr[py0:py1, px0:px1, :]
            chw = np.transpose(patch, (2, 0, 1))[None, ...]
            pred = session.run([output_name], {input_name: chw})[0][0]
            pred_hwc = np.clip(np.transpose(pred, (1, 2, 0)) * 255.0, 0.0, 255.0).astype(np.uint8)

            crop_x0 = (x0 - px0) * 4
            crop_y0 = (y0 - py0) * 4
            crop_x1 = crop_x0 + (x1 - x0) * 4
            crop_y1 = crop_y0 + (y1 - y0) * 4

            out_arr[y0 * 4 : y1 * 4, x0 * 4 : x1 * 4, :] = pred_hwc[crop_y0:crop_y1, crop_x0:crop_x1, :]
            done += 1
            if on_progress:
                on_progress(done / total_tiles)

    result = Image.fromarray(out_arr, mode="RGB")
    if out_w < max_w and out_h < max_h:
        ratio = min(max_w / out_w, max_h / out_h)
        final_w = max(2, int(round((out_w * ratio) / 2) * 2))
        final_h = max(2, int(round((out_h * ratio) / 2) * 2))
        result = result.resize((final_w, final_h), Image.Resampling.LANCZOS)

    del arr, out_arr
    gc.collect()
    return result


def _detect_js_runtimes() -> dict[str, dict[str, str]]:
    runtimes: dict[str, dict[str, str]] = {}
    for name in ("deno", "node", "bun"):
        found = shutil.which(name)
        if found:
            runtimes[name] = {"path": found}
    return runtimes


def _friendly_ytdlp_error(exc: Exception) -> str:
    msg = str(exc)
    lower = msg.lower()
    if "file is larger than max-filesize" in lower or "max_filesize" in lower:
        return f"Video exceeds the {MAX_FILESIZE_MB} MB server limit. Try a lower resolution or trim range."
    if "video unavailable" in lower or "private video" in lower or "members-only" in lower:
        return "This video is unavailable, private, or restricted."
    if "unsupported url" in lower:
        return "Unsupported URL. Please provide a valid YouTube video link."
    if "failed to extract any player response" in lower or "sign in to confirm" in lower:
        return (
            "YouTube blocked stream extraction from this cloud datacenter IP. "
            "Use YouTube Search + HD Thumbnail here, or download full videos with YT Unlocked on your PC."
        )
    if "timed out" in lower or "temporary failure" in lower or "403" in lower:
        return "Network error or upstream YouTube rejection while fetching the video. Please try again."
    return msg.splitlines()[0][:240] if msg else "Download failed."


def _run_search(query: str, max_results: int) -> list[dict[str, Any]]:
    cleaned = query.strip()
    parsed = urlparse(cleaned)
    is_direct_url = parsed.scheme in {"http", "https"} and bool(parsed.netloc)
    target = _validate_supported_url(cleaned) if is_direct_url else f"ytsearch{max_results}:{cleaned}"

    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": not is_direct_url,
        "skip_download": True,
        "noplaylist": True,
        "socket_timeout": 15,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(target, download=False)

    if not info:
        return []

    entries = info.get("entries")
    raw_items = [item for item in entries if item] if entries is not None else [info]
    results: list[dict[str, Any]] = []
    for item in raw_items[:max_results]:
        vid = str(item.get("id") or "")
        url = str(item.get("webpage_url") or item.get("url") or "")
        if url and not url.startswith("http") and vid:
            url = f"https://www.youtube.com/watch?v={vid}"
        elif not url and vid:
            url = f"https://www.youtube.com/watch?v={vid}"

        thumb = item.get("thumbnail")
        if not thumb:
            thumbs = item.get("thumbnails") or []
            if thumbs:
                thumb = thumbs[-1].get("url") or thumbs[0].get("url")
        if not thumb and vid:
            thumb = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"

        results.append(
            {
                "video_id": vid,
                "title": str(item.get("title") or "Untitled video"),
                "url": url,
                "channel": str(item.get("channel") or item.get("uploader") or "Unknown channel"),
                "duration_seconds": float(item["duration"]) if item.get("duration") is not None else None,
                "duration_text": _format_duration(item.get("duration")),
                "view_count_text": _format_views(item.get("view_count")),
                "thumbnail_url": str(thumb or ""),
            }
        )
    return results


def _build_format_selector(height: int, mode: str, has_ffmpeg: bool) -> str:
    if mode == "audio_only":
        return "ba/b" if has_ffmpeg else "ba[ext=m4a]/ba/b"
    if mode == "video_only":
        return f"bv*[height<={height}][ext=mp4]/bv*[height<={height}]/b[height<={height}]"
    if has_ffmpeg:
        return (
            f"bv*[height<={height}][ext=mp4]+ba[ext=m4a]/"
            f"bv*[height<={height}]+ba/"
            f"b[height<={height}]/b"
        )
    return f"b[height<={height}][ext=mp4]/b[height<={height}]/b"


def _update_job(job_id: str, **fields: Any) -> None:
    with _JOBS_LOCK:
        if job_id in _JOBS:
            _JOBS[job_id].update(fields)


def _mark_completed(job_id: str, final_file: Path) -> None:
    size = final_file.stat().st_size
    if size > MAX_FILESIZE_BYTES:
        raise ValueError(f"Output file ({size // (1024 * 1024)} MB) exceeds {MAX_FILESIZE_MB} MB limit.")
    _update_job(
        job_id,
        status="completed",
        percent=100.0,
        speed="--",
        eta="00:00",
        filename=final_file.name,
        filepath=str(final_file),
        filesize_bytes=size,
        completed_at=time.time(),
        output_dir=BACKEND_LABEL,
    )
    with _STATS_LOCK:
        _STATS["jobs_completed"] += 1
    logger.info("Job %s completed (%s, %d bytes)", job_id, final_file.name, size)


def _execute_download(
    job_id: str,
    url: str,
    quality: str,
    stream_mode: str,
    trim_start: str,
    trim_end: str,
) -> None:
    job_dir = TEMP_ROOT / job_id
    if not _WORK_SEMAPHORE.acquire(timeout=120):
        _update_job(job_id, status="error", error="Server is busy. Please try again in a minute.")
        return

    try:
        with _JOBS_LOCK:
            if _JOBS.get(job_id, {}).get("cancelled"):
                _update_job(job_id, status="cancelled", error="Download cancelled.")
                return

        job_dir.mkdir(parents=True, exist_ok=True)
        has_ffmpeg = _ffmpeg_available()
        mode = STREAM_MODES.get(stream_mode, "video_audio")
        height = QUALITY_HEIGHTS.get(quality, 1080)

        trim_range: Optional[tuple[float, float]] = None
        if trim_start or trim_end:
            start_sec = _parse_timestamp(trim_start) if trim_start else 0.0
            if not trim_end:
                raise ValueError("Please provide a Trim End timestamp when trimming.")
            end_sec = _parse_timestamp(trim_end)
            if end_sec <= start_sec:
                raise ValueError("Trim End must be greater than Trim Start.")
            if not has_ffmpeg:
                raise RuntimeError("FFmpeg is required on the server to trim media.")
            trim_range = (start_sec, end_sec)

        last_name = ""
        final_file: Optional[Path] = None

        def progress_hook(data: dict[str, Any]) -> None:
            nonlocal last_name, final_file
            with _JOBS_LOCK:
                if _JOBS.get(job_id, {}).get("cancelled"):
                    raise DownloadCancelled("Download cancelled by user.")

            status = str(data.get("status") or "")
            fn = str(data.get("filename") or "")
            if fn:
                last_name = Path(fn).name
                if status == "finished" and Path(fn).is_file():
                    final_file = Path(fn)

            if status == "downloading":
                total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
                if total and total > MAX_FILESIZE_BYTES:
                    raise ValueError(f"File exceeds {MAX_FILESIZE_MB} MB limit.")
                dl = data.get("downloaded_bytes") or 0
                pct = (dl / total * 100.0) if total else 0.0
                _update_job(
                    job_id,
                    status="downloading",
                    percent=round(min(max(pct, 0.0), 100.0), 1),
                    speed=_format_speed(data.get("speed")),
                    eta=_format_duration(data.get("eta")) if data.get("eta") is not None else "--",
                    filename=last_name,
                )
            elif status == "finished":
                _update_job(
                    job_id,
                    status="processing",
                    percent=100.0,
                    speed="--",
                    eta="00:00",
                    filename=last_name,
                )

        def postprocessor_hook(data: dict[str, Any]) -> None:
            nonlocal final_file
            if data.get("status") == "finished":
                info = data.get("info_dict") or {}
                fp = info.get("filepath") or data.get("filepath")
                if fp and Path(fp).is_file():
                    final_file = Path(fp)

        opts: dict[str, Any] = {
            "outtmpl": str(job_dir / "%(title).90B [%(id)s].%(ext)s"),
            "windowsfilenames": True,
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "retries": 2,
            "fragment_retries": 3,
            "socket_timeout": 20,
            "max_filesize": MAX_FILESIZE_BYTES,
            "format": _build_format_selector(height, mode, has_ffmpeg),
            "progress_hooks": [progress_hook],
            "postprocessor_hooks": [postprocessor_hook],
            "remote_components": {"ejs:github"},
        }
        js_runtimes = _detect_js_runtimes()
        if js_runtimes:
            opts["js_runtimes"] = js_runtimes
        if has_ffmpeg:
            if mode == "video_audio":
                opts["merge_output_format"] = "mp4"
            elif mode == "audio_only":
                opts["postprocessors"] = [
                    {"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "192"}
                ]
        if trim_range is not None:
            from yt_dlp.utils import download_range_func  # noqa: PLC0415

            opts["download_ranges"] = download_range_func(None, [trim_range])
            opts["force_keyframes_at_cuts"] = True

        client_strategies: list[Optional[list[str]]] = [
            None,
            ["web", "web_safari"],
            ["tv", "web_embedded"],
            ["android_vr", "ios", "mweb"],
        ]
        last_exc: Optional[Exception] = None
        for idx, clients in enumerate(client_strategies):
            attempt_opts = dict(opts)
            if clients is not None:
                attempt_opts["extractor_args"] = {"youtube": {"player_client": clients}}
            try:
                with yt_dlp.YoutubeDL(attempt_opts) as ydl:
                    if idx > 0:
                        try:
                            ydl.cache.remove()
                        except Exception:  # noqa: BLE001
                            pass
                    info = ydl.extract_info(url, download=True)
                    if final_file is None or not final_file.is_file():
                        if info:
                            prepared = Path(ydl.prepare_filename(info))
                            for candidate in (
                                prepared.with_suffix(".mp3") if mode == "audio_only" else prepared.with_suffix(".mp4"),
                                prepared,
                            ):
                                if candidate.is_file():
                                    final_file = candidate
                                    break
                        if final_file is None:
                            files = [p for p in job_dir.iterdir() if p.is_file() and not p.name.endswith(".part")]
                            if files:
                                final_file = max(files, key=lambda p: p.stat().st_size)
                last_exc = None
                break
            except DownloadCancelled:
                raise
            except yt_dlp.utils.DownloadError as exc:
                last_exc = exc
                msg_low = str(exc).lower()
                retryable = any(
                    token in msg_low
                    for token in ("player response", "403", "forbidden", "sign in to confirm", "bot")
                )
                if not retryable or idx == len(client_strategies) - 1:
                    raise
                for part in job_dir.glob("*.part"):
                    part.unlink(missing_ok=True)

        if last_exc is not None:
            raise last_exc

        if final_file is None or not final_file.is_file():
            raise RuntimeError("Download finished without an output file.")

        _mark_completed(job_id, final_file)
    except DownloadCancelled:
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_job(job_id, status="cancelled", error="Download cancelled by user.")
    except Exception as exc:  # noqa: BLE001
        shutil.rmtree(job_dir, ignore_errors=True)
        friendly = _friendly_ytdlp_error(exc)
        _update_job(job_id, status="error", error=friendly)
        logger.warning("Job %s failed: %s", job_id, friendly)
    finally:
        _WORK_SEMAPHORE.release()


def _build_ffmpeg_args(
    src_path: Path,
    dst_path: Path,
    operation: str,
    start_sec: Optional[float],
    end_sec: Optional[float],
    target_height: int,
) -> list[str]:
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-threads", "1", "-filter_threads", "1"]
    if start_sec is not None:
        cmd.extend(["-ss", f"{start_sec:.3f}"])
    cmd.extend(["-i", str(src_path)])
    if end_sec is not None:
        duration = end_sec - (start_sec or 0.0)
        cmd.extend(["-t", f"{duration:.3f}"])

    if operation == "extract-mp3":
        cmd.extend(["-vn", "-acodec", "libmp3lame", "-q:a", "2", str(dst_path)])
    elif operation == "mute":
        if start_sec is not None or end_sec is not None:
            cmd.extend(["-an", "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-x264-params", "threads=1:ref=1:bframes=0", "-crf", "23", "-movflags", "+faststart", str(dst_path)])
        else:
            cmd.extend(["-an", "-c:v", "copy", str(dst_path)])
    elif operation == "compress":
        cmd.extend([
            "-vf", f"scale=-2:'min(ih,{target_height})'",
            "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
            "-x264-params", "threads=1:ref=1:bframes=0", "-crf", "28",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
            str(dst_path),
        ])
    elif operation == "convert-mp4":
        cmd.extend([
            "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
            "-x264-params", "threads=1:ref=1:bframes=0", "-crf", "23",
            "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
            str(dst_path),
        ])
    else:  # trim
        cmd.extend([
            "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
            "-x264-params", "threads=1:ref=1:bframes=0", "-crf", "23",
            "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
            str(dst_path),
        ])
    return cmd


def _execute_media_job(
    job_id: str,
    src_path: Path,
    operation: str,
    trim_start: str,
    trim_end: str,
    target_height: int,
) -> None:
    job_dir = src_path.parent
    if not _WORK_SEMAPHORE.acquire(timeout=120):
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_job(job_id, status="error", error="Server is busy. Please try again in a minute.")
        return

    try:
        if not _ffmpeg_available():
            raise RuntimeError("FFmpeg is not installed on the backend server.")

        start_sec: Optional[float] = _parse_timestamp(trim_start) if trim_start else None
        end_sec: Optional[float] = _parse_timestamp(trim_end) if trim_end else None
        if start_sec is not None and end_sec is not None and end_sec <= start_sec:
            raise ValueError("Trim End must be greater than Trim Start.")
        if operation == "trim" and start_sec is None and end_sec is None:
            raise ValueError("Please provide Trim Start and/or Trim End for trimming.")

        out_ext = ".mp3" if operation == "extract-mp3" else ".mp4"
        safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", src_path.stem).strip("._") or "media"
        dst_path = job_dir / f"{safe_stem}_{operation}{out_ext}"

        _update_job(job_id, status="processing", percent=45.0, filename=dst_path.name)
        cmd = _build_ffmpeg_args(src_path, dst_path, operation, start_sec, end_sec, target_height)
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=240, check=False)
        if proc.returncode != 0 or not dst_path.is_file():
            err_line = (proc.stderr or "FFmpeg processing failed.").strip().splitlines()[-1][:240]
            raise RuntimeError(err_line)

        src_path.unlink(missing_ok=True)
        _mark_completed(job_id, dst_path)
    except Exception as exc:  # noqa: BLE001
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_job(job_id, status="error", error=str(exc)[:240])
        logger.warning("Media job %s failed: %s", job_id, exc)
    finally:
        _WORK_SEMAPHORE.release()


def _execute_upscale_job(
    job_id: str,
    src_path: Path,
    is_image: bool,
    target_resolution: str,
    sharpen: str,
) -> None:
    job_dir = src_path.parent
    if not _WORK_SEMAPHORE.acquire(timeout=120):
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_job(job_id, status="error", error="Server is busy. Please try again in a minute.")
        return

    try:
        max_w, max_h = UPSCALE_TARGETS[target_resolution]
        safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", src_path.stem).strip("._") or "upscaled"
        out_ext = ".png" if is_image else ".mp4"
        dst_path = job_dir / f"{safe_stem}_{target_resolution}{out_ext}"
        use_ai = _ai_upscaler_available()

        if is_image and use_ai:
            from PIL import Image, ImageEnhance  # noqa: PLC0415

            _update_job(
                job_id,
                status="processing",
                percent=20.0,
                filename=dst_path.name,
                method="Real-ESRGAN x4v3 AI (ONNX)",
            )
            with Image.open(src_path) as im:
                upscaled = _ai_upscale_pil_image(
                    im,
                    max_w,
                    max_h,
                    on_progress=lambda frac: _update_job(job_id, percent=round(20.0 + frac * 70.0, 1)),
                )
            sharp_factor = {"low": 1.0, "medium": 1.12, "high": 1.25}.get(sharpen, 1.1)
            if sharp_factor > 1.0:
                upscaled = ImageEnhance.Sharpness(upscaled).enhance(sharp_factor)
            upscaled.save(dst_path, format="PNG", optimize=True)
            src_path.unlink(missing_ok=True)
            _mark_completed(job_id, dst_path)
            return

        if not _ffmpeg_available():
            raise RuntimeError("FFmpeg is not installed on the backend server.")

        method_label = "FFmpeg 4K Lanczos (Detail Enhance)"
        if not is_image and use_ai:
            method_label = "FFmpeg 4K Lanczos (uses Real-ESRGAN AI for images; Mode 2 GPU for video)"

        _update_job(job_id, status="processing", percent=40.0, filename=dst_path.name, method=method_label)
        unsharp_filter = UPSCALE_SHARPEN[sharpen]
        vf = (
            f"scale={max_w}:{max_h}:force_original_aspect_ratio=decrease:flags=lanczos,"
            f"pad=ceil(iw/2)*2:ceil(ih/2)*2,"
            f"{unsharp_filter}"
        )
        cmd = [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1",
            "-i", str(src_path), "-vf", vf,
        ]
        if is_image:
            cmd.extend(["-frames:v", "1", str(dst_path)])
        else:
            cmd.extend([
                "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
                "-x264-params", "threads=1:rc-lookahead=0:ref=1:bframes=0",
                "-crf", "22", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
                str(dst_path),
            ])

        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=240, check=False)
        if proc.returncode != 0 or not dst_path.is_file():
            err_line = (proc.stderr or "Upscaling failed.").strip().splitlines()[-1][:240]
            raise RuntimeError(err_line)

        src_path.unlink(missing_ok=True)
        _mark_completed(job_id, dst_path)
    except Exception as exc:  # noqa: BLE001
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_job(job_id, status="error", error=str(exc)[:240])
        logger.warning("Upscale job %s failed: %s", job_id, exc)
    finally:
        _WORK_SEMAPHORE.release()


async def _cleanup_loop() -> None:
    while True:
        await asyncio.sleep(60)
        now = time.time()
        expired: list[str] = []
        with _JOBS_LOCK:
            for job_id, job in _JOBS.items():
                age = now - float(job.get("completed_at") or job.get("created_at") or now)
                if job.get("status") in {"completed", "error", "cancelled"} and age > FILE_TTL_SECONDS:
                    expired.append(job_id)
            for job_id in expired:
                _JOBS.pop(job_id, None)

        for job_id in expired:
            shutil.rmtree(TEMP_ROOT / job_id, ignore_errors=True)


@asynccontextmanager
async def lifespan(_: FastAPI):
    TEMP_ROOT.mkdir(parents=True, exist_ok=True)
    submissions_file = TEMP_ROOT / "waitlist_submissions.jsonl"
    if submissions_file.is_file():
        with _STATS_LOCK:
            _STATS["waitlist_count"] = sum(1 for _ in submissions_file.open("r", encoding="utf-8"))
    cleanup_task = asyncio.create_task(_cleanup_loop())
    logger.info("NovaLaunch API started (origins=%s, ai_ready=%s)", ALLOWED_ORIGINS, bool(GEMINI_API_KEY))
    try:
        yield
    finally:
        cleanup_task.cancel()
        shutil.rmtree(TEMP_ROOT, ignore_errors=True)


app = FastAPI(title="NovaLaunch Cloud Backend", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=r"^(chrome|moz|edge)-extension://.*$",
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
    max_age=3600,
)


@app.get("/api/health")
def health() -> dict[str, Any]:
    with _JOBS_LOCK:
        active = sum(1 for j in _JOBS.values() if j.get("status") in {"starting", "downloading", "processing"})
    return {
        "ok": True,
        "engine": "render-fastapi-ffmpeg",
        "yt_dlp_version": getattr(yt_dlp.version, "__version__", "unknown"),
        "ffmpeg_available": _ffmpeg_available(),
        "js_runtimes": list(_detect_js_runtimes().keys()),
        "ai_configured": bool(GEMINI_API_KEY),
        "ai_upscaler_ready": _ai_upscaler_available(),
        "ai_upscaler_model": "realesr-general-x4v3" if _ai_upscaler_available() else "",
        "active_downloads": active,
        "max_concurrent_downloads": MAX_CONCURRENT_DOWNLOADS,
        "max_filesize_mb": MAX_FILESIZE_MB,
        "max_upload_mb": MAX_UPLOAD_MB,
    }


@app.get("/api/stats")
def stats() -> dict[str, Any]:
    with _STATS_LOCK:
        snapshot = dict(_STATS)
    snapshot["ai_configured"] = bool(GEMINI_API_KEY)
    return snapshot


@app.post("/api/search")
async def search(payload: SearchRequest, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(_SEARCH_BUCKETS, _client_ip(request), SEARCH_RATE_LIMIT, 60, "search")
    max_results = min(payload.max_results, MAX_SEARCH_RESULTS)
    try:
        results = await asyncio.to_thread(_run_search, payload.query, max_results)
        return {"results": results}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=_friendly_ytdlp_error(exc)) from exc


@app.get("/api/thumbnail/{video_id}")
async def download_thumbnail(video_id: str) -> Response:
    if not _VIDEO_ID_RE.match(video_id):
        raise HTTPException(status_code=400, detail="Invalid YouTube video ID.")

    candidates = [
        f"https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg",
        f"https://i.ytimg.com/vi/{video_id}/sddefault.jpg",
        f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
    ]
    async with httpx.AsyncClient(timeout=15.0) as client:
        for url in candidates:
            resp = await client.get(url)
            if resp.status_code == 200 and resp.content and len(resp.content) > 1000:
                return Response(
                    content=resp.content,
                    media_type="image/jpeg",
                    headers={
                        "Content-Disposition": f'attachment; filename="thumbnail_{video_id}.jpg"',
                        "Cache-Control": "public, max-age=3600",
                    },
                )
    raise HTTPException(status_code=404, detail="Thumbnail not found for that video ID.")


@app.post("/api/download", status_code=202)
def start_download(payload: DownloadRequest, request: Request) -> dict[str, str]:
    _enforce_rate_limit(_DOWNLOAD_BUCKETS, _client_ip(request), DOWNLOAD_RATE_LIMIT, 600, "downloads")
    validated_url = _validate_supported_url(payload.url)
    if payload.quality not in QUALITY_HEIGHTS:
        raise HTTPException(status_code=400, detail="Unsupported quality option.")
    if payload.stream_mode not in STREAM_MODES:
        raise HTTPException(status_code=400, detail="Unsupported stream mode.")

    job_id = uuid.uuid4().hex[:12]
    with _JOBS_LOCK:
        _JOBS[job_id] = {
            "job_id": job_id,
            "status": "starting",
            "percent": 0.0,
            "speed": "--",
            "eta": "--",
            "filename": "",
            "output_dir": BACKEND_LABEL,
            "filesize_bytes": 0,
            "error": "",
            "cancelled": False,
            "created_at": time.time(),
        }

    threading.Thread(
        target=_execute_download,
        args=(job_id, validated_url, payload.quality, payload.stream_mode, payload.trim_start, payload.trim_end),
        daemon=True,
    ).start()
    return {"job_id": job_id}


async def _save_upload_to_job(file: UploadFile, allowed_exts: set[str]) -> tuple[str, Path, str]:
    original_name = Path(file.filename or "upload.bin").name
    ext = Path(original_name).suffix.lower()
    if ext not in allowed_exts:
        raise HTTPException(status_code=400, detail=f"Unsupported file extension '{ext}'.")

    job_id = uuid.uuid4().hex[:12]
    job_dir = TEMP_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    src_path = job_dir / f"input{ext}"

    total_written = 0
    try:
        with src_path.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"Uploaded file exceeds the {MAX_UPLOAD_MB} MB limit.",
                    )
                out.write(chunk)
        if total_written == 0:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    except Exception:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    finally:
        await file.close()

    with _JOBS_LOCK:
        _JOBS[job_id] = {
            "job_id": job_id,
            "status": "starting",
            "percent": 15.0,
            "speed": "--",
            "eta": "--",
            "filename": original_name,
            "output_dir": BACKEND_LABEL,
            "filesize_bytes": 0,
            "error": "",
            "cancelled": False,
            "created_at": time.time(),
        }
    return job_id, src_path, ext


@app.post("/api/media/process", status_code=202)
async def process_uploaded_media(
    request: Request,
    file: UploadFile = File(...),
    operation: str = Form("trim"),
    trim_start: str = Form(""),
    trim_end: str = Form(""),
    target_height: int = Form(720),
) -> dict[str, str]:
    _enforce_rate_limit(_MEDIA_BUCKETS, _client_ip(request), MEDIA_RATE_LIMIT, 600, "FFmpeg studio")
    if operation not in MEDIA_OPERATIONS:
        raise HTTPException(status_code=400, detail="Unsupported media operation.")
    if target_height not in {480, 720, 1080}:
        raise HTTPException(status_code=400, detail="Target height must be 480, 720, or 1080.")

    job_id, src_path, _ = await _save_upload_to_job(file, ALLOWED_MEDIA_EXTENSIONS)
    threading.Thread(
        target=_execute_media_job,
        args=(job_id, src_path, operation, trim_start.strip(), trim_end.strip(), target_height),
        daemon=True,
    ).start()
    return {"job_id": job_id}


@app.post("/api/upscale", status_code=202)
async def upscale_media(
    request: Request,
    file: UploadFile = File(...),
    target_resolution: str = Form("4k"),
    sharpen: str = Form("medium"),
) -> dict[str, str]:
    _enforce_rate_limit(_MEDIA_BUCKETS, _client_ip(request), MEDIA_RATE_LIMIT, 600, "4K upscaler")
    res_key = target_resolution.lower().strip()
    sharp_key = sharpen.lower().strip()
    if res_key not in UPSCALE_TARGETS:
        raise HTTPException(status_code=400, detail="Target resolution must be '2k' or '4k'.")
    if sharp_key not in UPSCALE_SHARPEN:
        raise HTTPException(status_code=400, detail="Sharpen level must be 'low', 'medium', or 'high'.")

    allowed = ALLOWED_IMAGE_EXTENSIONS | {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}
    job_id, src_path, ext = await _save_upload_to_job(file, allowed)
    is_image = ext in ALLOWED_IMAGE_EXTENSIONS
    threading.Thread(
        target=_execute_upscale_job,
        args=(job_id, src_path, is_image, res_key, sharp_key),
        daemon=True,
    ).start()
    return {"job_id": job_id}


@app.post("/api/contact")
async def submit_contact(payload: ContactRequest, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(_CONTACT_BUCKETS, _client_ip(request), CONTACT_RATE_LIMIT, 600, "contact form")
    name = payload.name.strip()
    email = payload.email.strip()
    message = payload.message.strip()
    if not name or not _EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter your name and a valid email address.")

    TEMP_ROOT.mkdir(parents=True, exist_ok=True)
    record = {
        "id": uuid.uuid4().hex[:10],
        "name": name,
        "email": email,
        "message": message,
        "submitted_at": time.time(),
    }
    submissions_file = TEMP_ROOT / "waitlist_submissions.jsonl"
    with _STATS_LOCK:
        with submissions_file.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record) + "\n")
        _STATS["waitlist_count"] += 1
        total_count = _STATS["waitlist_count"]

    if CONTACT_WEBHOOK_URL:
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                await client.post(CONTACT_WEBHOOK_URL, json=record)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Contact webhook forward failed: %s", exc)

    return {
        "ok": True,
        "id": record["id"],
        "waitlist_count": total_count,
        "message": f"Thanks, {name}! Saved on Render backend (#{total_count}).",
    }


@app.post("/api/ai/generate")
async def ai_generate(payload: AiGenerateRequest, request: Request) -> dict[str, Any]:
    _enforce_rate_limit(_AI_BUCKETS, _client_ip(request), AI_RATE_LIMIT, 600, "AI generator")
    if payload.mode not in AI_MODES:
        raise HTTPException(status_code=400, detail="Unsupported AI mode.")
    if not GEMINI_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is not configured on Render yet. Add it in Render Dashboard -> Environment.",
        )

    prompts = {
        "titles-tags": (
            f"Generate 5 catchy YouTube video titles and 12 relevant SEO tags for this topic: "
            f"'{payload.topic.strip()}'. Tone: {payload.tone}. Keep formatting clean with Markdown bullets."
        ),
        "description-chapters": (
            f"Write a concise YouTube video description and example timestamped chapters for: "
            f"'{payload.topic.strip()}'. Tone: {payload.tone}."
        ),
        "hook-outline": (
            f"Write a strong 15-second opening hook and a 5-step video script outline for: "
            f"'{payload.topic.strip()}'. Tone: {payload.tone}."
        ),
    }

    endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
    try:
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(
                endpoint,
                headers={"x-goog-api-key": GEMINI_API_KEY, "Content-Type": "application/json"},
                json={"contents": [{"parts": [{"text": prompts[payload.mode]}]}]},
            )
        if resp.status_code >= 400:
            err_msg = f"Gemini API returned HTTP {resp.status_code}."
            try:
                err_detail = (resp.json().get("error") or {}).get("message")
                if err_detail:
                    err_msg = f"Gemini API ({resp.status_code}): {str(err_detail)[:220]}"
            except Exception:  # noqa: BLE001
                pass
            raise HTTPException(status_code=502, detail=err_msg)
        data = resp.json()
        candidates = data.get("candidates") or []
        parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
        text = "".join(str(p.get("text") or "") for p in parts).strip()
        if not text:
            raise HTTPException(status_code=502, detail="Gemini API returned an empty response.")
        return {"ok": True, "model": GEMINI_MODEL, "output": text}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"AI request failed: {exc}") from exc


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, Any]:
    if not _JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")
    with _JOBS_LOCK:
        job = dict(_JOBS.get(job_id) or {})
    if not job:
        raise HTTPException(status_code=404, detail="Job not found or expired.")
    job.pop("filepath", None)
    return job


@app.post("/api/cancel/{job_id}")
def cancel_job(job_id: str) -> dict[str, bool]:
    if not _JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")
    with _JOBS_LOCK:
        if job_id not in _JOBS:
            raise HTTPException(status_code=404, detail="Job not found.")
        _JOBS[job_id]["cancelled"] = True
    return {"cancelled": True}


_ALLOWED_RELEASE_ASSETS = {
    "YT-Unlocked-Setup.exe": "https://github.com/Oajdeeptturbo/Youtube-Video-downloader-free-YtUnlocked/releases/download/v1.0.4-beta/YT-Unlocked-Setup.exe",
    "YT.Unlocked.exe": "https://github.com/Oajdeeptturbo/Youtube-Video-downloader-free-YtUnlocked/releases/download/v1.0.4-beta/YT.Unlocked.exe",
}


@app.api_route("/downloads/{filename}", methods=["GET", "HEAD"])
async def proxy_release_asset(filename: str, request: Request) -> Response:
    upstream_url = _ALLOWED_RELEASE_ASSETS.get(filename)
    if not upstream_url:
        raise HTTPException(status_code=404, detail="Release asset not found.")

    fwd_headers: dict[str, str] = {"User-Agent": "YT-Unlocked-Mirror/1.0"}
    range_hdr = request.headers.get("range")
    if range_hdr:
        fwd_headers["Range"] = range_hdr

    if request.method == "HEAD":
        async with httpx.AsyncClient(follow_redirects=True, timeout=30.0) as client:
            head_resp = await client.head(upstream_url, headers=fwd_headers)
        if head_resp.status_code >= 400:
            raise HTTPException(status_code=502, detail=f"Upstream returned HTTP {head_resp.status_code}")
        out_headers = {
            "Accept-Ranges": "bytes",
            "Content-Disposition": f'attachment; filename="{filename}"',
        }
        if head_resp.headers.get("content-length"):
            out_headers["Content-Length"] = head_resp.headers["content-length"]
        if head_resp.headers.get("etag"):
            out_headers["ETag"] = head_resp.headers["etag"]
        if head_resp.headers.get("last-modified"):
            out_headers["Last-Modified"] = head_resp.headers["last-modified"]
        return Response(
            status_code=head_resp.status_code,
            media_type="application/vnd.microsoft.portable-executable",
            headers=out_headers,
        )

    client = httpx.AsyncClient(follow_redirects=True, timeout=httpx.Timeout(30.0, read=120.0))
    stream_cm = client.stream("GET", upstream_url, headers=fwd_headers)
    upstream_resp = await stream_cm.__aenter__()
    if upstream_resp.status_code >= 400:
        await stream_cm.__aexit__(None, None, None)
        await client.aclose()
        raise HTTPException(status_code=502, detail=f"Upstream returned HTTP {upstream_resp.status_code}")

    out_headers = {
        "Accept-Ranges": "bytes",
        "Content-Disposition": f'attachment; filename="{filename}"',
    }
    for h_key in ("content-length", "content-range", "etag", "last-modified"):
        val = upstream_resp.headers.get(h_key)
        if val:
            out_headers[h_key.title()] = val

    async def _stream_chunks():
        try:
            async for chunk in upstream_resp.aiter_bytes(65536):
                yield chunk
        finally:
            await stream_cm.__aexit__(None, None, None)
            await client.aclose()

    return StreamingResponse(
        _stream_chunks(),
        status_code=upstream_resp.status_code,
        media_type="application/vnd.microsoft.portable-executable",
        headers=out_headers,
    )


@app.get("/api/file/{job_id}")
def download_file(job_id: str) -> FileResponse:
    if not _JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")
    with _JOBS_LOCK:
        job = dict(_JOBS.get(job_id) or {})
    if not job or job.get("status") != "completed":
        raise HTTPException(status_code=404, detail="Processed file is not ready or has expired.")

    file_path = Path(str(job.get("filepath") or "")).resolve()
    if not file_path.is_file() or TEMP_ROOT not in file_path.parents:
        raise HTTPException(status_code=404, detail="File no longer exists on server.")

    mime, _ = mimetypes.guess_type(str(file_path))
    return FileResponse(
        path=file_path,
        media_type=mime or "application/octet-stream",
        filename=file_path.name,
    )
