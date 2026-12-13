# Version Notes

## Unreleased

- Character creator (Settings → Characters): make your own characters with a picture, a cloned voice, their own instructions and jobs, test them, and choose which children hear them. Guide: `docs/characters.md`.
- Home Assistant: read-only summary and chore audio, setup in `docs/home-assistant.md`.
- Every API key and setting is listed in `INSTALL.md`.
- Fixed: the self-hosted voice option in the installer. Existing installs: remove `AI_REVIEW_CHARACTERS=off` from `backend/.env` to let added characters speak.

## 0.9.7 — first public release

- One-command installer (`install.sh`) with an answers-file mode; proven on a clean Ubuntu 24.04 install in CI.
- AI is a choice at install: OpenRouter (usually free), self-hosted (OpenAI-compatible server), your own Anthropic key, or none.
- Voice: OpenRouter or any OpenAI-compatible speech server, or off. Grandpa Choragous is the only character.
- Self-hosted photo detection through a new `openai_compat` provider.
- Docs rewritten for the above.
