"""Local companion HTTP bridge so the NovaLaunch GitHub Pages UI can search and download via yt-dlp."""

from __future__ import annotations

import argparse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import sys
import threading
import time
from typing import Any, Optional
from urllib.parse import urlparse
import uuid


SCRIPT_DIR = Path(__file__).resolve().parent
SIBLING_APP_DIR = SCRIPT_DIR.parent / "yt-search-downloader"
if SIBLING_APP_DIR.is_dir() and str(SIBLING_APP_DIR) not in sys.path:
    sys.path.insert(0, str(SIBLING_APP_DIR))

try:
    import downloader as yt_engine  # type: ignore[import-not-found]
    HAS_SIBLING_ENGINE = True
except ImportError:
    yt_engine = None
    HAS_SIBLING_ENGINE = False

import yt_dlp  # noqa: E402


JOBS_LOCK = threading.Lock()
JOBS: dict[str, dict[str, Any]] = {}


def _cors_headers(handler: BaseHTTPRequestHandler) -> None:
    origin = handler.headers.get("Origin") or "*"
    handler.send_header("Access-Control-Allow-Origin", origin)
    handler.send_header("Vary", "Origin")
    handler.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    handler.send_header("Access-Control-Allow-Headers", "Content-Type")
    handler.send_header("Access-Control-Allow-Private-Network", "true")


def _send_json(handler: BaseHTTPRequestHandler, status: int, payload: dict[str, Any]) -> None:
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    _cors_headers(handler)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def _is_http_url(text: str) -> bool:
    parsed = urlparse(text.strip())
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def _fallback_search(query: str, max_results: int = 10) -> list[dict[str, Any]]:
    cleaned = query.strip()
    if not cleaned:
        return []
    direct = _is_http_url(cleaned)
    target = cleaned if direct else f"ytsearch{max_results}:{cleaned}"
    opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": not direct,
        "skip_download": True,
        "noplaylist": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(target, download=False)
    if not info:
        return []
    entries = info.get("entries")
    items = [e for e in entries if e] if entries is not None else [info]
    results = []
    for item in items:
        vid = str(item.get("id") or "")
        url = item.get("webpage_url") or item.get("url") or ""
        if url and not str(url).startswith("http") and vid:
            url = f"https://www.youtube.com/watch?v={vid}"
        elif not url and vid:
            url = f"https://www.youtube.com/watch?v={vid}"
        thumb = item.get("thumbnail") or (f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg" if vid else "")
        dur = item.get("duration")
        dur_text = "Live / Unknown"
        if isinstance(dur, (int, float)):
            total = max(0, int(round(dur)))
            h, rem = divmod(total, 3600)
            m, s = divmod(rem, 60)
            dur_text = f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"
        results.append(
            {
                "video_id": vid,
                "title": str(item.get("title") or "Untitled video"),
                "url": str(url),
                "channel": str(item.get("channel") or item.get("uploader") or "Unknown channel"),
                "duration_seconds": float(dur) if dur is not None else None,
                "duration_text": dur_text,
                "view_count_text": "",
                "thumbnail_url": str(thumb or ""),
            }
        )
    return results


def _search(query: str, max_results: int = 10) -> list[dict[str, Any]]:
    if HAS_SIBLING_ENGINE and yt_engine is not None:
        items = yt_engine.search_youtube(query, max_results=max_results)
        return [
            {
                "video_id": r.video_id,
                "title": r.title,
                "url": r.url,
                "channel": r.channel,
                "duration_seconds": r.duration_seconds,
                "duration_text": r.duration_text,
                "view_count_text": r.view_count_text,
                "thumbnail_url": r.thumbnail_url or "",
            }
            for r in items
        ]
    return _fallback_search(query, max_results=max_results)


def _fallback_download(
    job_id: str,
    url: str,
    quality_label: str,
    stream_mode_label: str,
    trim_start: str,
    trim_end: str,
) -> tuple[Path, Optional[Path]]:
    mode_map = {
        "Video + Audio": "video_audio",
        "Video Only": "video_only",
        "Audio Only": "audio_only",
    }
    height_map = {"720p": 720, "1080p": 1080, "2K (1440p)": 1440, "4K (2160p)": 2160}
    mode = mode_map.get(stream_mode_label, "video_audio")
    height = height_map.get(quality_label, 1080)
    out_dir = Path.home() / ("Music" if mode == "audio_only" else "Videos")
    out_dir.mkdir(parents=True, exist_ok=True)

    final_path: Optional[Path] = None

    def update_job(**fields: Any) -> None:
        with JOBS_LOCK:
            if job_id in JOBS:
                JOBS[job_id].update(fields)

    def hook(data: dict[str, Any]) -> None:
        nonlocal final_path
        if JOBS.get(job_id, {}).get("cancelled"):
            raise RuntimeError("Cancelled by user.")
        status = str(data.get("status") or "")
        fn = str(data.get("filename") or "")
        if fn and status == "finished" and Path(fn).exists():
            final_path = Path(fn)
        if status == "downloading":
            total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
            dl = data.get("downloaded_bytes") or 0
            pct = (dl / total * 100.0) if total else 0.0
            update_job(
                status="downloading",
                percent=round(min(max(pct, 0.0), 100.0), 1),
                speed=f"{(data.get('speed') or 0) / 1_048_576:.2f} MB/s" if data.get("speed") else "--",
                eta=str(data.get("eta") or "--"),
                filename=Path(fn).name if fn else "",
            )
        elif status == "finished":
            update_job(status="processing", percent=100.0, filename=Path(fn).name if fn else "")

    fmt = (
        "ba/b"
        if mode == "audio_only"
        else f"bv*[height<={height}][ext=mp4]/bv*[height<={height}]/b[height<={height}]"
        if mode == "video_only"
        else f"bv*[height<={height}][ext=mp4]+ba[ext=m4a]/bv*[height<={height}]+ba/b[height<={height}]/b"
    )
    opts: dict[str, Any] = {
        "outtmpl": str(out_dir / "%(title).110B [%(id)s].%(ext)s"),
        "windowsfilenames": True,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "format": fmt,
        "progress_hooks": [hook],
    }
    if mode == "video_audio":
        opts["merge_output_format"] = "mp4"
    elif mode == "audio_only":
        opts["postprocessors"] = [
            {"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "192"}
        ]
    if trim_start or trim_end:
        from yt_dlp.utils import download_range_func

        def parse_ts(v: str) -> float:
            if not v:
                return 0.0
            parts = v.split(":")
            if len(parts) == 1:
                return float(parts[0])
            if len(parts) == 2:
                return int(parts[0]) * 60 + float(parts[1])
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])

        s_sec = parse_ts(trim_start) if trim_start else 0.0
        e_sec = parse_ts(trim_end) if trim_end else float("inf")
        opts["download_ranges"] = download_range_func(None, [(s_sec, e_sec)])
        opts["force_keyframes_at_cuts"] = True

    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
        if final_path is None and info:
            prepared = Path(ydl.prepare_filename(info))
            if mode == "audio_only":
                mp3 = prepared.with_suffix(".mp3")
                if mp3.exists():
                    final_path = mp3
            elif mode == "video_audio":
                mp4 = prepared.with_suffix(".mp4")
                if mp4.exists():
                    final_path = mp4
            if final_path is None and prepared.exists():
                final_path = prepared

    return out_dir, final_path


