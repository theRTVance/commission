# Commission — functions and routes

Generated from source by `scripts/gen-functions.js` (name + the comment above each function, if any).

## backend/src/routes/admin.js

- `downloadBuffer(url, redirects = 3)`
- `getCachedWebp(imageUrl)` — Returns a cached WebP buffer for a seed URL, downloading+converting on first use.
- `attachImage(choreId, imageUrl, imageType, uploaderId, client)`
- `DELETE /test-data`
- `POST /simulate-payday`
- `POST /seed-test-data`
- `POST /run-archive`
- `POST /generate-statement`
- `GET /storage-stats`
- `DELETE /purge-old-data/:days`
- `GET /export`
- `GET /uptime`
- `GET /time`
- `POST /set-time`
- `POST /trigger-job`
- `GET /chatterbox-status`
- `POST /chatterbox-toggle`
- `GET /voice-test/voices`
- `POST /voice-test`
- `checkDb()`
- `_checkChatterboxOnUrl(urlBase, label)`
- `checkChatterbox()`
- `checkChatterboxTurbo()`
- `GET /health`
- `GET /tts-model`
- `PUT /tts-model`
- `GET /default-payday`
- `PUT /default-payday`
- `GET /tts-audition`
- `POST /tts-audition/generate-turbo`
- `orVariantFrom(src)` — OpenRouter audition (2026-11-07). Independent of Chatterbox (no TTS_AVAILABLE gate). GET  /api/admin/tts-audition/or?model=&voice=&instructions=  -> rows with or_url where cached POST /api/admin/tts-a
- `GET /tts-audition/or`
- `POST /tts-audition/generate-or`
- `GET /tts-audition/or-models`
- `POST /restart-service`
- `POST /restart-backend`

## backend/src/routes/auth.js

- `setSessionCookie(res, sessionId, req)` — Helper: set session cookie
- `GET /users`
- `POST /login`
- `POST /logout`
- `GET /me`

## backend/src/routes/banking.js

- `creditBalance(userId, amount, q = db)` — `q` may be a pool-backed db or a transaction client — both expose .query()
- `debitBalance(userId, amount, q = db)`
- `logTxAction(txId, userId, userName, actionType, description, oldVal, newVal)`
- `saveReceiptImage(buffer, txId, filename)`
- `GET /balance/:userId`
- `GET /ledger/:userId`
- `GET /transaction/:id`
- `POST /expense`
- `POST /expense/parent`
- `PUT /expense/:id/approve`
- `PUT /expense/:id/reject`
- `PUT /expense/:id/reverse`
- `POST /punishment`
- `PUT /punishment/:id/dispute`
- `PUT /punishment/:id/approve`
- `PUT /punishment/:id/cancel`
- `PATCH /punishment/:id/amount`
- `POST /note/:transactionId`
- `GET /statements/:userId`
- `GET /statements/:userId/:year/:month`
- `GET /receipt/:transactionId`
- `GET /punishment-image/:transactionId`
- `GET /pending-expenses`
- `GET /family`

## backend/src/routes/chores.js

