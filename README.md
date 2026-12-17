# NovaLaunch — GitHub Pages Landing Page

A lightweight, responsive product landing page built with plain HTML, CSS, and JavaScript, ready to host on GitHub Pages.

## Project Files

- `index.html` — Semantic landing page structure
- `styles.css` — Responsive dark/light theme styles
- `script.js` — Theme toggle, mobile menu, FAQ accordion, and form validation
- `favicon.svg` — Site icon
- `.nojekyll` — Disables Jekyll processing on GitHub Pages
- `.github/workflows/pages.yml` — GitHub Actions workflow for automatic deployment

## Local Preview

Run a local static server from this folder:

```powershell
python -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

## Deploy to GitHub Pages

1. Create a new repository on GitHub (e.g., `my-landing-page`).
2. Push this project to the `main` branch (via Git CLI, GitHub Desktop, or by uploading the files on GitHub).
   If using Git CLI:
   ```powershell
   git init -b main
   git add .
   git commit -m "Initial landing page"
   git remote add origin https://github.com/<USERNAME>/<REPO>.git
   git push -u origin main
   ```
3. In your GitHub repository, open **Settings → Pages**.
4. Under **Build and deployment → Source**, choose **GitHub Actions**.
5. After the workflow finishes, your site will be live at `https://<USERNAME>.github.io/<REPO>/` (or `https://<USERNAME>.github.io/` if the repo is `<USERNAME>.github.io`).
