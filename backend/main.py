"""24/7 FastAPI backend for NovaLaunch / YT Unlocked on Google Compute Engine.

Runs continuously under systemd; yt-dlp and FFmpeg execute only on user requests.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
import ipaddress
import logging
import mimetypes
import os
from pathlib import Path
import re
import shutil
import socket
import threading
import time
from typing import Any, Optional
from urllib.parse import urlparse
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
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
    for origin in os.getenv(
        "ALLOWED_ORIGINS",
        "https://oajdeeptturbo.github.io",
    ).split(",")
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
BACKEND_LABEL = os.getenv("BACKEND_LABEL", "Cloud Server")
MAX_CONCURRENT_DOWNLOADS = _env_int("MAX_CONCURRENT_DOWNLOADS", 2, minimum=1)
MAX_FILESIZE_MB = _env_int("MAX_FILESIZE_MB", 300, minimum=10)
MAX_FILESIZE_BYTES = MAX_FILESIZE_MB * 1024 * 1024
FILE_TTL_SECONDS = _env_int("FILE_TTL_SECONDS", 900, minimum=60)
SEARCH_RATE_LIMIT = _env_int("SEARCH_RATE_LIMIT_PER_MIN", 20, minimum=1)
DOWNLOAD_RATE_LIMIT = _env_int("DOWNLOAD_RATE_LIMIT_PER_10MIN", 6, minimum=1)
MAX_SEARCH_RESULTS = _env_int("MAX_SEARCH_RESULTS", 10, minimum=1)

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

_JOB_ID_RE = re.compile(r"^[a-f0-9]{12}$")


class DownloadCancelled(Exception):
    """Raised inside yt-dlp progress hook when a download is cancelled."""


class SearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=240)
    max_results: int = Field(default=10, ge=1, le=20)


class DownloadRequest(BaseModel):
    url: str = Field(..., min_length=8, max_length=500)
    quality: str = Field(default="1080p")
    stream_mode: str = Field(default="Video + Audio")
    trim_start: str = Field(default="", max_length=20)
    trim_end: str = Field(default="", max_length=20)


@dataclass
class RateBucket:
    events: deque[float]


_RATE_LOCK = threading.Lock()
_SEARCH_BUCKETS: dict[str, RateBucket] = defaultdict(lambda: RateBucket(deque()))
_DOWNLOAD_BUCKETS: dict[str, RateBucket] = defaultdict(lambda: RateBucket(deque()))

_JOBS_LOCK = threading.Lock()
_JOBS: dict[str, dict[str, Any]] = {}
_DOWNLOAD_SEMAPHORE = threading.Semaphore(MAX_CONCURRENT_DOWNLOADS)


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

    # Reject any hostname that resolves to private, loopback, or reserved IPs (SSRF guard).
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


def _detect_js_runtimes() -> dict[str, dict[str, str]]:
    runtimes: dict[str, dict[str, str]] = {}
    for name in ("node", "deno", "bun"):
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


def _execute_download(
    job_id: str,
    url: str,
    quality: str,
    stream_mode: str,
    trim_start: str,
    trim_end: str,
) -> None:
    job_dir = TEMP_ROOT / job_id
    acquired = _DOWNLOAD_SEMAPHORE.acquire(timeout=120)
    if not acquired:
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
        info: Any = None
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
                logger.info("Retrying %s with fallback client strategy (%d)", job_id, idx + 1)

        if last_exc is not None:
            raise last_exc

        if final_file is None or not final_file.is_file():
            raise RuntimeError("Download finished without an output file.")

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
        logger.info("Job %s completed (%s, %d bytes)", job_id, final_file.name, size)
    except DownloadCancelled:
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_job(job_id, status="cancelled", error="Download cancelled by user.")
        logger.info("Job %s cancelled", job_id)
    except Exception as exc:  # noqa: BLE001
        shutil.rmtree(job_dir, ignore_errors=True)
        friendly = _friendly_ytdlp_error(exc)
        _update_job(job_id, status="error", error=friendly)
        logger.warning("Job %s failed: %s", job_id, friendly)
    finally:
        _DOWNLOAD_SEMAPHORE.release()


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
        if expired:
            logger.info("Cleaned up %d expired job directories", len(expired))


@asynccontextmanager
async def lifespan(_: FastAPI):
    TEMP_ROOT.mkdir(parents=True, exist_ok=True)
    cleanup_task = asyncio.create_task(_cleanup_loop())
    logger.info(
        "NovaLaunch API started (allowed_origins=%s, max_concurrent=%d, max_mb=%d)",
        ALLOWED_ORIGINS,
        MAX_CONCURRENT_DOWNLOADS,
        MAX_FILESIZE_MB,
    )
    try:
        yield
    finally:
        cleanup_task.cancel()
        shutil.rmtree(TEMP_ROOT, ignore_errors=True)


app = FastAPI(title="NovaLaunch yt-dlp Backend", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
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
        "engine": "gcp-fastapi-yt-dlp",
        "yt_dlp_version": getattr(yt_dlp.version, "__version__", "unknown"),
        "ffmpeg_available": _ffmpeg_available(),
        "js_runtimes": list(_detect_js_runtimes().keys()),
        "active_downloads": active,
        "max_concurrent_downloads": MAX_CONCURRENT_DOWNLOADS,
        "max_filesize_mb": MAX_FILESIZE_MB,
    }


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
        logger.warning("Search failed for query=%r: %s", payload.query, exc)
        raise HTTPException(status_code=502, detail=_friendly_ytdlp_error(exc)) from exc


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

    worker = threading.Thread(
        target=_execute_download,
        args=(job_id, validated_url, payload.quality, payload.stream_mode, payload.trim_start, payload.trim_end),
        daemon=True,
    )
    worker.start()
    return {"job_id": job_id}


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, Any]:
    if not _JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")
    with _JOBS_LOCK:
        job = dict(_JOBS.get(job_id) or {})
    if not job:
        raise HTTPException(status_code=404, detail="Download job not found or expired.")
    job.pop("filepath", None)
    return job


@app.post("/api/cancel/{job_id}")
def cancel_job(job_id: str) -> dict[str, bool]:
    if not _JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")
    with _JOBS_LOCK:
        if job_id not in _JOBS:
            raise HTTPException(status_code=404, detail="Download job not found.")
        _JOBS[job_id]["cancelled"] = True
    return {"cancelled": True}


@app.get("/api/file/{job_id}")
def download_file(job_id: str) -> FileResponse:
    if not _JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="Invalid job ID.")
    with _JOBS_LOCK:
        job = dict(_JOBS.get(job_id) or {})
    if not job or job.get("status") != "completed":
        raise HTTPException(status_code=404, detail="Downloaded file is not ready or has expired.")

    file_path = Path(str(job.get("filepath") or "")).resolve()
    if not file_path.is_file() or TEMP_ROOT not in file_path.parents:
        raise HTTPException(status_code=404, detail="File no longer exists on server.")

    mime, _ = mimetypes.guess_type(str(file_path))
    return FileResponse(
        path=file_path,
        media_type=mime or "application/octet-stream",
        filename=file_path.name,
    )
