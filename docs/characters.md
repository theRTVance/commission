# Making your own characters

## In plain words

A character is a voice that reacts to your family's chores. It has a name, a picture, a voice, a personality and
one or more jobs. You can make your own in the app, with no programming. Only an admin can create or change them.

### What you need

- AI turned on for photo reviews (see [INSTALL.md](../INSTALL.md)).
- An OpenRouter key for the voices (`OPENROUTER_API_KEY`). Voice copying has been tested with OpenRouter's free
  voice model. When the free model is busy, the app uses the paid version of it, which costs a little if your
  account has credit.
- A recording of the voice: **3 to 30 seconds** of **one** person speaking clearly, with no music or background
  noise, and the exact words they say, typed out.
- Permission to use that voice. Record yourself or someone who agrees to it. Do not copy a real person's voice
  without their permission.

### Add one

A fresh install has no voice recordings. The built-in character stays silent until you upload a clip for it the same way.

1. Open **Settings → 🎭 Characters** and press **＋ Add a character**.
2. Pick one to copy, then give yours a name and a short id (lowercase letters, numbers, underscores).
3. Your copy starts **switched off**, so nothing changes for your children while you work on it.
4. Upload a **picture** and the **voice clip**, and type what the clip says.
5. Under **Jobs**, switch on what it should do and rewrite each job's instructions so it sounds like your character.
6. Press **Save**, then **Run the test**. You get about 10 sample lines with audio. Anything that breaks a rule is flagged.
   The test uses your saved version and changes nothing on any chore.
7. Happy with it? Tick **Switched on** and Save.
8. Under **Who hears whom**, choose which children hear it.

### What the jobs do

| Job | What the child notices |
|---|---|
| Checks the photo | It gives the verdict when a photo of finished work is sent in |
| Joins the review | It adds a line to someone else's review, like a pet reacting |
| Has the last word | It speaks last and reacts to what the others said |
| Reads chores out | It is the voice that announces chores and reads notes |
| Comments on chores | It adds a short remark when a chore is created |
| Line when Submit is pressed | A small pool of lines, topped up weekly, played when a child presses Submit |

Start with **Checks the photo**. Add the others once you like how it sounds.

### Writing good instructions

Say who they are, how they talk and what they care about. Say what they must never do. Keep it for children:
short lines, warm, no insults. Two or three example phrases help more than a long description. After every
change, save and run the test.

### If something goes wrong

| What you see | What to do |
|---|---|
| "No voice" next to the character | Upload a voice clip. Until then it stays silent and the others carry on. |
| Test says "no audio" | Check the clip and `OPENROUTER_API_KEY`, then restart the server. |
| Lines flagged "too long" | Raise **Longest line** under Rules, or ask for shorter lines in the instructions. |
| It never appears in reviews | Is it switched on? Does it have a voice? Is it ticked for that child? |
| You made it worse | **Earlier versions** takes you back. Built-in characters also have **Put back the original**. |

Every child always keeps at least one character who checks their work, and verdicts never approve or pay anything.

---

## Reference

- **Stored in:** database tables `characters`, `character_revisions`, `character_user_access`; install-wide
  settings in `app_settings` under `character_global`. Migration `033_characters.sql`.
- **Built-in records:** `backend/src/characters/defaults/*.json`. They are copied into the database on first start.
- **Files you upload:** voices in `backend/voice-clones/`, pictures in `backend/uploads/characters/`. Neither is
  part of the source code, so include both in your backups.
- **Limits:** voice clip 3–30 s; transcript 5–1500 characters; picture up to 5 MB; id lowercase letters, numbers,
  underscores. Word lists accept plain words only.
- **Cast rules:** a character is in a review only when it is switched on, has a working voice, and is allowed for
  that child. A sidekick sits out if a character it needs is missing.
- **Spoken-name fixes and blocked names:** optional `backend/src/characters/install.json`, for example
  `{"spoken_swaps":[{"from":"Siobhan","to":"Shivawn"}],"blocked_names":["Someone"]}`, then run
  `node backend/scripts/import-install-globals.js` and restart.
- **API:** `/api/characters` (admin writes; parents can read the list and the who-hears-whom grid).
- **Older installs:** if `backend/.env` has `AI_REVIEW_CHARACTERS=off`, delete that line (and any
  `AGNES_ENABLED=off`) and restart, or characters you add will not speak in reviews.
