# Commission

A self-hosted family chore and allowance tracker, built with accessibility in mind. Parents assign and approve chores; kids complete them with photo proof, earn money, track spending, and get paid on a schedule.

**Every AI feature is optional and opt-in** — the core app works fully without any API keys, no cloud dependency, no external service calls required. Designed to be installable and operable by families on their own hardware.

<p align="center">
  <img src="docs/screenshots/01-login.png" width="200" alt="Login screen">
  <img src="docs/screenshots/03-child-chore-board.png" width="200" alt="Child chore board">
  <img src="docs/screenshots/05-bank-tab.png" width="200" alt="Banking view">
</p>

---

## Features

### Chore workflow
- Predefined chore library + custom chores, with repeat schedules (daily/weekly/monthly)
- Photo proof of completion (camera or gallery), with freehand markup for parent annotations
- Prerequisite chains — a chore can require others to be done first
- Auto-remove past-due chores, independently configurable per chore
- Repeating chore instances spawned per schedule, with full audit trail

### Banking
- Per-user balance ledger with full transaction history
- Chore earnings, punishments (with 7-day dispute window), and expense requests
- Parent approve/reject/dispute flow
- Per-user configurable payday (weekly payout schedule)
- PDF monthly statements with inline proof images

### Optional AI features (all off by default — see [INSTALL.md](INSTALL.md))
- **Bulk chore detection** — point a camera at a messy room, get chore proposals with bounding boxes
- **AI completion review** — automated judge reviews submitted photos and gives feedback
- Backed by Anthropic or OpenRouter.ai, your choice, your API key
- **Voice** — OpenRouter (usually free) or any self-hosted OpenAI-compatible speech server
- **Character creator** — make your own review voices in Settings → Characters and choose which child hears whom ([guide](docs/characters.md))
- **Home Assistant** — read-only summary and chore audio for your dashboard and speakers ([setup](docs/home-assistant.md)); keys are listed in [INSTALL.md](INSTALL.md#api-keys-and-settings)

### Authentication & access control
- PIN login with account lockout
- WebAuthn/passkey step-up for sensitive parent actions
- Device-key based external access (alternative to VPN, works with public DNS)
- Role-based access: admin / parent / child / kiosk (read-only display)

### Notifications
- Web Push (VAPID) — requires HTTPS
- Quiet hours / school hours scheduling per user

### Accessibility
- Installable PWA — works offline for cached views
- OpenDyslexic font option
- Pull-to-refresh
- Built from the ground up with accessibility for neurodiverse users in mind

---

## Screenshots

| | | |
|---|---|---|
| ![Login](docs/screenshots/01-login.png) | ![PIN entry](docs/screenshots/02-pin-entry.png) | ![Chore board](docs/screenshots/03-child-chore-board.png) |
| Profile picker | PIN entry | Child chore board |
| ![Chore detail](docs/screenshots/04-chore-detail.png) | ![Banking](docs/screenshots/05-bank-tab.png) | ![Chore creator](docs/screenshots/06-chore-creator.png) |
| Chore detail | Banking | Chore creator |

---

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Node.js + Express |
| Database | PostgreSQL |
| Frontend | React + Vite (PWA) |
| Images | Sharp → WebP 1280×960 |
| Push | Web Push API (VAPID) |
| Auth | HttpOnly cookies + WebAuthn, 30-day rolling sessions |
| AI (optional) | Anthropic API or OpenRouter.ai |
| Voice (optional) | OpenRouter, or any OpenAI-compatible speech server |
| PDF statements | PDFKit |

---

## Getting started

1. Run `bash install.sh` — see [`INSTALL.md`](INSTALL.md).
2. See [`INSTALL.md`](INSTALL.md) for HTTPS (nginx), choosing AI, the manual install, and troubleshooting.

AI and voice are chosen during `install.sh`; re-run it any time to change them.

Every AI feature is independently optional. Answering "no" to everything gives you a fully working chore board with no external API calls.

---

## Project structure

```
commission/
├── backend/            Node.js/Express API + cron jobs
│   ├── src/
│   │   ├── routes/      API endpoints
│   │   ├── migrations/  SQL schema files (23 migrations)
│   │   ├── jobs/        Cron jobs (payments, spawning, notifications, cleanup)
│   │   ├── utils/       AI provider abstraction, TTS, audit, push helpers
│   │   └── tests/       Feature role access matrix + test suite
│   ├── config/          voices.json — available TTS voices
│   └── scripts/         setup scripts
├── frontend/            React + Vite PWA
│   └── src/
│       ├── views/       Parent, child, kiosk app interfaces
│       ├── components/  Reusable UI components
│       ├── hooks/       Custom React hooks
│       └── utils/       API client, helpers
├── scripts/             Database setup, migrations, seeding
├── install/             nginx/systemd templates, setup wizard, requirements
└── .githooks/           Pre-commit secret scan
```

---

## Contributing

One-time setup after cloning:
```bash
git config core.hooksPath .githooks
```

This activates a pre-commit hook that blocks commits containing secrets. Install [gitleaks](https://github.com/gitleaks/gitleaks#installing) for actual blocking (otherwise it just warns).

See [`CLAUDE.md`](CLAUDE.md) for codebase architecture, conventions, and known regression traps.

---

## Known limitations

### Test suite ⚠️
The test suite has known issues as of 2026-08-15:
- **`npm test` hangs and never exits** — the app registers cron jobs that keep the event loop running. Not safe to use as a verification step.
- `window-deadline.test.js` fails 6 of 19 tests with stale assertions.
- Only 2 of 7 test files are wired into the test runner.
- All tests run against the **live production database**, not a test fixture.

**Recommendation:** Verify changes with targeted manual tests, not `npm test`.

### Known bugs (planned fixes)
- Reference image section collapses after proof edit/markup
- Punishment value field not yet buildable in UI
- Passkey login tap-through sometimes fails on remote access (Tailscale/DNS); registration succeeds but login is unresponsive

---

## License

Private / family use.
