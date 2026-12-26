# Krikbuzz Live — Ownership Transfer & Handover Guide

This document provides the exact checklist for **Kishan** (`kishankarthik44`) to take full, independent ownership of **Krikbuzz Live** — including GitHub authorship, Railway hosting, managed PostgreSQL, Gemini API credentials, and admin access.

---

## 1. Ownership & Credential Control

- **Repository**: `https://github.com/kishankarthik44/KRIKBUZZ.git` (configured as `origin`, based on existing commit `7aa6dc60` on `main` — no force-push required).
- **Zero Secrets in Source Control**: `.env`, `.pgdata/`, `.pgdata-test/`, `node_modules/`, and `dist/` are excluded via `.gitignore` and verified clean.
- **Exclusive Control**: Ensure every external service and secret is created and owned exclusively under Kishan's own accounts:
  - **GitHub Account**: Authenticate directly via Git Credential Manager / browser OAuth as `kishankarthik44`.
  - **Gemini API Key**: Generate and manage `GEMINI_API_KEY` inside Kishan's own Google AI Studio / Google Cloud project (`gemini-3.5-flash-lite`). Replace any temporary development key in local `.env` if needed.
  - **JWT Secret**: Generate a fresh, unique random secret (`>= 32` characters) for production Railway variables.
  - **Hosting & Database**: Provision Railway Web Service + Railway Managed PostgreSQL under Kishan's own Railway account (confirm plan/usage billing before enabling paid tiers).
  - **Admin Account**: Provision the first admin account after deployment using `npm run admin:seed:prod` with Kishan's own chosen email and strong password (zero hardcoded admin credentials exist in code).

---

## 2. How Kishan Commits & Pushes to GitHub (`main`)

Local `main` is already aligned to `origin/main` (`7aa6dc60`, the 1-line `# KRIKBUZZ` stub) so your commit will fast-forward cleanly without overwriting Git history or force-pushing.

1. **Configure your real Git author identity**:
   ```powershell
   # Use your GitHub account email (or GitHub noreply email if preferred)
   git config user.name "kishankarthik44"
   git config user.email "<your-github-email>"
   ```
   *(If `git` is not yet in your PowerShell `PATH`, restart your terminal or invoke `& "C:\Program Files\Git\cmd\git.exe"`.)*

2. **Inspect the audited workspace before committing**:
   ```powershell
   git status --short
   git check-ignore -v .env .pgdata node_modules dist
   ```
   Verify that `.env`, `.pgdata/`, `node_modules/`, and `dist/` do **not** appear in `git status`.

3. **Stage, commit, and push to `origin main`**:
   ```powershell
   git add -A
   git commit -m "Add Krikbuzz Live full-stack application, tests, docs, and Railway config"
   git push -u origin main
   ```
   - When Git Credential Manager opens the GitHub sign-in window in your browser, sign in as `kishankarthik44` to authorize the push.
   - Never use `--force`; the push will fast-forward cleanly on top of `7aa6dc60`.

4. **Verify upload**:
   - Visit `https://github.com/kishankarthik44/KRIKBUZZ` in your browser.
   - Confirm `README.md`, `client/`, `server/`, `shared/`, `prisma/`, `tests/`, `docs/`, `Dockerfile`, and `railway.json` are visible, and confirm `.env` is **not** present.

---

## 3. Deploying to Railway (When Ready)

Follow the complete step-by-step runbook in [docs/DEPLOYMENT.md](./DEPLOYMENT.md):
1. Create a new Railway project from `kishankarthik44/KRIKBUZZ` (Railway detects `railway.json` and `Dockerfile`).
2. Add **Railway PostgreSQL** and link `DATABASE_URL=${{Postgres.DATABASE_URL}}`.
3. Set `NODE_ENV=production`, a fresh `JWT_SECRET`, `AI_PROVIDER=gemini`, `AI_MODEL=gemini-3.5-flash-lite`, `GEMINI_API_KEY`, and `AI_COMMENTARY_BATCH_WINDOW_MS=5200` in Railway Variables (leave `PORT` unset).
4. Generate the public HTTPS/WSS domain and verify `/api/health` and `/api/health/ready`.
5. Provision your admin account once via Railway Shell:
   ```bash
   npm run admin:seed:prod -- --email=admin@yourdomain.com --password="StrongUniquePassword123!" --name="Match Referee"
   ```
6. Run the public acceptance suite against your live HTTPS URL:
   ```powershell
   $env:TARGET_URL = "https://<your-app>.up.railway.app"
   npm.cmd run test:acceptance
   ```

---

## 4. Contribution History & Competition Disclosures

- **Accurate History**: Do not fabricate or backdate Git commits. Your commit(s) should accurately reflect the real work and handover state.
- **Competition Disclosures**: In accordance with **India AI Open Round 2** guidelines, keep accurate records of authorship, any AI coding assistant usage (e.g., Google Antigravity / Gemini), and any collaboration/handover disclosures required in the competition submission form, and be prepared to explain all architectural and implementation decisions using [docs/ARCHITECTURE.md](./ARCHITECTURE.md), [docs/DECISIONS.md](./DECISIONS.md), and [docs/WALKTHROUGH.md](./WALKTHROUGH.md).
