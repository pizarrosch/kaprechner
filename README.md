# KAPrechner – Landing page with waitlist

A small Node.js server with no framework. It serves the German landing page and stores waitlist sign-ups in PostgreSQL. The only dependency is `pg`.

```
public/      Website (index, Impressum, Datenschutz, CSS, JS)
src/         server.js (HTTP + API), db.js (Postgres / in-memory)
Dockerfile   Build for Coolify
```

## Deploying on Coolify (Hetzner)

1. **Push the code to GitHub** (private repo):
   ```bash
   cd kaprechner
   git init && git add . && git commit -m "Landing page with waitlist"
   git branch -M main
   git remote add origin git@github.com:YOUR-NAME/kaprechner.git
   git push -u origin main
   ```
2. **Create the database:** in Coolify, put it in the same project as the app: *+ New → Database → PostgreSQL → Start*. Copy the **internal** connection URL (`postgres://…`).
3. **Create the app:** *+ New → Private Repository (with GitHub App)* → select the repo, branch `main`.
   - Build Pack: **Dockerfile**
   - Ports Exposes: **3000**
   - Domains: `https://kaprechner.de,https://www.kaprechner.de`
4. **Environment variables** (in the app's *Environment Variables* tab):
   - `DATABASE_URL` = the internal URL from step 2
   - `ADMIN_PASSWORD` = a long random password
   - optional `ADMIN_USER` (default: `admin`)
5. **Deploy.** The table is created automatically on first start. Check: `https://kaprechner.de/healthz` should return `{"ok":true,"store":"postgres"}`.

DNS: at united-domains, create A records for `@` and `www` pointing to the IP of your Hetzner server. Coolify issues the HTTPS certificate automatically.

## Viewing sign-ups

- `https://kaprechner.de/admin/stats` – count, plus breakdown by trade volume and instruments
- `https://kaprechner.de/admin/warteliste.csv` – full export (opens in Excel)

The browser asks for a username and password (`ADMIN_USER` / `ADMIN_PASSWORD`). Without `ADMIN_PASSWORD`, both pages are locked.

## Running locally

```bash
npm install
ADMIN_PASSWORD=test npm run dev   # http://localhost:3000, stores in memory only
```

## Before going live

- [ ] Fill in the placeholders in `public/impressum.html` and `public/datenschutz.html` and get them checked
- [ ] Sign a data processing agreement (AV-Vertrag) with Hetzner in your Hetzner account
- [ ] Set up an email address at kaprechner.de (e.g. kontakt@kaprechner.de) – it's used in the Impressum and Datenschutz pages
- [ ] Decide on prices (currently 99 € / waitlist 49 € in `index.html`, two places: price note + FAQ)
- [ ] Before the first email to the waitlist: pick an email provider and add double opt-in
