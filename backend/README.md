# NovaLaunch Google Cloud Backend (`FastAPI` + `yt-dlp` + `FFmpeg`)

This directory hosts the 24/7 backend for [https://oajdeeptturbo.github.io/](https://oajdeeptturbo.github.io/) on a Google Cloud Compute Engine `e2-micro` VM in `us-central1`.

## Architecture
- **Frontend:** Static site on GitHub Pages (`https://oajdeeptturbo.github.io/`).
- **Reverse Proxy & HTTPS:** Caddy listening on `:80` and `:443` with automatic Let's Encrypt TLS certificates.
- **API Process:** `uvicorn main:app` bound strictly to `127.0.0.1:8080`, managed by `systemd` (`novalaunch-api.service`) so it starts on boot and auto-restarts on crash.
- **On-Demand Media Processing:** `yt-dlp` and `ffmpeg` run only when a user submits a search or download request, writing to `/tmp/novalaunch_dl/<job_id>` and cleaning up automatically after `FILE_TTL_SECONDS` (default 15 minutes).

## Cost & Free Tier Breakdown (Important)
Use Google account **`oajdeept9@gmail.com`** for all Google Cloud Console, Billing, and Developer Program steps.

| Resource | Configuration | Cost Status |
|---|---|---|
| VM | `e2-micro` in `us-central1` (Iowa) | **Always Free** (1 non-preemptible `e2-micro`/month across `us-central1`, `us-west1`, `us-east1`) |
| Boot Disk | 30 GB **Standard Persistent Disk (`pd-standard`)** | **Always Free** (up to 30 GB HDD; do not use `pd-balanced` or `pd-ssd`) |
| External IPv4 | 1 ephemeral/static IPv4 attached 24/7 | **Paid (~$3.65/month)** — Always Free does *not* include external IPv4 addresses |
| Internet Egress | Premium Tier from `us-central1` | **1 GB/month free**, then **~$0.12/GB** |

### Google AI Pro ($10/month) & Cloud Billing
- Your **Google AI Pro** subscription includes **$10/month** in developer credits (claimable in [Google AI Studio](https://aistudio.google.com/) / Google Developer Program under `oajdeept9@gmail.com`).
- Note that AI Pro monthly credits are primarily scoped to **Gemini API / GenAI developer tooling**, whereas Compute Engine IPv4 and egress charges bill to your **Google Cloud Billing account** (covered by the **$300 90-day Free Trial** if your billing account is new, or your linked billing balance).
- Always create a **Billing Budget & Alert** (e.g., `$5` threshold with alerts at `50%`, `90%`, `100%`) in **Cloud Console → Billing → Budgets & alerts** before exposing the endpoint publicly.

## Quick Deployment Steps (using `oajdeept9@gmail.com`)

1. **Authenticate `gcloud` CLI** (never commit credentials into this repo):
   ```powershell
   gcloud auth login oajdeept9@gmail.com
   gcloud projects create novalaunch-yt-backend --name="NovaLaunch Backend"
   gcloud config set project novalaunch-yt-backend
   ```
2. **Link Billing & Enable Compute Engine API** in Cloud Console (requires your manual billing authorization):
   ```powershell
   gcloud services enable compute.googleapis.com
   ```
3. **Create the Always Free `e2-micro` VM in `us-central1`:**
   ```powershell
   gcloud compute instances create novalaunch-vm `
     --zone=us-central1-a `
     --machine-type=e2-micro `
     --image-family=ubuntu-2404-lts-amd64 `
     --image-project=ubuntu-os-cloud `
     --boot-disk-size=30GB `
     --boot-disk-type=pd-standard `
     --tags=novalaunch-web
   ```
4. **Open HTTPS/HTTP Firewall Rules (only ports 80 & 443):**
   ```powershell
   gcloud compute firewall-rules create allow-novalaunch-https `
     --allow=tcp:80,tcp:443 `
     --target-tags=novalaunch-web `
     --source-ranges=0.0.0.0/0
   ```
5. **Copy `backend/` to the VM and run `setup_vm.sh`:**
   ```powershell
   gcloud compute scp --recurse .\backend novalaunch-vm:~/backend --zone=us-central1-a
   gcloud compute ssh novalaunch-vm --zone=us-central1-a --command="sudo bash ~/backend/deploy/setup_vm.sh"
   ```
6. **Verify & Monitor:**
   ```bash
   sudo systemctl status novalaunch-api caddy
   sudo journalctl -u novalaunch-api -f
   curl -fsS https://<VM_IP>.sslip.io/api/health
   ```
7. **Connect Frontend:** Update `CLOUD_BACKEND_URL` in `../script.js` to `https://<VM_IP>.sslip.io`, commit, and push to `main`.
