# VoiceDrop

Turn WhatsApp voice notes into clear, readable text with **AssemblyAI** — with person context profiles, granny-proof 3-step onboarding, and Large/Extra Large text modes across **Windows, macOS, iPhone, and Android**.

---

## 1. Windows (Desktop App + Installer)

- Ready-to-share installer (with custom VoiceDrop icon): **`dist/VoiceDrop Setup 1.0.0.exe`**
- Rebuild anytime:
  ```powershell
  npm run build:win
  ```
- Supports dragging into the window, dropping onto the Desktop icon, and auto-ingesting files saved from WhatsApp Desktop into `Downloads\VoiceDrop`.

---

## 2. macOS (Desktop App)

- Native macOS support is built in (macOS traffic-light titlebar, dragging voice notes onto the Dock icon, and Apple Silicon + Intel `.dmg` packaging).
- **Build on a Mac:**
  ```bash
  npm install
  npm run build:mac
  ```
  Outputs `.dmg` and `.zip` installers for both Apple Silicon (`arm64`) and Intel (`x64`) inside `dist/`.
- **Or build without a Mac (free via GitHub Actions):**
  Push this repo to GitHub and trigger **Actions → Build VoiceDrop (Windows & macOS) → Run workflow** (defined in `.github/workflows/build.yml`) to download the ready-made macOS `.dmg` artifacts.

---

## 3. iPhone & Android (Installable Mobile App / PWA)

The `web/` folder is a mobile-first Progressive Web App with custom VoiceDrop Home Screen icons, Android **WhatsApp Share Sheet** integration, iPhone **Add to Home Screen** mode, and a tiny stateless AssemblyAI proxy (required because AssemblyAI blocks direct browser CORS calls).

### Deploy free in 1 minute (Cloudflare Workers with Static Assets — recommended for iPhone & Android anywhere)
1. Sign in to Cloudflare once:
   ```powershell
   npx wrangler login
   ```
2. Deploy VoiceDrop live:
   ```powershell
   npm run deploy:web
   ```
   *(Optional)* Run `npx wrangler secret put ASSEMBLYAI_API_KEY --config web/wrangler.jsonc` if you want a private family URL where your mom doesn't even have to paste a key.
3. Open your live `https://voicedrop.<your-subdomain>.workers.dev` link on:
   - **Android (Chrome):** Tap **Install** at the top → VoiceDrop appears directly inside **WhatsApp → Share → VoiceDrop**!
   - **iPhone (Safari):** Tap **Share → Add to Home Screen** → opens full-screen like a native app with the VoiceDrop icon.
   - **Mac (Safari / Chrome):** Also works as a web app (`File → Add to Dock` in Safari).

### Run locally on your own Wi-Fi (for testing)
```powershell
npm run web
# Opens on http://localhost:3456
```