def _run_download_job(
    job_id: str,
    url: str,
    quality_label: str,
    stream_mode_label: str,
    trim_start: str,
    trim_end: str,
) -> None:
    def update_job(**fields: Any) -> None:
        with JOBS_LOCK:
            if job_id in JOBS:
                JOBS[job_id].update(fields)

    try:
        if HAS_SIBLING_ENGINE and yt_engine is not None:
            trim_range = None
            if trim_start or trim_end:
                start_sec = yt_engine.parse_timestamp(trim_start) if trim_start else 0.0
                if not trim_end:
                    raise ValueError("Please enter a Trim End time when trimming.")
                end_sec = yt_engine.parse_timestamp(trim_end)
                trim_range = (start_sec, end_sec)

            out_dir = yt_engine.default_dir_for_stream_mode(stream_mode_label)

            def on_progress(snap: Any) -> None:
                update_job(
                    status=snap.status,
                    percent=round(snap.percent, 1),
                    speed=snap.speed_text,
                    eta=snap.eta_text,
                    filename=snap.filename,
                )

            def is_cancelled() -> bool:
                with JOBS_LOCK:
                    return bool(JOBS.get(job_id, {}).get("cancelled"))

            saved_dir, final_file = yt_engine.download_video(
                url=url,
                output_dir=out_dir,
                quality_label=quality_label,
                stream_mode_label=stream_mode_label,
                on_progress=on_progress,
                is_cancelled=is_cancelled,
                trim_range=trim_range,
            )
        else:
            saved_dir, final_file = _fallback_download(
                job_id, url, quality_label, stream_mode_label, trim_start, trim_end
            )

        update_job(
            status="completed",
            percent=100.0,
            speed="--",
            eta="00:00",
            output_dir=str(saved_dir),
            filepath=str(final_file) if final_file else "",
            filename=final_file.name if final_file else JOBS[job_id].get("filename", ""),
        )
    except Exception as exc:  # noqa: BLE001
        with JOBS_LOCK:
            was_cancelled = bool(JOBS.get(job_id, {}).get("cancelled"))
        update_job(
            status="cancelled" if was_cancelled else "error",
            error=str(exc),
        )


