# Installing Commission

Commission runs on one Linux box (Ubuntu or Debian) you control. Nothing needs the cloud;
AI features are optional.

## 1. One command

```bash
git clone <this repo> commission && cd commission
bash install.sh
```

`install.sh` asks every question up front, then runs by itself: PostgreSQL, Node.js 20,
database + migrations, secrets, web-app build, service, health check. It is safe to re-run.

Non-interactive (servers, CI): `bash install.sh --answers answers.env`. Keys are listed at the
top of `install.sh`. Add `--no-systemd` inside containers.

Needs: Ubuntu 22.04+/Debian 12+ on a machine you can reach by IP, 2 GB RAM (more only if you self-host AI), sudo access.

## 2. Choosing AI (optional)

| Option | Cost | Needs |
|---|---|---|
| **OpenRouter (recommended)** | Usually $0 (free models, rate-limited). Paid ≈ $0.0014 per photo if you add credit. | Free account + key, internet |
| Self-hosted | $0 per use, but heavy | 16 GB RAM plus 8 GB swap; slow without a GPU |
| Your own Anthropic key | Pay per use (≈ $0.0014 per photo) | Account + key; no voice |
| None | $0 | Chores, banking and approvals only |

Why we suggest OpenRouter: it is free to start, one key covers photo detection and voice, nothing
heavy runs on your box, and you can add credit later without reinstalling. Prices and free limits
change; see openrouter.ai. Free models are rate-limited and their photo-detection accuracy varies.

Getting a key: create an account at https://openrouter.ai, open https://openrouter.ai/keys, click
**Create Key**. The installer checks the key with a live call before changing anything.

Self-hosting speaks the OpenAI protocol (Ollama, llama.cpp server, vLLM, any OpenAI-style speech
server): give the installer the base URL and model name. Photo detection needs a vision model
(7B+ recommended); accuracy is not validated by us.

## API keys and settings

All keys live in `backend/.env` on your server. That file is never committed. After changing it, run
`sudo systemctl restart choreboard-backend`. Everything here is optional.

| What you want | Settings in `backend/.env` | Where the key comes from |
|---|---|---|
| Voices and photo AI (recommended) | `OPENROUTER_API_KEY`, `VOICE_MODE=openrouter` | https://openrouter.ai/keys |
| Photo AI from Anthropic | `ANTHROPIC_API_KEY`, `BULK_DETECT_PROVIDER=anthropic`, `AI_REVIEW_PROVIDER=anthropic` | https://console.anthropic.com |
| Self-hosted photo AI | `OPENAI_COMPAT_BASE_URL` (and `OPENAI_COMPAT_API_KEY` if your server wants one) | your own server |
| Self-hosted voice | `VOICE_MODE=openai_compat`, `TTS_BASE_URL`, `TTS_API_KEY`, `TTS_MODEL` | your own server |
| Turn photo features on | `BULK_DETECT_ENABLED=true`, `AI_REVIEW_ENABLED=true` | |
| Home Assistant | `HA_API_TOKEN`, `LAN_BASE_URL` | you make the token: `openssl rand -hex 32` |
| Web push notifications | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | `cd backend && npm run gen-vapid` |
| Email alerts | `EMAIL_USER`, `EMAIL_PASS` (and host/port) | your mail provider (Gmail: an App Password) |

The built-in characters' cloned voices use OpenRouter.

**Home Assistant:** full step-by-step setup is in [docs/home-assistant.md](docs/home-assistant.md). Home Assistant
needs only `HA_API_TOKEN`; never give it your OpenRouter or Anthropic keys.

## 3. HTTPS (needed for phones)

Passkeys, the camera and "install to home screen" need HTTPS. The installer asks:

- **selfsigned** (default): installs nginx with its own certificate. Works immediately on your home
  network. Each phone or computer shows a one-time "not private" warning: choose Advanced, then Continue.
  The installer prints the address to open (`https://<this machine's IP>`).
- **none**: you bring your own HTTPS (a Let's Encrypt certificate, Tailscale `scripts/setup-https.sh your-host.ts.net`,
  Caddy, or your own nginx — `install/nginx.conf` is a full example). Point it at `http://127.0.0.1:3001`.

For a real domain name, set it as `APP_DOMAIN` so passkeys bind to it.

## 4. First login

Open the site, choose the admin, enter the 4-digit PIN (the PIN pad takes exactly 4 digits). Add family members in **Users**, then create chores.

## Manual install (no script)

```bash
sudo apt install postgresql curl            # plus Node.js 20+ from nodesource.com
cd backend && npm install --omit=dev
cp .env.example .env                         # fill DB_PASSWORD, WEBAUTHN_RP_ID; run: npm run gen-vapid
SKIP_SCHEMA=1 CHOREBOARD_DB_PASSWORD=<same> bash ../scripts/setup-db.sh
npm run migrate
ADMIN_NAME=You ADMIN_PIN=1234 node ../scripts/seed-admin.js
cd ../frontend && npm install && npm run build
# service: see install/choreboard-backend.service (replace __USER__, __GROUP__, __APP_DIR__)
```

## Troubleshooting

- Server log: `journalctl -u choreboard-backend -n 50`
- Health: `curl -i http://127.0.0.1:3001/api/auth/me` should answer `401`
- Migrations: `cd backend && npm run migrate`
- Web build fails with "crypto is not defined": Node is older than 20.

## Adding your own characters (Settings → Characters)

You can make your own voices with no programming: copy one, give it a picture and a short voice clip, write how it
behaves, test it, then choose which children hear it. **Full guide: [docs/characters.md](docs/characters.md).**
