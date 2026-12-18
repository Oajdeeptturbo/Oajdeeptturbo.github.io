# NovaLaunch Backend (`FastAPI` + `yt-dlp` + `FFmpeg`)

This directory powers the cloud backend for [https://oajdeeptturbo.github.io/](https://oajdeeptturbo.github.io/), ready to deploy on **Render** (`render.yaml` + `backend/Dockerfile`) or any Docker/Linux host.

## How It Works
1. A visitor opens [https://oajdeeptturbo.github.io/](https://oajdeeptturbo.github.io/).
2. They paste a YouTube URL (or search YouTube) and choose Stream Mode, Quality (`720p`–`4K`), and optional Trim Start/End.
3. The website sends the HTTPS request to your Render backend (`https://<your-service>.onrender.com`).
4. The backend executes `yt-dlp` on-demand, merges audio + video (or extracts MP3 / trims clips) using `ffmpeg`, and cleans up temporary files after `FILE_TTL_SECONDS` (15 minutes).
5. The backend delivers the finished file directly to the visitor's browser via `/api/file/{job_id}`.

## Deploy to Render (Free Tier)
1. Open [https://dashboard.render.com/](https://dashboard.render.com/) and sign in with GitHub (`Oajdeeptturbo`).
2. Click **New + → Blueprint** (or **New + → Web Service**) and select your **`Oajdeeptturbo/Oajdeeptturbo.github.io`** repository.
3. Render automatically reads `../render.yaml` (`runtime: docker`, `dockerfilePath: ./backend/Dockerfile`, `plan: free`, `healthCheckPath: /api/health`).
4. Once deployed, copy your Render URL (for example `https://novalaunch-ytdlp-api.onrender.com`).
5. Test `https://<your-service>.onrender.com/api/health` (note: Render Free services spin down after 15 minutes of inactivity and take ~30–50 seconds to wake on the first request).
6. Paste that HTTPS URL into `CLOUD_BACKEND_URL` in `../script.js`, commit, and push to `main` so every visitor connects automatically.

## Safeguards (Configured in `render.yaml`)
- **CORS:** Restricted to `https://oajdeeptturbo.github.io`.
- **URL Validation:** Allows only YouTube hosts and blocks private/loopback/reserved IPs.
- **Memory & Storage Protection:** `MAX_CONCURRENT_DOWNLOADS=1`, `MAX_FILESIZE_MB=250`, and automatic temp cleanup every 60s (`FILE_TTL_SECONDS=900`).
- **Rate Limiting:** 20 searches/minute and 6 downloads/10 minutes per client IP.
