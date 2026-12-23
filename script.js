(() => {
  const root = document.documentElement;
  const themeToggle = document.getElementById("theme-toggle");
  const themeIcon = themeToggle?.querySelector(".theme-icon");
  const menuToggle = document.getElementById("menu-toggle");
  const navLinks = document.getElementById("nav-links");
  const yearSpan = document.getElementById("year");

  // Deployed Render HTTPS backend URL
  const CLOUD_BACKEND_URL = "https://novalaunch-ytdlp-api.onrender.com";
  const BACKEND_STORAGE_KEY = "novalaunch_backend_url";

  if (yearSpan) {
    yearSpan.textContent = String(new Date().getFullYear());
  }

  // Persist user theme preference
  const savedTheme = localStorage.getItem("theme");
  if (savedTheme === "light" || savedTheme === "dark") {
    root.setAttribute("data-theme", savedTheme);
  }

  const updateThemeIcon = () => {
    if (!themeIcon) return;
    const isLight = root.getAttribute("data-theme") === "light";
    themeIcon.textContent = isLight ? "☾" : "☀";
  };

  updateThemeIcon();

  themeToggle?.addEventListener("click", () => {
    const nextTheme = root.getAttribute("data-theme") === "light" ? "dark" : "light";
    root.setAttribute("data-theme", nextTheme);
    localStorage.setItem("theme", nextTheme);
    updateThemeIcon();
  });

  // Mobile navigation toggle
  menuToggle?.addEventListener("click", () => {
    const isOpen = navLinks?.classList.toggle("open") ?? false;
    menuToggle.setAttribute("aria-expanded", String(isOpen));
  });

  navLinks?.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      navLinks.classList.remove("open");
      menuToggle?.setAttribute("aria-expanded", "false");
    });
  });

  // Copy GitHub Pages live URL
  const copySiteBtn = document.getElementById("copy-site-url");
  const siteUrlLink = document.getElementById("site-url-link");
  copySiteBtn?.addEventListener("click", async () => {
    const url = siteUrlLink?.getAttribute("href") || "https://oajdeeptturbo.github.io/";
    try {
      await navigator.clipboard.writeText(url);
      copySiteBtn.textContent = "Copied!";
      setTimeout(() => {
        copySiteBtn.textContent = "Copy URL";
      }, 1800);
    } catch {
      copySiteBtn.textContent = "Copy Failed";
    }
  });

  // FAQ accordion
  document.querySelectorAll(".faq-question").forEach((button) => {
    button.addEventListener("click", () => {
      const expanded = button.getAttribute("aria-expanded") === "true";
      const answer = button.nextElementSibling;
      const plus = button.querySelector(".faq-plus");

      button.setAttribute("aria-expanded", String(!expanded));
      if (answer) {
        answer.hidden = expanded;
      }
      if (plus) {
        plus.textContent = expanded ? "+" : "−";
      }
    });
  });

  // Shared backend state & helpers
  const engineDot = document.getElementById("engine-dot");
  const engineTitle = document.getElementById("engine-status-title");
  const engineSub = document.getElementById("engine-status-sub");
  const engineUrlInput = document.getElementById("engine-url");
  const reconnectBtn = document.getElementById("reconnect-engine");

  const searchForm = document.getElementById("yt-search-form");
  const searchInput = document.getElementById("yt-search-input");
  const searchBtn = document.getElementById("yt-search-btn");
  const searchStatus = document.getElementById("yt-search-status");
  const resultsList = document.getElementById("yt-results");
  const resultsCount = document.getElementById("results-count");

  const selectedThumb = document.getElementById("selected-thumb");
  const selectedTitle = document.getElementById("selected-title");
  const selectedMeta = document.getElementById("selected-meta");
  const selectedLink = document.getElementById("selected-link");

  const modeChips = document.getElementById("mode-chips");
  const qualityChips = document.getElementById("quality-chips");
  const ytStartInput = document.getElementById("yt-start");
  const ytEndInput = document.getElementById("yt-end");

  const downloadBtn = document.getElementById("yt-download-btn");
  const thumbBtn = document.getElementById("yt-thumb-btn");
  const cancelBtn = document.getElementById("yt-cancel-btn");
  const saveLink = document.getElementById("dl-save-link");
  const progressWrap = document.getElementById("dl-progress-wrap");
  const progressStatus = document.getElementById("dl-progress-status");
  const progressPct = document.getElementById("dl-progress-pct");
  const progressFill = document.getElementById("dl-progress-fill");
  const progressMeta = document.getElementById("dl-progress-meta");
  const progressFile = document.getElementById("dl-progress-file");

  const ytOutput = document.getElementById("ytdlp-output");
  const copyBtn = document.getElementById("copy-ytdlp");
  const copyStatus = document.getElementById("copy-status");

  // FFmpeg Studio elements
  const mediaForm = document.getElementById("media-form");
  const mediaFileInput = document.getElementById("media-file-input");
  const mediaOpChips = document.getElementById("media-op-chips");
  const mediaStartInput = document.getElementById("media-start");
  const mediaEndInput = document.getElementById("media-end");
  const mediaHeightSelect = document.getElementById("media-height");
  const mediaProcessBtn = document.getElementById("media-process-btn");
  const mediaSaveLink = document.getElementById("media-save-link");
  const mediaProgressWrap = document.getElementById("media-progress-wrap");
  const mediaProgressStatus = document.getElementById("media-progress-status");
  const mediaProgressPct = document.getElementById("media-progress-pct");
  const mediaProgressFill = document.getElementById("media-progress-fill");
  const mediaStatus = document.getElementById("media-status");

  // AI Creator elements
  const aiForm = document.getElementById("ai-form");
  const aiTopicInput = document.getElementById("ai-topic");
  const aiUseSelectedBtn = document.getElementById("ai-use-selected");
  const aiModeSelect = document.getElementById("ai-mode");
  const aiToneInput = document.getElementById("ai-tone");
  const aiGenerateBtn = document.getElementById("ai-generate-btn");
  const aiCopyBtn = document.getElementById("ai-copy-btn");
  const aiOutput = document.getElementById("ai-output");
  const aiStatus = document.getElementById("ai-status");

  // Contact / Waitlist elements
  const contactForm = document.getElementById("contact-form");
  const contactSubmitBtn = document.getElementById("contact-submit-btn");
  const formStatus = document.getElementById("form-status");
  const waitlistBadge = document.getElementById("waitlist-badge");

  const state = {
    engineOnline: false,
    extensionOnline: false,
    extensionVersion: "",
    extensionActiveJob: false,
    lastExtDoneId: null,
    aiConfigured: false,
    maxUploadMb: 100,
    streamMode: "Video + Audio",
    quality: "1080p",
    mediaOp: "trim",
    results: [],
    selected: null,
    activeJobId: null,
    pollTimer: null,
    mediaPollTimer: null,
  };

  if (engineUrlInput) {
    const stored = localStorage.getItem(BACKEND_STORAGE_KEY) || "";
    engineUrlInput.value = CLOUD_BACKEND_URL || stored;
  }

  const getEngineUrl = () => (engineUrlInput?.value.trim() || CLOUD_BACKEND_URL || "").replace(/\/+$/, "");

  const isAllowedBackendUrl = (url) => {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") return true;
      const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
      return parsed.protocol === "http:" && isLoopback;
    } catch {
      return false;
    }
  };

  const setStatus = (el, text, kind = "", baseClass = "form-status") => {
    if (!el) return;
    el.textContent = text;
    el.className = kind ? `${baseClass} ${kind}` : baseClass;
  };

  const setSearchMessage = (text, kind = "") => setStatus(searchStatus, text, kind, "form-status search-status");

  const readErrorDetail = async (resp, fallbackText) => {
    try {
      const data = await resp.json();
      return data.detail || data.error || fallbackText;
    } catch {
      return fallbackText;
    }
  };

  const extractYoutubeId = (text) => {
    const match = text.match(/(?:v=|youtu\.be\/|\/shorts\/|\/embed\/)([A-Za-z0-9_-]{11})/);
    return match ? match[1] : null;
  };

  const parseTimestampSec = (value) => {
    const cleaned = value.trim();
    if (!cleaned) return null;
    if (/^\d+(\.\d+)?$/.test(cleaned)) return Number(cleaned);
    const parts = cleaned.split(":");
    if (parts.length === 2 && parts.every((p) => /^\d+(\.\d+)?$/.test(p))) {
      return Number(parts[0]) * 60 + Number(parts[1]);
    }
    if (parts.length === 3 && parts.every((p) => /^\d+(\.\d+)?$/.test(p))) {
      return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
    }
    return Number.NaN;
  };

  const quoteArg = (value) => `"${value.replace(/"/g, '\\"')}"`;

  const updateCliCommand = () => {
    if (!ytOutput) return "";
    const targetRaw =
      state.selected?.url ||
      searchInput?.value.trim() ||
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const target =
      /^https?:\/\//i.test(targetRaw) || targetRaw.startsWith("ytsearch")
        ? targetRaw
        : `ytsearch1:${targetRaw}`;

    const heightMap = {
      "720p": "720",
      "1080p": "1080",
      "2K (1440p)": "1440",
      "4K (2160p)": "2160",
    };
    const height = heightMap[state.quality] || "1080";
    const start = ytStartInput?.value.trim() || "";
    const end = ytEndInput?.value.trim() || "";

    const parts = ["yt-dlp"];
    if (state.streamMode === "Audio Only") {
      parts.push("-x", "--audio-format mp3", "--audio-quality 0");
    } else if (state.streamMode === "Video Only") {
      parts.push(`-f ${quoteArg(`bestvideo[height<=${height}]`)}`);
    } else {
      parts.push(
        `-f ${quoteArg(`bestvideo[height<=${height}]+bestaudio/best[height<=${height}]`)}`,
        "--merge-output-format mp4"
      );
    }

    if (start || end) {
      parts.push(`--download-sections ${quoteArg(`*${start || "00:00:00"}-${end || "inf"}`)}`);
    }

    parts.push("-o", quoteArg("%(title)s.%(ext)s"), quoteArg(target));
    const cmd = parts.join(" ");
    ytOutput.textContent = cmd;
    return cmd;
  };

  const updateThumbLink = (video) => {
    if (!thumbBtn) return;
    const vid = video?.video_id || extractYoutubeId(video?.url || "");
    const base = getEngineUrl();
    if (vid && base && isAllowedBackendUrl(base)) {
      thumbBtn.href = `${base}/api/thumbnail/${vid}`;
      thumbBtn.hidden = false;
    } else {
      thumbBtn.hidden = true;
    }
  };

  const selectVideo = (video) => {
    state.selected = video;
    if (selectedTitle) selectedTitle.textContent = video.title || "Selected Video";
    if (selectedMeta) {
      const parts = [video.channel, video.duration_text, video.view_count_text].filter(Boolean);
      selectedMeta.textContent = parts.join(" · ") || video.url;
    }
    if (selectedThumb) {
      if (video.thumbnail_url) {
        selectedThumb.src = video.thumbnail_url;
        selectedThumb.alt = video.title || "Video thumbnail";
        selectedThumb.hidden = false;
      } else {
        selectedThumb.hidden = true;
      }
    }
    if (selectedLink) {
      selectedLink.href = video.url;
      selectedLink.hidden = !video.url;
    }
    updateThumbLink(video);

    resultsList?.querySelectorAll(".result-card").forEach((card) => {
      card.classList.toggle("selected", card.dataset.url === video.url);
    });
    updateCliCommand();
  };

  const renderResults = (items) => {
    if (!resultsList) return;
    resultsList.textContent = "";

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No videos matched that search. Try another keyword or paste a YouTube URL.";
      resultsList.appendChild(empty);
      if (resultsCount) resultsCount.textContent = "0 results";
      return;
    }

    if (resultsCount) resultsCount.textContent = `${items.length} result${items.length === 1 ? "" : "s"}`;

    items.forEach((item) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "result-card";
      card.dataset.url = item.url;
      if (state.selected?.url === item.url) {
        card.classList.add("selected");
      }

      const thumbWrap = document.createElement("div");
      thumbWrap.className = "result-thumb-wrap";
      const img = document.createElement("img");
      img.src = item.thumbnail_url || "";
      img.alt = item.title || "Thumbnail";
      img.loading = "lazy";
      thumbWrap.appendChild(img);

      const dur = document.createElement("span");
      dur.className = "result-duration";
      dur.textContent = item.duration_text || "--:--";
      thumbWrap.appendChild(dur);

      const body = document.createElement("div");
      body.className = "result-body";
      const titleEl = document.createElement("p");
      titleEl.className = "result-title";
      titleEl.textContent = item.title || "Untitled video";

      const metaEl = document.createElement("span");
      metaEl.className = "result-meta";
      metaEl.textContent = [item.channel, item.view_count_text].filter(Boolean).join(" · ");

      body.append(titleEl, metaEl);
      card.append(thumbWrap, body);
      card.addEventListener("click", () => selectVideo(item));
      resultsList.appendChild(card);
    });
  };

  const refreshStats = async () => {
    const base = getEngineUrl();
    if (!state.engineOnline || !base) return;
    try {
      const resp = await fetch(`${base}/api/stats`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (waitlistBadge && typeof data.waitlist_count === "number") {
        waitlistBadge.textContent = `Submissions stored on Render: ${data.waitlist_count}`;
      }
    } catch {
      // Optional stats call
    }
  };

  const extPending = new Map();
  let extReqSeq = 1;

  const extCall = (payload, timeoutMs = 15000) =>
    new Promise((resolve, reject) => {
      const requestId = `ext_${Date.now()}_${extReqSeq++}`;
      const timer = setTimeout(() => {
        extPending.delete(requestId);
        reject(new Error("Extension timeout"));
      }, timeoutMs);
      extPending.set(requestId, { resolve, reject, timer });
      window.postMessage(
        { source: "yt-unlocked-site", requestId, ...payload },
        window.location.origin
      );
    });

  const applyExtensionState = (st, isHello = false) => {
    if (!st) return;
    if (st.lastCompleted && isHello && state.lastExtDoneId == null) {
      state.lastExtDoneId = st.lastCompleted.downloadId;
    }
    if (!state.extensionActiveJob) return;

    const pct = Math.max(0, Math.min(100, Math.round((st.progressFraction || 0) * 100)));
    if (progressFill) progressFill.style.width = `${pct}%`;
    if (progressPct) progressPct.textContent = `${pct}%`;
    if (progressStatus) progressStatus.textContent = st.detailText || st.statusText || "Processing...";
    if (progressMeta) progressMeta.textContent = st.metricsText || "Browser Network + FFmpeg WASM";
    if (progressFile) progressFile.textContent = st.currentTitle || "";

    if (!st.isDownloading && st.lastCompleted && st.lastCompleted.downloadId !== state.lastExtDoneId) {
      state.lastExtDoneId = st.lastCompleted.downloadId;
      state.extensionActiveJob = false;
      if (downloadBtn) downloadBtn.disabled = false;
      if (cancelBtn) cancelBtn.hidden = true;
      setSearchMessage(`Saved '${st.lastCompleted.filename}' to your browser Downloads folder!`, "success");
    } else if (!st.isDownloading && String(st.statusText || "").startsWith("Error:")) {
      state.extensionActiveJob = false;
      if (downloadBtn) downloadBtn.disabled = false;
      if (cancelBtn) cancelBtn.hidden = true;
      setSearchMessage(st.detailText || st.statusText, "error");
    } else if (!st.isDownloading && st.statusText === "Cancelled.") {
      state.extensionActiveJob = false;
      if (downloadBtn) downloadBtn.disabled = false;
      if (cancelBtn) cancelBtn.hidden = true;
      setSearchMessage("Download cancelled.", "error");
    }
  };

  const setExtensionConnected = (version, st = null) => {
    state.extensionOnline = true;
    state.extensionVersion = version || "1.0.0";
    if (engineDot) engineDot.className = "engine-dot online";
    if (engineTitle) engineTitle.textContent = "YT Unlocked Extension Connected (Your Net & CPU)";
    if (engineSub) {
      engineSub.textContent = `Running directly via Browser Extension v${state.extensionVersion} + FFmpeg WASM · Zero Render server needed`;
    }
    if (st) applyExtensionState(st, true);
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "yt-unlocked-extension") return;

    if (data.requestId && extPending.has(data.requestId)) {
      const pending = extPending.get(data.requestId);
      clearTimeout(pending.timer);
      extPending.delete(data.requestId);
      pending.resolve(data);
      return;
    }

    if (data.event?.type === "YTU_EXT_HELLO") {
      setExtensionConnected(data.event.version);
    } else if (data.event?.type === "YTU_STATE") {
      applyExtensionState(data.event.state, false);
    }
  });

  const pingExtension = async () => {
    try {
      const res = await extCall({ action: "PING" }, 600);
      if (res?.ok) {
        setExtensionConnected(res.version, res.state);
        return true;
      }
    } catch {
      // Extension not installed; fall back cleanly to Render
    }
    return false;
  };

  const checkEngine = async (saveIfManual = false) => {
    if (!saveIfManual && (await pingExtension())) {
      return;
    }
    const base = getEngineUrl();
    if (!base) {
      state.engineOnline = false;
      if (engineDot) engineDot.className = "engine-dot offline";
      if (engineTitle) engineTitle.textContent = "Render Backend Not Linked Yet";
      if (engineSub) {
        engineSub.textContent =
          "Deploy this repo to Render (render.yaml), then paste your https://*.onrender.com URL here or set CLOUD_BACKEND_URL in script.js.";
      }
      return;
    }

    if (!isAllowedBackendUrl(base)) {
      state.engineOnline = false;
      if (engineDot) engineDot.className = "engine-dot offline";
      if (engineTitle) engineTitle.textContent = "HTTPS Backend URL Required";
      if (engineSub) {
        engineSub.textContent = "Use an https:// URL (e.g. https://novalaunch-ytdlp-api.onrender.com) so GitHub Pages can connect securely.";
      }
      return;
    }

    if (saveIfManual && base !== CLOUD_BACKEND_URL) {
      localStorage.setItem(BACKEND_STORAGE_KEY, base);
    }

    if (engineTitle) engineTitle.textContent = "Connecting to Render backend...";
    if (engineSub) engineSub.textContent = `Checking ${base}/api/health (Render free tier cold start may take ~30s)...`;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 35000);
      const resp = await fetch(`${base}/api/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.engineOnline = Boolean(data.ok);
      state.aiConfigured = Boolean(data.ai_configured);
      state.maxUploadMb = Number(data.max_upload_mb || 100);
      if (engineDot) engineDot.className = "engine-dot online";
      if (engineTitle) engineTitle.textContent = "Render Cloud Backend Connected";
      if (engineSub) {
        const ff = data.ffmpeg_available ? "FFmpeg ready" : "FFmpeg missing";
        const ai = data.ai_configured ? "Gemini AI ready" : "Gemini key unset";
        engineSub.textContent = [
          `yt-dlp ${data.yt_dlp_version || ""}`.trim(),
          ff,
          ai,
          base,
        ]
          .filter(Boolean)
          .join(" · ");
      }
      if (state.selected) updateThumbLink(state.selected);
      refreshStats();
    } catch {
      state.engineOnline = false;
      if (engineDot) engineDot.className = "engine-dot offline";
      if (engineTitle) engineTitle.textContent = "Render Backend Unreachable";
      if (engineSub) {
        engineSub.textContent = `Could not reach ${base}/api/health. Verify the Render service is running or click Connect.`;
      }
    }
  };

  reconnectBtn?.addEventListener("click", () => checkEngine(true));

  // YouTube Search & Downloader
  searchForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const query = searchInput?.value.trim() || "";
    if (!query) {
      setSearchMessage("Enter a YouTube search query or video URL first.", "error");
      return;
    }

    updateCliCommand();

    if (state.extensionOnline || (await pingExtension())) {
      if (searchBtn) searchBtn.disabled = true;
      setSearchMessage("Searching YouTube via YT Unlocked Extension (your connection)...");
      try {
        const extRes = await extCall({ message: { type: "SEARCH_YOUTUBE", query, maxResults: 12 } }, 20000);
        if (!extRes?.ok) throw new Error(extRes?.error || "Extension search failed");
        state.results = (extRes.items || []).map((it) => ({
          video_id: it.videoId,
          title: it.title,
          url: it.url,
          channel: it.channel,
          duration_text: it.durationText,
          view_count_text: it.viewsText,
          thumbnail_url: it.thumbnailUrl,
        }));
        renderResults(state.results);
        if (state.results.length > 0) {
          selectVideo(state.results[0]);
          setSearchMessage(`Found ${state.results.length} videos using your browser connection.`, "success");
        } else {
          setSearchMessage("No results found.", "error");
        }
      } catch (err) {
        setSearchMessage(`Search failed: ${err.message}`, "error");
      } finally {
        if (searchBtn) searchBtn.disabled = false;
      }
      return;
    }

    if (!state.engineOnline) {
      await checkEngine();
    }

    if (!state.engineOnline) {
      const vid = extractYoutubeId(query);
      if (vid) {
        const directItem = {
          video_id: vid,
          title: `YouTube Video (${vid})`,
          url: `https://www.youtube.com/watch?v=${vid}`,
          channel: "Direct URL (backend offline)",
          duration_text: "Ready for CLI",
          view_count_text: "",
          thumbnail_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
        };
        state.results = [directItem];
        renderResults(state.results);
        selectVideo(directItem);
        setSearchMessage(
          "Video URL loaded. Reconnect Render above or copy the yt-dlp command below.",
          "success"
        );
      } else {
        setSearchMessage(
          "Render backend is not connected yet. Click Connect above or copy the CLI command below.",
          "error"
        );
      }
      return;
    }

    if (searchBtn) searchBtn.disabled = true;
    setSearchMessage("Searching YouTube via Render backend...");

    try {
      const resp = await fetch(`${getEngineUrl()}/api/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, max_results: 10 }),
      });
      if (!resp.ok) {
        throw new Error(await readErrorDetail(resp, `Search failed (HTTP ${resp.status}).`));
      }
      const data = await resp.json();
      state.results = data.results || [];
      renderResults(state.results);
      if (state.results.length > 0) {
        selectVideo(state.results[0]);
        setSearchMessage(
          `Found ${state.results.length} videos. Download HD Thumbnail, generate AI titles, or copy the yt-dlp command.`,
          "success"
        );
      } else {
        setSearchMessage("No results found.", "error");
      }
    } catch (err) {
      setSearchMessage(`Search failed: ${err.message}`, "error");
    } finally {
      if (searchBtn) searchBtn.disabled = false;
    }
  });

  modeChips?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-mode]");
    if (!btn) return;
    state.streamMode = btn.dataset.mode || "Video + Audio";
    modeChips.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === btn));
    const isAudio = state.streamMode === "Audio Only";
    qualityChips?.querySelectorAll(".chip").forEach((c) => {
      c.disabled = isAudio;
    });
    updateCliCommand();
  });

  qualityChips?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-quality]");
    if (!btn || btn.disabled) return;
    state.quality = btn.dataset.quality || "1080p";
    qualityChips.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === btn));
    updateCliCommand();
  });

  [ytStartInput, ytEndInput, searchInput].forEach((el) => {
    el?.addEventListener("input", updateCliCommand);
  });

  const stopPolling = () => {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  };

  downloadBtn?.addEventListener("click", async () => {
    const targetUrl = state.selected?.url || searchInput?.value.trim() || "";
    if (!/^https?:\/\//i.test(targetUrl)) {
      setSearchMessage("Select a video from search results or paste a valid YouTube URL first.", "error");
      return;
    }

    const trimStart = ytStartInput?.value.trim() || "";
    const trimEnd = ytEndInput?.value.trim() || "";
    if (trimStart || trimEnd) {
      const startSec = trimStart ? parseTimestampSec(trimStart) : 0;
      const endSec = trimEnd ? parseTimestampSec(trimEnd) : null;
      if (Number.isNaN(startSec) || (trimEnd && (endSec === null || Number.isNaN(endSec)))) {
        setSearchMessage("Invalid trim timestamp. Use SS, MM:SS, or HH:MM:SS.", "error");
        return;
      }
      if (endSec === null || endSec <= startSec) {
        setSearchMessage("When trimming, provide a Trim End greater than Trim Start.", "error");
        return;
      }
    }

    if (state.extensionOnline || (await pingExtension())) {
      stopPolling();
      if (saveLink) saveLink.hidden = true;
      if (progressWrap) progressWrap.hidden = false;
      if (cancelBtn) cancelBtn.hidden = false;
      if (downloadBtn) downloadBtn.disabled = true;
      if (progressFill) progressFill.style.width = "2%";
      if (progressPct) progressPct.textContent = "2%";
      if (progressStatus) progressStatus.textContent = "Fetching YouTube streams via Browser Extension...";
      if (progressMeta) progressMeta.textContent = "Your Network + FFmpeg WASM";

      const modeMap = {
        "Video + Audio": "video_audio",
        "Video Only": "video_only",
        "Audio Only": "audio_only",
      };
      const startSec = trimStart ? parseTimestampSec(trimStart) : null;
      const endSec = trimEnd ? parseTimestampSec(trimEnd) : null;
      state.extensionActiveJob = true;

      try {
        const res = await extCall({
          message: {
            type: "START_DOWNLOAD",
            payload: {
              videoId: state.selected?.video_id || extractYoutubeId(targetUrl),
              url: targetUrl,
              title: state.selected?.title || "YouTube Video",
              mode: modeMap[state.streamMode] || "video_audio",
              quality: state.quality,
              trimEnabled: Boolean(trimStart || trimEnd),
              trimStartSec: startSec ?? 0,
              trimEndSec: endSec ?? 0,
            },
          },
        });
        if (!res?.ok) throw new Error(res?.error || "Could not start extension download");
      } catch (err) {
        state.extensionActiveJob = false;
        if (downloadBtn) downloadBtn.disabled = false;
        if (cancelBtn) cancelBtn.hidden = true;
        setSearchMessage(`Download failed: ${err.message}`, "error");
      }
      return;
    }

    if (!state.engineOnline) {
      await checkEngine();
    }

    if (!state.engineOnline) {
      setSearchMessage("Connect your Render HTTPS backend above first, or use YT Unlocked.", "error");
      return;
    }

    stopPolling();
    if (saveLink) saveLink.hidden = true;
    if (progressWrap) progressWrap.hidden = false;
    if (cancelBtn) cancelBtn.hidden = false;
    if (downloadBtn) downloadBtn.disabled = true;
    if (progressFill) progressFill.style.width = "0%";
    if (progressPct) progressPct.textContent = "0%";
    if (progressStatus) progressStatus.textContent = "Starting yt-dlp on Render...";

    try {
      const resp = await fetch(`${getEngineUrl()}/api/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: targetUrl,
          quality: state.quality,
          stream_mode: state.streamMode,
          trim_start: trimStart,
          trim_end: trimEnd,
        }),
      });
      if (!resp.ok) {
        throw new Error(await readErrorDetail(resp, `Could not start download (HTTP ${resp.status}).`));
      }
      const data = await resp.json();

      state.activeJobId = data.job_id;
      state.pollTimer = setInterval(async () => {
        try {
          const jobResp = await fetch(`${getEngineUrl()}/api/jobs/${state.activeJobId}`);
          if (!jobResp.ok) {
            throw new Error(await readErrorDetail(jobResp, `Job status error (HTTP ${jobResp.status}).`));
          }
          const job = await jobResp.json();

          const pct = Math.max(0, Math.min(100, Number(job.percent || 0)));
          if (progressFill) progressFill.style.width = `${pct}%`;
          if (progressPct) progressPct.textContent = `${pct.toFixed(1)}%`;
          if (progressStatus) progressStatus.textContent = `Status: ${job.status}`;
          if (progressMeta) progressMeta.textContent = `Speed: ${job.speed || "--"} · ETA: ${job.eta || "--"}`;
          if (progressFile) progressFile.textContent = job.filename || "";

          if (job.status === "completed") {
            stopPolling();
            if (downloadBtn) downloadBtn.disabled = false;
            if (cancelBtn) cancelBtn.hidden = true;
            if (progressStatus) progressStatus.textContent = "Ready to download from Render";
            if (saveLink) {
              saveLink.href = `${getEngineUrl()}/api/file/${state.activeJobId}`;
              saveLink.hidden = false;
              saveLink.click();
            }
            setSearchMessage("Processing complete! Downloading file.", "success");
          } else if (job.status === "error" || job.status === "cancelled") {
            stopPolling();
            if (downloadBtn) downloadBtn.disabled = false;
            if (cancelBtn) cancelBtn.hidden = true;
            setSearchMessage(job.error || "Download stopped.", "error");
          }
        } catch (pollErr) {
          stopPolling();
          if (downloadBtn) downloadBtn.disabled = false;
          if (cancelBtn) cancelBtn.hidden = true;
          setSearchMessage(`Status error: ${pollErr.message}`, "error");
        }
      }, 600);
    } catch (err) {
      if (downloadBtn) downloadBtn.disabled = false;
      if (cancelBtn) cancelBtn.hidden = true;
      setSearchMessage(`Download failed: ${err.message}`, "error");
    }
  });

  cancelBtn?.addEventListener("click", async () => {
    if (state.extensionActiveJob) {
      extCall({ message: { type: "CANCEL_DOWNLOAD" } }, 3000).catch(() => {});
      if (progressStatus) progressStatus.textContent = "Cancelling...";
      return;
    }
    if (!state.activeJobId) return;
    try {
      await fetch(`${getEngineUrl()}/api/cancel/${state.activeJobId}`, { method: "POST" });
      if (progressStatus) progressStatus.textContent = "Cancelling...";
    } catch {
      // Ignore cancel errors
    }
  });

  copyBtn?.addEventListener("click", async () => {
    const command = updateCliCommand();
    if (!command || !copyStatus) return;

    try {
      await navigator.clipboard.writeText(command);
      setStatus(copyStatus, "Copied yt-dlp command to clipboard.", "success");
    } catch {
      setStatus(copyStatus, "Clipboard access was blocked; copy the command directly from the box.", "error");
    }
  });

  // Render FFmpeg Media Studio
  mediaOpChips?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-op]");
    if (!btn) return;
    state.mediaOp = btn.dataset.op || "trim";
    mediaOpChips.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === btn));
    if (mediaHeightSelect) {
      mediaHeightSelect.disabled = state.mediaOp !== "compress";
    }
  });
  if (mediaHeightSelect) {
    mediaHeightSelect.disabled = state.mediaOp !== "compress";
  }

  mediaForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const file = mediaFileInput?.files?.[0];
    if (!file) {
      setStatus(mediaStatus, "Please choose a video or audio file first.", "error");
      return;
    }

    if (file.size > state.maxUploadMb * 1024 * 1024) {
      setStatus(mediaStatus, `File is too large. Maximum allowed upload is ${state.maxUploadMb} MB.`, "error");
      return;
    }

    const trimStart = mediaStartInput?.value.trim() || "";
    const trimEnd = mediaEndInput?.value.trim() || "";
    if (trimStart || trimEnd) {
      const s = trimStart ? parseTimestampSec(trimStart) : 0;
      const e = trimEnd ? parseTimestampSec(trimEnd) : null;
      if (Number.isNaN(s) || (trimEnd && (e === null || Number.isNaN(e)))) {
        setStatus(mediaStatus, "Invalid trim timestamp. Use SS, MM:SS, or HH:MM:SS.", "error");
        return;
      }
      if (s !== null && e !== null && e <= s) {
        setStatus(mediaStatus, "Trim End must be greater than Trim Start.", "error");
        return;
      }
    }
    if (state.mediaOp === "trim" && !trimStart && !trimEnd) {
      setStatus(mediaStatus, "Enter Trim Start and/or Trim End when using Trim Clip.", "error");
      return;
    }

    if (!state.engineOnline) {
      await checkEngine();
    }
    if (!state.engineOnline) {
      setStatus(mediaStatus, "Render backend is unreachable. Click Connect above and try again.", "error");
      return;
    }

    if (state.mediaPollTimer) {
      clearInterval(state.mediaPollTimer);
      state.mediaPollTimer = null;
    }
    if (mediaSaveLink) mediaSaveLink.hidden = true;
    if (mediaProgressWrap) mediaProgressWrap.hidden = false;
    if (mediaProcessBtn) mediaProcessBtn.disabled = true;
    if (mediaProgressFill) mediaProgressFill.style.width = "20%";
    if (mediaProgressPct) mediaProgressPct.textContent = "20%";
    if (mediaProgressStatus) mediaProgressStatus.textContent = "Uploading to Render...";
    setStatus(mediaStatus, "Uploading file to Render FFmpeg server...");

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("operation", state.mediaOp);
      formData.append("trim_start", trimStart);
      formData.append("trim_end", trimEnd);
      formData.append("target_height", mediaHeightSelect?.value || "720");

      const resp = await fetch(`${getEngineUrl()}/api/media/process`, {
        method: "POST",
        body: formData,
      });
      if (!resp.ok) {
        throw new Error(await readErrorDetail(resp, `Processing failed (HTTP ${resp.status}).`));
      }
      const { job_id: jobId } = await resp.json();

      state.mediaPollTimer = setInterval(async () => {
        try {
          const jobResp = await fetch(`${getEngineUrl()}/api/jobs/${jobId}`);
          if (!jobResp.ok) {
            throw new Error(await readErrorDetail(jobResp, `Status error (HTTP ${jobResp.status}).`));
          }
          const job = await jobResp.json();
          const pct = Math.max(20, Math.min(100, Number(job.percent || 45)));
          if (mediaProgressFill) mediaProgressFill.style.width = `${pct}%`;
          if (mediaProgressPct) mediaProgressPct.textContent = `${pct.toFixed(0)}%`;
          if (mediaProgressStatus) mediaProgressStatus.textContent = `FFmpeg: ${job.status}`;

          if (job.status === "completed") {
            clearInterval(state.mediaPollTimer);
            state.mediaPollTimer = null;
            if (mediaProcessBtn) mediaProcessBtn.disabled = false;
            if (mediaProgressStatus) mediaProgressStatus.textContent = `Ready: ${job.filename}`;
            if (mediaSaveLink) {
              mediaSaveLink.href = `${getEngineUrl()}/api/file/${jobId}`;
              mediaSaveLink.hidden = false;
              mediaSaveLink.click();
            }
            setStatus(mediaStatus, "FFmpeg processing complete! Click Download Processed File if it did not auto-save.", "success");
          } else if (job.status === "error" || job.status === "cancelled") {
            clearInterval(state.mediaPollTimer);
            state.mediaPollTimer = null;
            if (mediaProcessBtn) mediaProcessBtn.disabled = false;
            setStatus(mediaStatus, job.error || "FFmpeg processing failed.", "error");
          }
        } catch (pollErr) {
          clearInterval(state.mediaPollTimer);
          state.mediaPollTimer = null;
          if (mediaProcessBtn) mediaProcessBtn.disabled = false;
          setStatus(mediaStatus, `Status error: ${pollErr.message}`, "error");
        }
      }, 700);
    } catch (err) {
      if (mediaProcessBtn) mediaProcessBtn.disabled = false;
      setStatus(mediaStatus, `FFmpeg Studio error: ${err.message}`, "error");
    }
  });

  // AI Creator Assistant (Gemini on Render)
  aiUseSelectedBtn?.addEventListener("click", () => {
    if (state.selected?.title && aiTopicInput) {
      aiTopicInput.value = state.selected.title;
      setStatus(aiStatus, "Loaded selected video title.", "success");
    } else {
      setStatus(aiStatus, "Search and select a video above first, or type any topic.", "error");
    }
  });

  aiForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const topic = aiTopicInput?.value.trim() || "";
    if (topic.length < 2) {
      setStatus(aiStatus, "Enter a video topic or title first.", "error");
      return;
    }

    if (!state.engineOnline) {
      await checkEngine();
    }
    if (!state.engineOnline) {
      setStatus(aiStatus, "Render backend is unreachable. Click Connect above first.", "error");
      return;
    }

    if (aiGenerateBtn) aiGenerateBtn.disabled = true;
    setStatus(aiStatus, "Generating with Gemini on Render...");

    try {
      const resp = await fetch(`${getEngineUrl()}/api/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic,
          mode: aiModeSelect?.value || "titles-tags",
          tone: aiToneInput?.value.trim() || "Clear & Engaging",
        }),
      });
      if (!resp.ok) {
        throw new Error(await readErrorDetail(resp, `AI request failed (HTTP ${resp.status}).`));
      }
      const data = await resp.json();
      if (aiOutput) aiOutput.textContent = data.output || "";
      setStatus(aiStatus, `Generated using ${data.model || "Gemini"}.`, "success");
    } catch (err) {
      setStatus(aiStatus, err.message, "error");
    } finally {
      if (aiGenerateBtn) aiGenerateBtn.disabled = false;
    }
  });

  aiCopyBtn?.addEventListener("click", async () => {
    const text = aiOutput?.textContent?.trim() || "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setStatus(aiStatus, "Copied AI output to clipboard.", "success");
    } catch {
      setStatus(aiStatus, "Clipboard access blocked; copy manually from the box.", "error");
    }
  });

  // Working Waitlist / Contact Form via Render
  contactForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const nameInput = document.getElementById("name");
    const emailInput = document.getElementById("email");
    const messageInput = document.getElementById("message");
    const name = nameInput?.value.trim() ?? "";
    const email = emailInput?.value.trim() ?? "";
    const message = messageInput?.value.trim() ?? "";

    if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setStatus(formStatus, "Please enter your name and a valid email address.", "error");
      return;
    }

    if (!state.engineOnline) {
      await checkEngine();
    }
    if (!state.engineOnline) {
      setStatus(formStatus, "Render backend is waking up or offline. Click Connect above and submit again.", "error");
      return;
    }

    if (contactSubmitBtn) contactSubmitBtn.disabled = true;
    setStatus(formStatus, "Submitting to Render backend...");

    try {
      const resp = await fetch(`${getEngineUrl()}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, message }),
      });
      if (!resp.ok) {
        throw new Error(await readErrorDetail(resp, `Submission failed (HTTP ${resp.status}).`));
      }
      const data = await resp.json();
      setStatus(formStatus, data.message || `Thanks, ${name}! Submitted.`, "success");
      if (waitlistBadge && typeof data.waitlist_count === "number") {
        waitlistBadge.textContent = `Submissions stored on Render: ${data.waitlist_count}`;
      }
      contactForm.reset();
    } catch (err) {
      setStatus(formStatus, err.message, "error");
    } finally {
      if (contactSubmitBtn) contactSubmitBtn.disabled = false;
    }
  });

  // 2-Mode 4K Upscaler Studio (Mode 1: Render Cloud FFmpeg | Mode 2: User System GPU/CPU)
  const upscaleForm = document.getElementById("upscale-form");
  const upscaleModeChips = document.getElementById("upscale-mode-chips");
  const upscaleModeDesc = document.getElementById("upscale-mode-desc");
  const upscaleHwRow = document.getElementById("upscale-hw-row");
  const upscaleComputeSelect = document.getElementById("upscale-compute");
  const upscaleHwInfo = document.getElementById("upscale-hw-info");
  const upscaleFileInput = document.getElementById("upscale-file");
  const upscaleResSelect = document.getElementById("upscale-res");
  const upscaleSharpenSelect = document.getElementById("upscale-sharpen");
  const upscaleStartBtn = document.getElementById("upscale-start-btn");
  const upscaleCancelBtn = document.getElementById("upscale-cancel-btn");
  const upscaleSaveLink = document.getElementById("upscale-save-link");
  const upscaleProgressWrap = document.getElementById("upscale-progress-wrap");
  const upscaleProgressStatus = document.getElementById("upscale-progress-status");
  const upscaleProgressPct = document.getElementById("upscale-progress-pct");
  const upscaleProgressFill = document.getElementById("upscale-progress-fill");
  const upscaleStatus = document.getElementById("upscale-status");
  const upscaleResultMeta = document.getElementById("upscale-result-meta");
  const upscalePreviewImg = document.getElementById("upscale-preview-img");
  const upscalePreviewEmpty = document.getElementById("upscale-preview-empty");

  const upscaleState = {
    mode: "render",
    pollTimer: null,
    localAbort: null,
    blobUrl: null,
  };

  const refreshLocalHardwareBadge = () => {
    if (!upscaleHwInfo || !window.NovaUpscaler) return;
    const hw = window.NovaUpscaler.detectHardware();
    const gpuTag = hw.webgpu ? `WebGPU + ${hw.gpuName}` : hw.webgl2 ? `WebGL2 + ${hw.gpuName}` : "CPU only";
    upscaleHwInfo.textContent = `Detected: ${gpuTag} · ${hw.cores} CPU threads`;
  };
  refreshLocalHardwareBadge();

  upscaleModeChips?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-upscale-mode]");
    if (!btn) return;
    upscaleState.mode = btn.dataset.upscaleMode || "render";
    upscaleModeChips.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === btn));
    const isLocal = upscaleState.mode === "local";
    if (upscaleHwRow) upscaleHwRow.hidden = !isLocal;
    if (upscaleModeDesc) {
      upscaleModeDesc.textContent = isLocal
        ? "Runs Real-ESRGAN x4v3 AI (WebGPU/WASM) and WebGL2 GPU shaders right inside your browser—nothing to install on any OS."
        : "Uploads media to Render (max 100 MB) and runs tiled Real-ESRGAN x4v3 AI for images or FFmpeg 4K Lanczos for videos.";
    }
  });

  const revokeUpscaleBlob = () => {
    if (upscaleState.blobUrl) {
      URL.revokeObjectURL(upscaleState.blobUrl);
      upscaleState.blobUrl = null;
    }
  };

  upscaleCancelBtn?.addEventListener("click", () => {
    if (upscaleState.localAbort) {
      upscaleState.localAbort.abort();
    }
  });

  upscaleForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const file = upscaleFileInput?.files?.[0];
    if (!file) {
      setStatus(upscaleStatus, "Please choose an image or video file first.", "error");
      return;
    }

    const resKey = upscaleResSelect?.value || "4k";
    const sharpen = upscaleSharpenSelect?.value || "medium";
    const maxW = resKey === "2k" ? 2560 : 3840;
    const maxH = resKey === "2k" ? 1440 : 2160;
    const isImage = file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(file.name);

    revokeUpscaleBlob();
    if (upscaleSaveLink) upscaleSaveLink.hidden = true;
    if (upscalePreviewImg) upscalePreviewImg.hidden = true;
    if (upscalePreviewEmpty) upscalePreviewEmpty.hidden = false;
    if (upscaleProgressWrap) upscaleProgressWrap.hidden = false;
    if (upscaleProgressFill) upscaleProgressFill.style.width = "10%";
    if (upscaleProgressPct) upscaleProgressPct.textContent = "10%";

    if (upscaleState.mode === "local") {
      if (!window.NovaUpscaler) {
        setStatus(upscaleStatus, "Local upscaler module failed to load.", "error");
        return;
      }
      const computeMode = upscaleComputeSelect?.value || "auto";
      if (upscaleStartBtn) upscaleStartBtn.disabled = true;
      if (upscaleCancelBtn) upscaleCancelBtn.hidden = isImage;
      if (upscaleProgressStatus) {
        upscaleProgressStatus.textContent = isImage
          ? "Upscaling image on your GPU/CPU..."
          : "Upscaling video on your GPU/CPU (plays in real time)...";
      }
      setStatus(upscaleStatus, "Running local upscaler on your device...");

      const controller = new AbortController();
      upscaleState.localAbort = controller;

      const setLocalPhase = (text, pct) => {
        if (upscaleProgressStatus && text) upscaleProgressStatus.textContent = text;
        if (typeof pct === "number") {
          if (upscaleProgressFill) upscaleProgressFill.style.width = `${pct}%`;
          if (upscaleProgressPct) upscaleProgressPct.textContent = `${pct}%`;
        }
      };

      try {
        const result = isImage
          ? await window.NovaUpscaler.upscaleImage(file, {
              maxWidth: maxW,
              maxHeight: maxH,
              sharpen,
              computeMode,
              onPhase: setLocalPhase,
              onProgress: (pct) => setLocalPhase(null, pct),
            })
          : await window.NovaUpscaler.upscaleVideo(file, {
              maxWidth: maxW,
              maxHeight: maxH,
              sharpen,
              computeMode,
              signal: controller.signal,
              onPhase: setLocalPhase,
              onProgress: (pct) => setLocalPhase(null, pct),
            });

        const url = URL.createObjectURL(result.blob);
        upscaleState.blobUrl = url;
        const baseName = file.name.replace(/\.[^.]+$/, "") || "upscaled";
        const outName = `${baseName}_${resKey}.${result.ext}`;

        if (upscaleProgressFill) upscaleProgressFill.style.width = "100%";
        if (upscaleProgressPct) upscaleProgressPct.textContent = "100%";
        if (upscaleProgressStatus) upscaleProgressStatus.textContent = `Done (${result.backendUsed})`;
        if (upscaleResultMeta) {
          upscaleResultMeta.textContent = `${result.width}×${result.height} · ${result.backendUsed} · ${result.elapsedMs} ms`;
        }
        if (isImage && upscalePreviewImg && upscalePreviewEmpty) {
          upscalePreviewImg.src = url;
          upscalePreviewImg.hidden = false;
          upscalePreviewEmpty.hidden = true;
        }
        if (upscaleSaveLink) {
          upscaleSaveLink.href = url;
          upscaleSaveLink.download = outName;
          upscaleSaveLink.hidden = false;
          upscaleSaveLink.click();
        }
        setStatus(upscaleStatus, `Upscaled locally to ${result.width}×${result.height} using ${result.backendUsed}.`, "success");
      } catch (err) {
        setStatus(upscaleStatus, err.message || "Local upscaling failed.", "error");
      } finally {
        upscaleState.localAbort = null;
        if (upscaleStartBtn) upscaleStartBtn.disabled = false;
        if (upscaleCancelBtn) upscaleCancelBtn.hidden = true;
      }
      return;
    }

    // Mode 1: Render Cloud Upscale
    if (file.size > state.maxUploadMb * 1024 * 1024) {
      setStatus(upscaleStatus, `File exceeds ${state.maxUploadMb} MB Render limit. Switch to Mode 2 (User System GPU/CPU) for unlimited local files.`, "error");
      return;
    }

    if (!state.engineOnline) {
      await checkEngine();
    }
    if (!state.engineOnline) {
      setStatus(upscaleStatus, "Render backend is unreachable. Click Connect above or use Mode 2 (User System).", "error");
      return;
    }

    if (upscaleState.pollTimer) {
      clearInterval(upscaleState.pollTimer);
      upscaleState.pollTimer = null;
    }
    if (upscaleStartBtn) upscaleStartBtn.disabled = true;
    if (upscaleProgressStatus) upscaleProgressStatus.textContent = "Uploading to Render...";
    setStatus(upscaleStatus, "Uploading media to Render for 4K FFmpeg upscaling...");

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("target_resolution", resKey);
      formData.append("sharpen", sharpen);

      const resp = await fetch(`${getEngineUrl()}/api/upscale`, {
        method: "POST",
        body: formData,
      });
      if (!resp.ok) {
        throw new Error(await readErrorDetail(resp, `Upscale failed (HTTP ${resp.status}).`));
      }
      const { job_id: jobId } = await resp.json();

      upscaleState.pollTimer = setInterval(async () => {
        try {
          const jobResp = await fetch(`${getEngineUrl()}/api/jobs/${jobId}`);
          if (!jobResp.ok) {
            throw new Error(await readErrorDetail(jobResp, `Status error (HTTP ${jobResp.status}).`));
          }
          const job = await jobResp.json();
          const pct = Math.max(15, Math.min(100, Number(job.percent || 40)));
          if (upscaleProgressFill) upscaleProgressFill.style.width = `${pct}%`;
          if (upscaleProgressPct) upscaleProgressPct.textContent = `${pct.toFixed(0)}%`;
          if (upscaleProgressStatus) upscaleProgressStatus.textContent = `Render: ${job.status}`;

          if (job.status === "completed") {
            clearInterval(upscaleState.pollTimer);
            upscaleState.pollTimer = null;
            if (upscaleStartBtn) upscaleStartBtn.disabled = false;
            const fileUrl = `${getEngineUrl()}/api/file/${jobId}`;
            const methodText = job.method || "Render Cloud";
            if (upscaleResultMeta) upscaleResultMeta.textContent = `${resKey.toUpperCase()} · ${methodText} · ${job.filename}`;
            if (upscaleProgressStatus) upscaleProgressStatus.textContent = `Done (${methodText})`;
            if (isImage && upscalePreviewImg && upscalePreviewEmpty) {
              upscalePreviewImg.src = fileUrl;
              upscalePreviewImg.hidden = false;
              upscalePreviewEmpty.hidden = true;
            }
            if (upscaleSaveLink) {
              upscaleSaveLink.href = fileUrl;
              upscaleSaveLink.download = job.filename || `upscaled_${resKey}`;
              upscaleSaveLink.hidden = false;
              upscaleSaveLink.click();
            }
            setStatus(upscaleStatus, `Render ${resKey.toUpperCase()} upscale complete!`, "success");
          } else if (job.status === "error" || job.status === "cancelled") {
            clearInterval(upscaleState.pollTimer);
            upscaleState.pollTimer = null;
            if (upscaleStartBtn) upscaleStartBtn.disabled = false;
            setStatus(upscaleStatus, job.error || "Render upscaling failed.", "error");
          }
        } catch (pollErr) {
          clearInterval(upscaleState.pollTimer);
          upscaleState.pollTimer = null;
          if (upscaleStartBtn) upscaleStartBtn.disabled = false;
          setStatus(upscaleStatus, `Status error: ${pollErr.message}`, "error");
        }
      }, 700);
    } catch (err) {
      if (upscaleStartBtn) upscaleStartBtn.disabled = false;
      setStatus(upscaleStatus, `Render upscale error: ${err.message}`, "error");
    }
  });

  updateCliCommand();
  checkEngine(false);
})();