class BridgeHandler(BaseHTTPRequestHandler):
    """HTTP request handler for local YouTube search and download bridge."""

    server_version = "NovaLaunchBridge/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(HTTPStatus.NO_CONTENT)
        _cors_headers(self)
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            ffmpeg_ok = bool(yt_engine.find_ffmpeg_location()) if (HAS_SIBLING_ENGINE and yt_engine) else False
            _send_json(
                self,
                HTTPStatus.OK,
                {
                    "ok": True,
                    "engine": "yt-search-downloader" if HAS_SIBLING_ENGINE else "yt-dlp",
                    "yt_dlp_version": getattr(yt_dlp.version, "__version__", "unknown"),
                    "ffmpeg_available": ffmpeg_ok,
                },
            )
            return

        if parsed.path.startswith("/api/jobs/"):
            job_id = parsed.path.removeprefix("/api/jobs/").strip("/")
            with JOBS_LOCK:
                job = dict(JOBS.get(job_id) or {})
            if not job:
                _send_json(self, HTTPStatus.NOT_FOUND, {"error": "Job not found."})
                return
            job.pop("filepath", None)
            _send_json(self, HTTPStatus.OK, job)
            return

        if parsed.path.startswith("/api/file/"):
            job_id = parsed.path.removeprefix("/api/file/").strip("/")
            with JOBS_LOCK:
                job = dict(JOBS.get(job_id) or {})
            filepath_str = str(job.get("filepath") or "")
            file_path = Path(filepath_str) if filepath_str else None
            if not file_path or not file_path.is_file():
                _send_json(self, HTTPStatus.NOT_FOUND, {"error": "Downloaded file is not available."})
                return
            mime, _ = mimetypes.guess_type(str(file_path))
            size = file_path.stat().st_size
            self.send_response(HTTPStatus.OK)
            _cors_headers(self)
            self.send_header("Content-Type", mime or "application/octet-stream")
            self.send_header("Content-Disposition", f'attachment; filename="{file_path.name}"')
            self.send_header("Content-Length", str(size))
            self.end_headers()
            with file_path.open("rb") as fh:
                while True:
                    chunk = fh.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            return

        _send_json(self, HTTPStatus.NOT_FOUND, {"error": "Unknown endpoint."})

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        try:
            length = int(self.headers.get("Content-Length") or "0")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            body = json.loads(raw.decode("utf-8"))
        except Exception:  # noqa: BLE001
            _send_json(self, HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body."})
            return

        if parsed.path == "/api/search":
            query = str(body.get("query") or "").strip()
            max_results = min(max(int(body.get("max_results") or 9), 1), 20)
            if not query:
                _send_json(self, HTTPStatus.BAD_REQUEST, {"error": "Query cannot be empty."})
                return
            try:
                results = _search(query, max_results=max_results)
                _send_json(self, HTTPStatus.OK, {"results": results})
            except Exception as exc:  # noqa: BLE001
                _send_json(self, HTTPStatus.BAD_GATEWAY, {"error": str(exc)})
            return

        if parsed.path == "/api/download":
            url = str(body.get("url") or "").strip()
            if not _is_http_url(url):
                _send_json(self, HTTPStatus.BAD_REQUEST, {"error": "A valid http/https video URL is required."})
                return
            quality = str(body.get("quality") or "1080p")
            stream_mode = str(body.get("stream_mode") or "Video + Audio")
            trim_start = str(body.get("trim_start") or "").strip()
            trim_end = str(body.get("trim_end") or "").strip()

            job_id = uuid.uuid4().hex[:12]
            with JOBS_LOCK:
                JOBS[job_id] = {
                    "job_id": job_id,
                    "status": "starting",
                    "percent": 0.0,
                    "speed": "--",
                    "eta": "--",
                    "filename": "",
                    "output_dir": "",
                    "filepath": "",
                    "error": "",
                    "cancelled": False,
                    "created_at": time.time(),
                }
            worker = threading.Thread(
                target=_run_download_job,
                args=(job_id, url, quality, stream_mode, trim_start, trim_end),
                daemon=True,
            )
            worker.start()
            _send_json(self, HTTPStatus.ACCEPTED, {"job_id": job_id})
            return

        if parsed.path.startswith("/api/cancel/"):
            job_id = parsed.path.removeprefix("/api/cancel/").strip("/")
            with JOBS_LOCK:
                if job_id not in JOBS:
                    _send_json(self, HTTPStatus.NOT_FOUND, {"error": "Job not found."})
                    return
                JOBS[job_id]["cancelled"] = True
            _send_json(self, HTTPStatus.OK, {"cancelled": True})
            return

        _send_json(self, HTTPStatus.NOT_FOUND, {"error": "Unknown endpoint."})


def main() -> None:
    parser = argparse.ArgumentParser(description="Local yt-dlp web bridge for NovaLaunch.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), BridgeHandler)
    print(f"NovaLaunch yt-dlp bridge listening at http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
