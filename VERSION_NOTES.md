# Version Notes

## 0.9.7 — first public release

- One-command installer (`install.sh`) with an answers-file mode; proven on a clean Ubuntu 24.04 install in CI.
- AI is a choice at install: OpenRouter (usually free), self-hosted (OpenAI-compatible server), your own Anthropic key, or none.
- Voice: OpenRouter or any OpenAI-compatible speech server, or off. Grandpa Choragous is the only character.
- Self-hosted photo detection through a new `openai_compat` provider.
- Docs rewritten for the above.
