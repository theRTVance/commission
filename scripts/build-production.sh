#!/usr/bin/env bash
# build-production.sh — export a clean, Grandpa-only copy of the app for the public repo.
# Usage: bash scripts/build-production.sh [target-dir]   (default: ../commission-production)
# Never touches the working tree. Copies tracked + untracked-but-not-ignored files, then strips
# dev-only material. Non-Grandpa characters stay as dormant code; their audio/image assets are
# removed, so canSpeak() is false for them and every character path is off.
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$SRC/../commission-production}"
rm -rf "$OUT"; mkdir -p "$OUT"
cd "$SRC"
EXCLUDE='^((archives|cold_storage|receipts|statements|audition|cat-voice-tests|auth-spec|docs/audit|docs/superpowers)(/.*)?|CLAUDE\.md|QUICKSTART\.md|install/(setup-wizard\.js|REQUIREMENTS\.md)|backend/config/voices\.json|docs/nag-lines-draft\.md|install/production/.*|docs/(character-rules|catcha-submit-lines|timber-lakes[^/]*)\.md|frontend/public/characters/(agnes|catcha|timber)[^/]*|backend/submit-phrases/(catcha|agnes|timber|audition)[^/]*|backend/voice-clones/.*|HA\.spec|AUDIO_INCIDENT.*|AGENT_NOTES\.md|TTS\.plan|test\.md|ANDROID_HANDOFF\.md|contracts\.md|todo_.*\.md|done_.*\.md|SUDO\.PASSWORD|google-services\.json|Screenshot.*|.*\.mp3)$|^(install/choreboard-chatterbox.*|backend/scripts/(chatterbox-server\.py|verify-audio\.py|pool-.*|render-pools\.js|audio-tick\.sh|render-catcha-submit\.js)|low-bank-balance\.mp3|zero-balance\.mp3)$'
# keep Grandpa's pre-rendered pool/phrase audio (mp3) — re-allow explicitly
git ls-files -co --exclude-standard | while IFS= read -r f; do
  [ -f "$f" ] || continue
  if [[ "$f" =~ $EXCLUDE ]] && ! [[ "$f" =~ ^backend/submit-phrases/grandpa_[0-9]+\.mp3$ ]]; then continue; fi
  mkdir -p "$OUT/$(dirname "$f")"; cp -p "$f" "$OUT/$f"
done
# Grandpa reference clip + transcript only
mkdir -p "$OUT/backend/voice-clones"
cp -p backend/voice-clones/grandpa_choreous.wav backend/voice-clones/grandpa_choreous.txt "$OUT/backend/voice-clones/"
cp -p install/production/VERSION_NOTES.md "$OUT/VERSION_NOTES.md"
# Personal scrub: the owner's kids' names become generic, and their private TTS respellings are dropped.
grep -rIlE 'Alex|Sam' "$OUT" --exclude-dir=node_modules | while IFS= read -r f; do
  perl -0pi -e 's/^[^\n]*\\bAlex\\b[^\n]*\x27Aria\x27[^\n]*\n//mg; s/^[^\n]*\\bSam[^\n]*\x27Kennedy\x27[^\n]*\n//mg; s/\.replace\(\/\\bAlex\\b\/gi, \x27Aria\x27\)//g; s/Alex/Alex/g; s/Sam/Sam/g; s/sam/sam/g' "$f"
done
python3 - "$OUT/backend/submit-phrases/nag-lines.json" <<'PY'
import json,sys
p=sys.argv[1]; d=json.load(open(p))
d['lines']={k:v for k,v in d['lines'].items() if k=='grandpa_choreous'}
json.dump(d,open(p,'w'),indent=1,ensure_ascii=False)
PY
for pj in backend/package.json frontend/package.json; do sed -i -E '0,/"version": *"[^"]*"/s//"version": "0.9.7"/' "$OUT/$pj"; done
# Production defaults
cat >> "$OUT/backend/.env.example" <<'EOF'

# --- production defaults (Grandpa only) ---
AI_REVIEW_CHARACTERS=off
AGNES_ENABLED=off
EOF
echo "Built $OUT ($(find "$OUT" -type f | wc -l) files)"