- `chorePersona(chore)` — Audio URL for a chore announcement. AI-created chores are "assigned" by a character (Timber on odd ids, Grandpa on even — same rule as assigner_name in the SELECTs) and that persona reads the chore. T
- `precacheChore(chore, text, opts)` — Render a chore's announcement audio NOW (at creation/edit): persona voice if it has one, else the normal path. */
- `catchaRequested(req)` — True when the request carries the "Have Catcha comment" tick box. */
- `maybeCatchaComment(chore, { force = false } = {})` — When Timber assigns a chore (AI-created, odd id) Catcha leaves a comment on it, in his own voice. Stored as note_type 'character_comment' (JSON: speaker, name, image, text, audio_url) so the parent wh
- `maybeAgnesReply(chore, otherName, otherText)` — Agnes, Duchess of Chonk speaks LAST on AI-created chores too: she answers Catcha's comment (never the chore itself). Same JSON note shape as Catcha's, so clients draw it with no changes. Never throws;
- `choreAudioUrl(chore, text)`
- `attachDerived(rows)` — Server-derived display values so clients never compute them (money = units x rate). */
- `attachChoreAudio(rows)` — Attach task_audio_url / notes_audio_url (+ the scripts) to chore rows that carry `notes`, `prereqs_summary`, `assigned_user_name`. Single definition: the chore list and the Home Assistant summary both
- `weeklyFamilyDayMap(seriesId)` — All live root chains in a series, keyed by their single weekday. Keyed on series_id (migration 022) rather than the old task_name + assigned_user_id + repeat_type string match, which was one of eight 
- `linkPrereqsDayAware(choreFamily, prereqIds)` — Link `prereqIds` as prerequisites of every {id, day} entry in `choreFamily`. If a prereq is itself a multi-day weekly root, each School-weekday links only to that SAME weekday's Bathroom chain (skippe
- `recacheChoreTts(choreId)` — Re-cache the canonical Grandpa TTS audio for a chore using its CURRENT state. Call after any mutation: /replace, PATCH, comment add, prereq change. Without this, audio cache reflects only the chore's 
- `paletteColour(i)`
- `isTrue(v)`
- `parseJsonField(val, fieldName, res)` — Parse a JSON field from the request body, returning 400 on bad JSON. */
- `saveBoxedScene(buffer, choreId, bbox, colour)` — Scene photo with this chore's box, plus an unboxed copy beside it (<name>.clean.webp) for re-cropping. */
- `saveImage(buffer, choreId, imageType, originalFilename)`
- `choreVisible(chore, user)`
- `resolveReminderTimes(reminders, dueDate)` — Resolve reminder specs to [{type, remindAt: Date}] (unknown specs skipped). */
- `saveChoreReminders(choreId, reminders, dueDate)`
- `parseBool(v, fallback)` — ── GET /api/chores ───────────────────────────────────────────────────────── Query params: status, assignedUserId, createdBy
- `parseNag(v, fallback)` — nag_interval_minutes: whole minutes, 1..1440; 0/'off'/null => NULL (nagging off).
- `GET /`
- `GET /bulk-detect/status`
- `PUT /bulk-detect/tier`
- `POST /bulk-detect/reset-usage`
- `GET /bulk-detect/image/:sessionKey/:filename`
- `bulkRateCheck(userId)`
- `POST /bulk-detect`
- `POST /bulk-confirm`
- `GET /repeating`
- `GET /:id`
- `POST /`
- `POST /predefined`
- `POST /:id/submit`
- `POST /:id/approve`
- `DELETE /:id/images/:imageId`
- `withSeries(req, res, fn)` — ── GET|PUT /api/chores/:id/examples — completed examples for the chore's series ──
- `GET /:id/examples`
- `PUT /:id/examples`
- `POST /:id/reject`
- `POST /:id/adjust-payment`
- `POST /:id/accept-adjustment`
- `POST /:id/comment`
- `POST /:id/images`
- `GET /image/:choreId/:type/:filename`
- `nextPayoutDate(paydayDow = config.PAYDAY_DOW)` — Next payday for a given day-of-week. MUST stay in agreement with the frontend copy in frontend/src/utils/api.js:nextPayoutDate() — they are shown to the same child in the same day (approval push vs th
- `DELETE /:id`
- `PATCH /:id`
- `POST /:id/replace`
- `GET /:id/reminders`

## backend/src/routes/devices.js

- `generateKey()`
- `expiresAt(days = KEY_EXPIRY_DAYS)`
- `effectiveIp(req)`
- `POST /request`
- `GET /poll/:token`
- `GET /requests`
- `POST /requests/:id/dismiss`
- `POST /approve/:id`
- `GET /mine`
- `GET /`
- `PATCH /:id`
- `POST /:id/revoke`
- `POST /refresh`
- `POST /register-user`
- `POST /activate`

## backend/src/routes/ha.js

- `tokenOk(req)`
- `abs(u)`
- `ymd(d)` — ⚠️ Local calendar day, never getUTCDay()/toISOString (CLAUDE.md: UTC day-offset bug, fixed 3x).
- `GET /summary`

## backend/src/routes/launcher.js

- `GET /status`

## backend/src/routes/notifications.js

- `GET /vapid-key`
- `POST /subscribe`
- `DELETE /unsubscribe`
- `POST /fcm-token`
- `DELETE /fcm-token`
- `GET /status`
- `POST /test`
- `POST /report-status`
- `GET /children-status`
- `GET /summary`

## backend/src/routes/predefined.js

- `GET /`
- `GET /pending`
- `GET /all`
- `POST /`
- `PATCH /:id`
- `POST /submit`
- `POST /:id/approve`
- `DELETE /:id`

## backend/src/routes/sync.js

- `GET /stamps`

## backend/src/routes/tts.js

- `getActiveTtsModel()`
- `tmpNameFor(filePath)` — ── Filename helpers ───────────────────────────────────────────────────────── NO HASHING. The filename is derived directly from the text so that any caller (frontend, backend route, preCacheTts, submi
- `textToFilename(text)`
- `audioUrl(text)`
- `audioPath(text)`
- `audioExists(text)`
- `audioUrlTurbo(text)`
- `audioPathTurbo(text)`
- `turboAudioExists(text)`
- `_flushChatterboxQueue(reason)` — Reject and clear everything queued — used when the server can't be woken. The old code logged "dropping queue" but never actually emptied the array, so the queue stayed full forever and kept re-arming
- `_chatterboxSystemdActiveForSvc(svcName)` — Check systemd state for any chatterbox service — does NOT hit Flask HTTP. Use this instead of health checks when Chatterbox may be mid-generation (Flask is threaded=False; /health blocks for the full 
- `_chatterboxSystemdActive()`
- `_drainChatterbox()`
- `_persistQueueRow(text, model = 'standard')` — Persist a queued text to tts_queue so it survives backend restarts. UNIQUE (text, model) means duplicate enqueues are no-ops — fine, the in-memory queue dedupes too via _inflight in generateVariant.
- `_deleteQueueRow(text, model = 'standard')`
- `_markQueueRowFailed(text, errMsg, model = 'standard')` — Record a failed generation. Once a row has burned through MAX_QUEUE_ATTEMPTS it is DELETED rather than left to sit forever.  Until 2026-08-15 this only ever incremented `attempts`, and nothing anywher
- `callChatterbox(text)`
- `_chatterboxReadyOrBusy(port, timeoutMs = 3000)` — Reload pending rows on startup so backend restarts don't lose work.  Readiness gate for the startup queue resume.  Distinguishes the two ways /health can fail, which mean opposite things: - ECONNREFUS
- `_pollChatterboxReadyOrBusy(port, maxMs, intervalMs = 5000)`
- `_resumePersistedQueue()`
- `_prepareForChatterbox(text)` — Preprocess text before sending to Chatterbox — substitutes symbols Chatterbox can't pronounce. */
- `_callChatterboxDirect(text, serverUrl = null)` — Raw HTTP call — called through the queue (standard) or directly (turbo audition). */
- `orGrandpaReady()` — Generate and cache TTS audio for the given text. Resolves with audio URL or null on failure. Safe to call fire-and-forget. File is written atomically (tmp → rename) so readers never see a half-flushed
- `generateVariant(text)`
- `generateTurboVariant(text)` — Generate and cache turbo TTS for a text string. Direct call (bypasses queue) — used by the admin audition page only. Turbo server must already be running; no auto-wake attempted here.
- `preCacheTts(text /*, opts */)` — Pre-cache TTS for a text string. Called fire-and-forget from chore creation and aiReview. One text = one file; no variants, no hashing. The opts object is accepted for backwards compat but ignored.
- `getPoolSlugs()`
- `cleanupExpiredAudio()`
- `GET /status`
- `POST /`
- `_chatterboxHealthCheckOnPort(port, timeoutMs = 3000)` — Poll a Chatterbox /health endpoint on a specific port once. Resolves true if HTTP 200, false otherwise (error or non-200).
- `_chatterboxHealthCheck(timeoutMs = 3000)` — Backwards-compat wrappers
- `_chatterboxTurboHealthCheck(timeoutMs = 3000)`
- `_pollChatterboxUntilReadyOnPort(port, maxMs, intervalMs = 5000)` — Poll a Chatterbox server on a specific port until healthy or timeout. @param {number} port @param {number} maxMs      - total budget in ms @param {number} intervalMs - sleep between polls in ms @retur
- `_pollChatterboxUntilReady(maxMs, intervalMs = 5000)` — Backwards-compat wrapper
- `POST /wake`
- `GET /submit-phrase-status`
- `VOICE_MODE()` — VOICE_MODE: 'openrouter' (default) | 'openai_compat' (self-hosted OpenAI-style speech server at TTS_BASE_URL, optional TTS_API_KEY, optional TTS_MODEL/TTS_VOICE) | 'off' (no generated audio).
- `OR_BASE()`
- `OR_DEFAULTS_V()`
- `orConfigured()`
- `orVariantKey({ model, voice, instructions, clone, speed, prefix })`
- `audioPathOr(text, v)`
- `audioUrlOr(text, v)`
- `orAudioExists(text, v)`
- `orRecordUsage(model, chars)` — Running totals so cost per prompt can be read off after a test. app_settings key 'or_tts_usage' = { "<model>": { calls, chars } }
- `orGetUsage()`
- `cloneRefsFor(name = 'grandpa')`
- `orCloneAvailable(name)`
- `orSynthesize(text, v)` — One OpenRouter speech request -> { mp3: Buffer, input }. Retries 429 (free-model rate limit). */
- `generateOpenRouterVariant(text, v)` — Generate + cache one clip via OpenRouter. v = { model, voice, instructions }. */
- `orListSpeechModels()` — Speech models + per-char pricing from OpenRouter's public models API (cached 1h). */

## backend/src/routes/users.js

- `GET /`
- `GET /:id`
- `POST /`
- `validateNotificationSettings(ns)`
- `PATCH /:id`
- `PATCH /:id/preferred-payday`
- `PATCH /:id/notifications`
- `GET /:id/bank`

## backend/src/routes/webauthn.js

- `GET /register-options`
- `POST /register-verify`
- `GET /admin-list`
- `DELETE /admin-revoke/:credId`
- `GET /auth-options`
- `POST /auth-verify`

## backend/src/jobs/banking.js

- `runArchiveJob(cutoffDays)`
- `generateStatement(userId, year, month)`

## backend/src/jobs/nagReminders.js

- `nagGapMinutes(chore)` — Minutes to wait after the Nth nag (nag_count = nags already sent).
- `runNagJob()`

## backend/src/jobs/notifCheck.js

- `runNotifCheck()`

## backend/src/jobs/overdueNotifications.js

- `effectiveDeadline(chore)` — Returns the effective deadline for a chore. Uses UTC year/month/date from due_date so the calendar day is timezone-safe, then applies window_end as local-time hours/minutes.
- `processOverdueChores(rows, now)`
- `runOverdueJob()` — Export job runner for manual trigger via admin API

## backend/src/jobs/paySummary.js

- `money(n)`
- `whyText(c)`
- `buildSummaries(now = config.getNow()`
- `sendPaySummaries()`

## backend/src/jobs/payments.js

- `isWindowClosed(chore, now)` — Returns true when a chore's submission window has closed for its due date. Mirrors the child-side window check in chores.js POST /:id/submit so that payout-time prereq evaluation matches what the chil
- `getDefaultPaydayDow()` — Family-wide fallback payday for any user with no personal preferred_payday override — set via Settings (admin) → PUT /api/admin/default-payday, stored in app_settings so it's a real server-side value 
- `cleanupOldPaidChores()` — ── Daily Cleanup (midnight) ─────────────────────────────────────────────────
- `runPayout(immediateOnly, todayDow, forceAll = false)` — forceAll=true → pay every approved chore regardless of preferred_payday (used by manual admin trigger)
- `processRepeatingChore(tmpl)`
- `spawnNextInstance(tmplIn)` — Spawn the next instance(s) of a repeating chore.  Weekly + multi-day (repeat_days.length > 1): Spawns one independent chain per selected weekday in the same ISO week as nextDue. The same-day chain kee
- `runWeeklyChoreSpawner()` — Spawn next week's instances for all weekly repeating chores. Runs Friday at 5:05pm (after payday). Finds every weekly chore at the frontier — no pending/active child — and spawns its next occurrence.
- `computeNextDue(tmpl)` — Compute the next due date for a repeating chore. Supports: daily   — +1 day from current due_date weekly  — +7 days (repeat_days[] used for initial scheduling only) monthly — repeat_days[] can hold mu
- `runRepeatJob()` — Export job runners for manual trigger via admin API

## backend/src/jobs/reminders.js

- `runReminderJob()`

## backend/src/jobs/spawnerOverhaul.js

- `localMidnight(d = config.getNow()` — ── Date helpers (LOCAL-anchored — see CLAUDE.md: never use getUTCDay()) ───── Bugs that regressed 3× when UTC was used: weekly chores landed on wrong day because UTC midnight crosses the day boundary 
- `addDays(d, n)`
- `sameLocalDay(a, b)`
- `scheduleIncludes(template, targetLocal)` — ── Schedule predicate: does template's schedule include this date? ──────────
- `dueAtFor(template, targetLocal)` — Build the due_date timestamp for a given target date. Time-of-day priority: repeat_time → template's existing due_date hour/minute → 23:59 (default deadline).
- `getActiveTemplates()` — ── Active templates: the ONE definition ──────────────────────────────────── A repeating chore's root row does double duty: it is both the schedule template and a real, assignable chore. That means it
- `ensureSpawnedToHorizon(template, days = HORIZON_DAYS)` — ── Top-up: ensure instances exist for today through today+6 ────────────────
- `cleanupPastDue()` — ── Cleanup: despawn past-due assigned chores per the rules ─────────────────
- `applyLinkedChoreOutcomes()` — ── End-of-day prereq sweep: convert approved-but-prereq-not-done to $0 ───── Runs at 00:00:01 looking back at "yesterday" — find approved chores whose due_date was yesterday but whose prereqs weren't 
- `catchUpMissingPrereqs()` — ── Catch-up spawn: if a prereq's schedule says today but no instance exists ─
- `runDailyMaintenance()` — ── Daily maintenance: 00:00:01 ─────────────────────────────────────────────
- `runLogicCheck()` — ── Logic check: 00:01:00 ───────────────────────────────────────────────────
- `runVerificationCheck()` — ── Verification: 01:00:00 — re-verify the 00:01:00 fixes ───────────────────

## backend/src/utils/aiProvider.js

- `getAnthropicClient(apiKey)`
- `anthropicComplete({ apiKey, model, content, maxTokens, effort, timeoutMs })`
- `openrouterComplete(args)` — Shared OpenAI-style /chat/completions call. `openrouterComplete` uses it with OpenRouter's URL; `openaiCompatComplete` with a self-hosted server (Ollama / llama.cpp / vLLM) at OPENAI_COMPAT_BASE_URL.
- `openaiCompatComplete(args)`
- `chatCompletions({ apiKey, model, content, maxTokens, effort, timeoutMs, url, label, reasoning })`
- `getProviderConfig(featureKey, { defaultModel } = {})`
- `complete(featureKey, { content, maxTokens = 512, model, effort = 'low', meta } = {})` — @param {'BULK_DETECT'|'AI_REVIEW'} featureKey @param {{content: Array, maxTokens?: number, model?: string}} opts

## backend/src/utils/aiReview.js

- `getClient()`
- `featureEnabled()` — AI completion review can be turned off entirely at install time, or backed by OpenRouter instead of a direct Anthropic key — see aiProvider.js.
- `activeProvider()`
- `providerConfigured()`
- `pickCharacter()`
- `getChoreOverride(taskName)`
- `JUDGMENT_PROMPT(taskName, hasBefore = true)`
- `characterPrompt(character, taskName, verdict, confidence, reason)`
- `loadImg(rel)`
- `callHaiku(content, maxTokens = 512)` — `content` is either a plain string or a normalized array of { type: 'text', text } | { type: 'image', mimeType, base64 } blocks.
- `catchaPoolLine()`
- `pick(a)`
- `composeSystem({ allowGoodEnough, allowManatee, timberTopic, timberMood })`
- `composeOnce({ taskName, childName, verdict, reason, img2Only, img1Only, grandpaFirst }, opts = {})`
- `composeScript(args, opts = {})` — composeOnce with up to 3 tries: the model occasionally drops a speaker or leaves Catcha out of Timber's line. */
- `buildChatLog(lines)` — Render every line in order -> chat_log entries the clients draw as cards. */
- `agnesEnabled()` — ── Agnes, Duchess of Chonk (2026-11-22) — rules: docs/character-rules.md ───────────────────────────── She speaks LAST, after Catcha, and ONLY reacts to what the other characters said (never the chore
- `mentionsCat(...texts)`
- `pickN(a, n)`
- `agnesSystem({ catMode, words = [], nouns = [] })`
- `recentAgnesLines(n = 6)` — Her last few lines (comments + reviews), so the model can avoid repeating the same words/openings. */
- `composeAgnes({ others, verdict, reason, childName })` — One LLM call -> Agnes's display line, or null (caller leaves her out). others = [{name, text}] in speaking order. */
- `appendAgnes(chat_log, { verdict, reason, childName })` — Add Agnes's card after the others. Never throws: on any problem the chat_log simply has no Agnes. */
- `multiEnabled()`
- `isFeedDogChore(t)`
- `catchaFeedDogComment(taskName)` — Feeding the dog is HIS chore-adjacent moment: Catcha always replies, and gets THREE sentences. */
- `catchaChoreComment(taskName, giver = 'his owner Timber')`
- `runAiReview(choreId, characterId)` — Run AI review for a submitted chore. Fires async — do not await in the submit route. Writes result as a chore_note with note_type='ai_review'.  @param {number} choreId @param {string} characterId  — o

## backend/src/utils/audit.js

- `logAction(choreId, userId, userName, actionType, description, oldValue, newValue)` — Append an entry to the audit_log table. Never throws — audit failures should not block main operations.

## backend/src/utils/characters.js

- `cleanLine(characterId, text, { allowManatee = false, allowGoodEnough = false } = {})` — Display-safe text for one line. Returns '' if it can't be made safe (caller falls back). */
- `spokenText(characterId, text)` — What the voice actually reads. Display text is untouched. */
- `canSpeak(characterId)` — True when this install has everything needed to speak as `characterId`. */
- `renderLine(characterId, displayText)` — Render (or fetch from cache) one line in the character's voice. @returns {Promise<string>} the clip URL (/uploads/audio/...)
- `_variant(characterId)`
- `lineUrl(characterId, displayText)` — Sync: where a rendered line lives, and whether it is cached yet. */
- `lineExists(characterId, displayText)`

## backend/src/utils/choreCrop.js

- `clamp(v, lo, hi)`
- `cropWindow([x, y, w, h])`
- `toPixels([x, y, w, h], W, H)` — [x,y,w,h] fractions → pixel rectangle that always lies inside a W x H image. */
- `outline(box, W, H, colour, lw)`
- `lineWidth(W)`
- `makeBoxedScene(buffer, bbox, colour)` — The whole input photo, in colour, with only this chore's box drawn on it. */
- `makeZoomCrop(buffer, bbox, colour)` — A roomy zoom around the box (see cropWindow), same box drawn. */

## backend/src/utils/choreExamples.js

- `abs(rel)`
- `bad(msg)`
- `toIds(v)`
- `selected(seriesId)`
- `list(seriesId)`
- `set(seriesId, { keep, add }, userId)` — keep = example ids that stay; add = proof image ids to copy in. Everything else is removed. */
- `promptBlocks(seriesId)` — Normalized content blocks for the judgment prompt; [] when the series has no usable examples. */

## backend/src/utils/choreMatch.js

- `singular(w)`
- `words(name)`
- `parseSubject(seg)` — Parse ONE subject ("yellow cup", "socks by the couch") into { adjectives, noun, place }. */
- `parseChore(name)` — Parse a chore name into { verb, subjects[], adjectives, noun, place }. A list ("Pick up the yellow cup, blue bowl, and green plate") is split on commas / "and" / "&" into separate subjects that share 
- `fullKey(name)` — Normalized whole name (articles dropped, singular) for exact-duplicate detection. */
- `matchLevel(proposed, existing)` — Compare a proposed chore name with an existing one. 'exact'      same name once articles/plurals are ignored 'same_noun'  same noun phrase, different verb / adjective / place null         different no
- `findMatch(proposed, list)` — Best match for `proposed` in `list` ([{id, task_name, ...}]); exact beats same_noun. */
- `isVague(name)` — True when a chore name doesn't say what the object is ("Pick up green thingy"). The review screen asks for a better name. */

## backend/src/utils/choreSpeech.js

- `formatDueSpeech(dueDate, repeatType, windowStart, windowEnd)`
- `pronounce(text)`
- `buildChoreTtsScript({ taskName, assignedName, dueDate, repeatType, windowStart, windowEnd, isPaid, paymentAmount, prerequisiteNames })` — Main chore script — stable across note edits. Notes/AI commentary go into a SEPARATE MP3 (buildNotesTtsScript) so adding a note doesn't invalidate the main cached file. Frontend plays main → notes in 
- `buildNotesTtsScript({ userNotes, aiNotes })` — Notes addendum script — played AFTER the main chore audio. Returns null when there's nothing to say, so callers can skip pre-caching / playlist entry.

## backend/src/utils/claudeVision.js

- `featureEnabled()`
- `activeProvider()`
- `isConfigured()`
- `fitUnderClaudeLimit(buffer, mimeType)`
- `bboxLog(entry)`
- `buildPrompt({ multi, hasMarkup, guideRails })`
- `normalizeBox(b)` — Any box shape the model might return → [x, y, w, h] as 0-1 fractions, or null. */
- `salvageObjects(t)` — Pull every COMPLETE top-level {...} object out of a (possibly truncated) JSON array, ignoring braces inside strings. */
- `parseJsonArray(text)` — Model text → array. A reply cut off by max_tokens (the OpenRouter fallback did this on an 8-photo batch) used to throw away every chore it had already written; now the complete objects are kept.
- `callModel(content, tier, meta)`
- `detect(entries, tier, { guideRails = '', bulkNotes = '' } = {})` — @param {Array<{buffer:Buffer,mimeType?:string,originalname?:string}>} entries @param {string} tier  'low' | 'mid' | 'god' @param {{guideRails?:string, bulkNotes?:string}} opts
- `detectChoresInImage(imageBuffer, mimeType = 'image/webp', hasMarkup = false, tier = 'mid', opts = {})`
- `detectChoresInImages(imageEntries, tier = 'mid', opts = {})`

## backend/src/utils/email.js

- `sendEmail(to, subject, text, html)` — Send an email. Silently logs if SMTP is not configured. @param {string|string[]} to  Recipient email(s) @param {string} subject @param {string} text   Plain-text body @param {string} [html] Optional H

## backend/src/utils/fcm.js

- `getMessaging()`
- `stringifyData(obj)` — FCM data values must all be strings.
- `sendFcmToUser(userId, msg)` — Send a DATA-ONLY message to every token of a user (the app builds the notification itself: channels, nag sound, action buttons). `msg` is the same shape the Web Push path uses: {title,body,tag,data,ac

## backend/src/utils/nagClips.js

- `loadClips()`
- `shuffle(a)`
- `nextNagAudioUrl()` — Next cached clip URL for a nag, or null if none are rendered yet. */
- `allNagClipFiles()` — Every clip's URL, for the cleanup job to protect. */

## backend/src/utils/notifications.js

- `isSchoolTime(settings, now, currentMinutes, parseTime)` — Is `now` inside one of the child's school windows? settings.school_windows = [{days:[1..5] (0=Sun), start:"HH:MM", end:"HH:MM"}, ...] Legacy fallback: school_start/school_end apply Mon-Fri. settings.s
- `isQuietHours(settings)` — Check if current time falls within a user's quiet hours. Returns true if notification should be held.
- `sendNotificationToUser(userId, payload, { urgent = false } = {})` — Send a Web Push notification to a specific user. Silently fails per-subscription on expired/invalid endpoints.  @param {number} userId @param {object} payload @param {object} [opts] @param {boolean} [
- `sendNotificationToRole(role, payload, opts = {})` — Send a notification to all users with the given role. @param {string} role @param {object} payload @param {object} [opts]  — forwarded to sendNotificationToUser (e.g. { urgent: true })
- `schoolConflicts(userId, whens)` — Which of these moments fall inside the user's school windows? Returns the subset of `whens` (Dates) that would be silenced/in class.

## backend/src/utils/removeImage.js

- `fail(status, msg)`
- `removeReferenceImage(choreId, imageId)`

## backend/src/utils/submitPhrases.js

- `loadApprovedPhrases()`
- `pickSubmitPhrase()`
- `touchSubmitPhrase(phrase)` — Ensure the phrase's MP3 exists in the audio cache dir under its text-derived filename. Cache hit → refresh mtime. Cache miss → copy source MP3 into place. Fire-and-forget; errors are logged but never 
- `loadPools()`
- `bucketForVerdict(verdict)` — Map an AI verdict onto a pool bucket. Anything that is not a completion judgment (blurry photo, wrong room) must NOT be told they did nothing. */
- `poolLine(pool, verdict, idx)` — Text of a pooled line, or null when the pool is unavailable. */
- `cleanSpeech(text)` — Remove banned words from generated text (e.g. the per-photo verdict sentence). */
- `poolSize()`
- `pickPoolIdx(db, userId, pool)` — Pick an index for `pool` for this user, least-recently-used first, so a child hears every line once before any repeats. Falls back to random if the usage table is unavailable — a repeated pun is not w

## backend/src/utils/syncStamps.js

- `bump(userId)`
- `bumpAll()`
- `connectListener()`
- `startSyncStamps()`
- `stampsFor(user)` — child -> only their own entry; parent/admin/kiosk -> every user

## backend/src/utils/sysLog.js

- `sysLog(jobName, level, message, choreId = null, payload = null)`

## backend/src/middleware/auth.js

- `requireAuth(req, res, next)` — Validates session cookie, refreshes rolling expiry, attaches req.user. Returns 401 if no valid session found.
- `requireParent(req, res, next)` — Require parent or admin role — blocks child and kiosk */
- `requireAdmin(req, res, next)` — Require admin role */
- `blockKiosk(req, res, next)` — Block kiosk role — use on requireAuth-only routes that kiosk shouldn't access */

## backend/src/middleware/deviceAuth.js

- `isLanIp(ip)` — Returns true if the IP is a local/private network address. RFC1918 + loopback + Tailscale CGNAT range (100.64.0.0/10) — matches nginx-geoip2.conf's $is_tailscale, which already treats tailnet traffic 
- `deviceAuth(req, res, next)`
- `requireLan(req, res, next)` — Middleware: reject non-LAN requests with 403 */

## backend/src/middleware/requireStepUp.js

- `requireStepUp(req, res, next)`

## backend/src/middleware/upload.js

- `fileFilter(req, file, cb)`

## frontend/src/utils/api.js

- `request(method, path, body, isFormData = false, timeoutMs)`
- `ttsText(text)` — Preprocess text for TTS — replaces ₢ amounts with "Daddy Dollars" */
- `speakFallback(text, onStateChange)` — speechSynthesis fallback (browser built-in voice) */
- `resolveTtsUrl(text, knownUrl, speaker = null)` — Resolve a TTS URL — returns cached MP3 URL or fetches one from backend. Returns null if unavailable.
- `playAudioUrl(url)` — Play a single audio URL. Resolves when done. */

## frontend/src/utils/cropBox.js

- `clamp(v, lo, hi)` — Crop screen geometry. Boxes are fractions (0..1) of the photo. ⚠️ cropWindow() mirrors backend/src/utils/choreCrop.js, which makes the saved picture. Change both.

## frontend/src/utils/imagePair.js

- `isCrop(i)` — A bulk-detected chore has a zoomed picture (bulk_crop) and its scene photo (bulk_full*). They share one slot on screen and alternate. Everything else keeps its own slot.
- `isFull(i)`

