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

  // Client-side form validation & demo feedback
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

  // Interactive yt-dlp command builder
  const ytUrlInput = document.getElementById("yt-url");
  const ytModeSelect = document.getElementById("yt-mode");
  const ytQualitySelect = document.getElementById("yt-quality");
  const ytStartInput = document.getElementById("yt-start");
  const ytEndInput = document.getElementById("yt-end");
  const ytOutput = document.getElementById("ytdlp-output");
  const copyBtn = document.getElementById("copy-ytdlp");
  const copyStatus = document.getElementById("copy-status");

  const quoteArg = (value) => `"${value.replace(/"/g, '\\"')}"`;

  const buildYtdlpCommand = () => {
    if (!ytOutput) return "";
    const rawTarget = ytUrlInput?.value.trim() || "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const target = /^https?:\/\//i.test(rawTarget) || rawTarget.startsWith("ytsearch")
      ? rawTarget
      : `ytsearch1:${rawTarget}`;

    const mode = ytModeSelect?.value || "video-audio";
    const quality = ytQualitySelect?.value || "1080";
    const start = ytStartInput?.value.trim() || "";
    const end = ytEndInput?.value.trim() || "";

    if (ytQualitySelect) {
      ytQualitySelect.disabled = mode === "audio-only";
    }

    const parts = ["yt-dlp"];

    if (mode === "audio-only") {
      parts.push("-x", "--audio-format mp3", "--audio-quality 0");
    } else if (mode === "video-only") {
      parts.push(`-f ${quoteArg(`bestvideo[height<=${quality}]`)}`);
    } else {
      parts.push(
        `-f ${quoteArg(`bestvideo[height<=${quality}]+bestaudio/best[height<=${quality}]`)}`,
        "--merge-output-format mp4"
      );
    }

    if (start || end) {
      const range = `*${start || "00:00:00"}-${end || "inf"}`;
      parts.push(`--download-sections ${quoteArg(range)}`);
    }

    parts.push("-o", quoteArg("%(title)s.%(ext)s"), quoteArg(target));

    const command = parts.join(" ");
    ytOutput.textContent = command;
    return command;
  };

  [ytUrlInput, ytModeSelect, ytQualitySelect, ytStartInput, ytEndInput].forEach((el) => {
    el?.addEventListener("input", buildYtdlpCommand);
    el?.addEventListener("change", buildYtdlpCommand);
  });

  copyBtn?.addEventListener("click", async () => {
    const command = buildYtdlpCommand();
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

  buildYtdlpCommand();
})();
