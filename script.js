(() => {
  const root = document.documentElement;
  const themeToggle = document.getElementById("theme-toggle");
  const themeIcon = themeToggle?.querySelector(".theme-icon");
  const menuToggle = document.getElementById("menu-toggle");
  const navLinks = document.getElementById("nav-links");
  const yearSpan = document.getElementById("year");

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
    const url = siteUrlLink?.getAttribute("href") || "https://oajdeeptturbo.github.io/singed-beet-oajdeept-turbo-nova-launcher/";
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

  // Client-side contact form validation
  const contactForm = document.getElementById("contact-form");
  const formStatus = document.getElementById("form-status");

  contactForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!formStatus) return;

    const nameInput = document.getElementById("name");
    const emailInput = document.getElementById("email");
    const name = nameInput?.value.trim() ?? "";
    const email = emailInput?.value.trim() ?? "";

    if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      formStatus.textContent = "Please enter your name and a valid email address.";
      formStatus.className = "form-status error";
      return;
    }

    formStatus.textContent = `Thanks, ${name}! Your demo waitlist entry was validated locally.`;
    formStatus.className = "form-status success";
    contactForm.reset();
  });

  // YT Unlocked Web Studio (Search, Select & Download + yt-dlp CLI fallback)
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

  const state = {
    engineOnline: false,
    streamMode: "Video + Audio",
    quality: "1080p",
    results: [],
    selected: null,
    activeJobId: null,
    pollTimer: null,
  };

  const getEngineUrl = () => (engineUrlInput?.value.trim() || "http://127.0.0.1:8765").replace(/\/+$/, "");

  const setSearchMessage = (text, kind = "") => {
    if (!searchStatus) return;
    searchStatus.textContent = text;
    searchStatus.className = kind ? `form-status search-status ${kind}` : "form-status search-status";
  };

  const extractYoutubeId = (text) => {
    const match = text.match(/(?:v=|youtu\.be\/|\/shorts\/|\/embed\/)([A-Za-z0-9_-]{11})/);
    return match ? match[1] : null;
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

  const checkEngine = async () => {
    const base = getEngineUrl();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const resp = await fetch(`${base}/api/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) throw new Error("Unhealthy response");
      const data = await resp.json();
      state.engineOnline = true;
      if (engineDot) engineDot.className = "engine-dot online";
      if (engineTitle) engineTitle.textContent = "Local yt-dlp Engine Connected";
      if (engineSub) {
        const ff = data.ffmpeg_available ? "FFmpeg ready" : "FFmpeg missing";
        engineSub.textContent = `${data.engine} (yt-dlp ${data.yt_dlp_version}) · ${ff} at ${base}`;
      }
    } catch {
      state.engineOnline = false;
      if (engineDot) engineDot.className = "engine-dot offline";
      if (engineTitle) engineTitle.textContent = "Local yt-dlp Engine Offline";
      if (engineSub) {
        engineSub.textContent =
          "Run `python yt_web_bridge.py` locally for live search & downloads, or use the YT Unlocked app / CLI command below.";
      }
    }
  };

  reconnectBtn?.addEventListener("click", checkEngine);

  searchForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const query = searchInput?.value.trim() || "";
    if (!query) {
      setSearchMessage("Enter a YouTube search query or video URL first.", "error");
      return;
    }

    updateCliCommand();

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
          channel: "Direct URL (local engine offline)",
          duration_text: "Ready for CLI",
          view_count_text: "",
          thumbnail_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
        };
        state.results = [directItem];
        renderResults(state.results);
        selectVideo(directItem);
        setSearchMessage(
          "Video URL loaded. Start yt_web_bridge.py for browser downloads, or copy the yt-dlp command below.",
          "success"
        );
      } else {
        setSearchMessage(
          "Local engine is offline. Start `python yt_web_bridge.py` to search YouTube here, or copy the CLI command below.",
          "error"
        );
      }
      return;
    }

    if (searchBtn) searchBtn.disabled = true;
    setSearchMessage("Searching YouTube...");

    try {
      const resp = await fetch(`${getEngineUrl()}/api/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, max_results: 10 }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || "Search failed.");

      state.results = data.results || [];
      renderResults(state.results);
      if (state.results.length > 0) {
        selectVideo(state.results[0]);
        setSearchMessage(`Found ${state.results.length} videos. Click any card and press Download Selected.`, "success");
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

    if (!state.engineOnline) {
      await checkEngine();
    }

    if (!state.engineOnline) {
      setSearchMessage(
        "Start `python yt_web_bridge.py` locally to download from this page, or download the YT Unlocked desktop app above.",
        "error"
      );
      return;
    }

    stopPolling();
    if (saveLink) saveLink.hidden = true;
    if (progressWrap) progressWrap.hidden = false;
    if (cancelBtn) cancelBtn.hidden = false;
    if (downloadBtn) downloadBtn.disabled = true;
    if (progressFill) progressFill.style.width = "0%";
    if (progressPct) progressPct.textContent = "0%";
    if (progressStatus) progressStatus.textContent = "Starting yt-dlp...";

    try {
      const resp = await fetch(`${getEngineUrl()}/api/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: targetUrl,
          quality: state.quality,
          stream_mode: state.streamMode,
          trim_start: ytStartInput?.value.trim() || "",
          trim_end: ytEndInput?.value.trim() || "",
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || "Could not start download.");

      state.activeJobId = data.job_id;
      state.pollTimer = setInterval(async () => {
        try {
          const jobResp = await fetch(`${getEngineUrl()}/api/jobs/${state.activeJobId}`);
          const job = await jobResp.json();
          if (!jobResp.ok) throw new Error(job.error || "Job status error.");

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
            if (progressStatus) progressStatus.textContent = `Saved to ${job.output_dir || "local folder"}`;
            if (saveLink) {
              saveLink.href = `${getEngineUrl()}/api/file/${state.activeJobId}`;
              saveLink.hidden = false;
            }
            setSearchMessage("Download complete! Saved locally and ready via Save File.", "success");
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
      }, 500);
    } catch (err) {
      if (downloadBtn) downloadBtn.disabled = false;
      if (cancelBtn) cancelBtn.hidden = true;
      setSearchMessage(`Download failed: ${err.message}`, "error");
    }
  });

  cancelBtn?.addEventListener("click", async () => {
    if (!state.activeJobId) return;
    try {
      await fetch(`${getEngineUrl()}/api/cancel/${state.activeJobId}`, { method: "POST" });
      if (progressStatus) progressStatus.textContent = "Cancelling...";
    } catch {
      // Ignore cancel network errors
    }
  });

  copyBtn?.addEventListener("click", async () => {
    const command = updateCliCommand();
    if (!command || !copyStatus) return;

    try {
      await navigator.clipboard.writeText(command);
      copyStatus.textContent = "Copied yt-dlp command to clipboard.";
      copyStatus.className = "form-status success";
    } catch {
      copyStatus.textContent = "Clipboard access was blocked; copy the command directly from the box.";
      copyStatus.className = "form-status error";
    }
  });

  updateCliCommand();
  checkEngine();
})();
