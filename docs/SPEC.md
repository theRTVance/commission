# Commission — Canonical System Specification

A self-hosted family chore-tracking and banking system designed for accessibility-first workflows, including text-to-speech support, photo-based proof of work, and transparent payment and dispute resolution.

**Version:** 0.9.x  
**Last Updated:** 2026-08-15  
**Status:** Production (with known gaps listed below)

---

## Table of Contents

1. [System Overview](#system-overview)
2. [Authentication & User Management](#authentication--user-management)
3. [User Roles & Access Control](#user-roles--access-control)
4. [Chore Lifecycle & Statuses](#chore-lifecycle--statuses)
5. [Recurring Chores & series_id](#recurring-chores--series_id)
6. [Chore Submission & Approval Workflow](#chore-submission--approval-workflow)
7. [Payment System](#payment-system)
8. [Banking & Ledger System](#banking--ledger-system)
9. [Image Handling](#image-handling)
10. [Text-to-Speech & Audio](#text-to-speech--audio)
11. [Notifications](#notifications)
12. [Database Schema](#database-schema)
13. [API Patterns](#api-patterns)
14. [Technical Stack](#technical-stack)
15. [Deviations from Original Spec](#deviations-from-original-spec)
16. [Known Gaps](#known-gaps)

---

## System Overview

**Commission** (originally named Choreboard) is a self-hosted family chore management and banking system. It enables:

- **Parents/Admins** to create and assign chores, approve submissions, adjust payments, manage users, and configure system settings
- **Children** to view assigned chores, submit proof of work (photos), respond to rejections or payment adjustments, track pending payments, and manage a bank ledger
- **Kiosk mode** for display-only access (chores and banking visible but no writes allowed)

### Core Principles

1. **Accessibility First** — Text-to-speech on all content, visual status indicators, photo-based proof eliminates reading requirements
2. **Photo Proof** — All child submissions require image evidence; all rejections show marked-up images explaining what's needed
3. **Audit Trail** — Every action (create, edit, approve, reject, adjust, pay) is timestamped and attributed to a user; non-repudiable history
4. **Fair Finances** — Payment adjustments require child acceptance or resubmission with more proof; punishment disputes have 7-day windows; all transactions documented in ledgers with monthly statements
5. **Accountability** — Required justifications for rejections, payment changes, and unpaid chores; preventing weaponized ambiguity

---

## Authentication & User Management

### Authentication Methods

1. **PIN-based (Primary)**
   - 4-digit numeric PIN (configurable length)
   - No external authentication services required (solves age-restriction issues with third-party services)
   - Rate limiting: Account locked after 5 failed attempts, expires after configured timeout

2. **HttpOnly Cookies (Session Management)**
   - 30-day rolling expiration (refreshed on each request)
   - Stored server-side in `sessions` table with encrypted user_id
   - Prevents XSS attacks (JavaScript cannot access cookies)
   - Automatic cleanup of expired sessions

3. **WebAuthn / Passkeys (Supported)**
   - Optional passwordless login using device credentials
   - Stored in `webauthn_credentials` table
   - Fallback to PIN if passkey unavailable

4. **Device Auth (New)**
   - Device tokens for trusted device recognition
   - Reduces re-authentication friction on returning devices

### User Management

**Users Table Columns:**
- `id` (SERIAL PRIMARY KEY)
- `name` (TEXT, required)
- `email` (TEXT UNIQUE, optional)
- `role` (TEXT: 'child', 'parent', or 'admin')
- `pin_hash` (bcrypt)
- `avatar_color` (default purple)
- `is_active` (BOOLEAN)
- `notification_settings` (JSONB: sleep hours, school hours, per-type notification preferences)
- `preferred_payday` (INT: 0-6 for Sunday-Saturday; weekly payout filters by this day)

**Admin Capabilities:**
- Add/remove/deactivate users
- Change user roles
- Reset PINs
- Configure per-user notification schedules (sleep hours, school hours, quiet time periods)
- Enable dev mode for testing (`commission-dev-mode` localStorage flag)

---

## User Roles & Access Control

### Child Role
- **Authentication:** 4-digit PIN
- **Can read:** Own chores, own progress, own bank ledger
- **Can submit:** Chore proof photos, responses to rejections/adjustments, comments/notes
- **Cannot do:** Approve/reject/adjust payments, create chores (only self-assign predefined ones), view other kids' data
- **Access control:** Enforced by `requireAuth` middleware; some routes additionally blocked by `blockKiosk` if child is a kiosk display
- **Submission window enforcement:** Window start/end only applies on the due date; past-due chores are always submittable unless `deadline_enforced=true` (hard close)

### Parent Role
- **Authentication:** 4-digit PIN or optional password
- **Can read:** All child chores, all kids' progress, all bank ledgers
- **Can submit:** Create chores, assign to any child, self-assign own chores
- **Can approve:** Chore submissions (quick approve or detailed review with image markup)
- **Can adjust:** Payment amounts with required justification; triggers child notification and admin alert
- **Can manage banking:** Create/approve/dispute expenses and punishments for any child
- **Cannot:** Change user roles, add/remove users, modify system settings (admin-only)
- **Access control:** Enforced by `requireParent` middleware (blocks both child and kiosk)

### Admin Role
- **All parent capabilities PLUS:**
- Add/remove/deactivate users
- Change user roles and permissions
- Configure system settings (payday, notification intervals, image quality, etc.)
- Manage predefined chore library (approve parent submissions, edit defaults)
- Receive alerts for payment disputes, punishments, and system events
- Export data and view audit logs
- Access dev-mode endpoints (`/api/admin/set-time`, `/api/admin/trigger-job`, `/api/admin/test-data`)

### Kiosk Role (Read-Only Display)
- **Cannot authenticate** — access via shared device/tablet
- **Can view:** Current chores, progress, bank balances, transaction history
- **Cannot do:** Anything (all writes blocked by `blockKiosk` middleware)
- **Use case:** Shared family display, child device with restricted access
- **Access control:** Explicitly rejected from all routes that perform writes

---

## Chore Lifecycle & Statuses

### Statuses

A chore progresses through statuses in a fixed state machine. Valid transitions are enforced by the backend.

```
assigned
  ├─→ submitted
  │     ├─→ approved
  │     │     └─→ paid
  │     └─→ rejected
  │           └─→ submitted (child resubmits)
  │
  ├─→ payment_adjusted (parent changed units AFTER submission)
  │     ├─→ approved (child accepted adjustment)
  │     │     └─→ paid
  │     └─→ submitted (child resubmitted more proof)
  │
  └─→ deleted (parent or admin removes)
```

**Assigned:** Chore created and visible to assigned child. Child can view task, reference images, notes, due date, and payment amount. Awaiting submission.

**Submitted:** Child submitted proof photos and (if applicable) unit count. Visible in child's "My Progress" and parent's "Parent Hub → Pending". Awaiting approval/rejection.

**Rejected:** Parent rejected submission. Task returned to child's "Chore List" with rejection note and marked-up reference images. Child can resubmit with new proof or accept rejection. No payment occurs.

**Approved:** Parent approved submission. Chore queued for payment. If `pay_immediately=true`, processed within 1 hour; otherwise, processed at configured weekly payout time (default Friday 5pm).

**Payment_Adjusted:** Parent modified payment units/amount after submission, with required justification. Visible to child with original vs. adjusted breakdown. Child can accept adjusted amount (auto-approved for payment) or resubmit with more proof.

**Paid:** Payment processed and transferred to child's bank balance. Paid chores retained in database for 90 days from payment date (configurable), then auto-deleted by daily cleanup job.

**Deleted:** Parent or admin removed the chore. History entries and audit logs preserved; images may be deleted after retention window.

---

## Recurring Chores & series_id

### The Problem series_id Solves

A "multi-day weekly chore" (e.g., "School Mon–Fri") is not a single database row. It is **N independent root rows** (one per weekday: Monday root, Tuesday root, Wednesday root, etc.), each with its own `parent_chore_id IS NULL` and independent spawn chain.

Prior to migration 022 (2026-08-09), there was no explicit link between these sibling weekday rows. Every feature that needed to operate on "the chore as a family" re-derived the relationship by string-matching (task name + assigned user + repeat type). Over time, **eight different query sites** developed, each using slightly different predicates:

- Prerequisites linking to one weekday only instead of all
- Payouts silently calculating $0 on off-days
- Edits spawning duplicate instances
- Deleted chores mysteriously resurrecting via child spawns
- Pickers showing the same chore three times

Every repeating-chore bug in the system's history is two of these derivations disagreeing.

### series_id Solution

**series_id is a UUID that explicitly identifies a chore family.** Every row that represents "the same recurring chore" carries the same `series_id`:

- All sibling weekday chains (Monday, Tuesday, Wednesday roots) share one series_id
- Every spawned instance from any weekday chain inherits the template's series_id
- Standalone one-off chores also get a series_id (their own), eliminating NULL branches in queries
- Family lookup becomes `WHERE series_id = $1` everywhere—one answer, guaranteed

### Invariants (Enforced in Code)

1. **series_id is assigned once at creation and NEVER changes**
2. **A spawned instance inherits its template's series_id verbatim** (do not mint a new one)
3. **A new sibling weekday chain inherits the series_id of the chore it joins** (do not mint a new one)
4. **Rows with repeat_type='none' still get a series_id** (never leave it NULL)
5. **INSERT statements for spawned/sibling instances MUST explicitly pass the parent's series_id** (do not let the DEFAULT fire)

### Repeating Chore Schedules

**Daily:** New instance created every 24 hours at `repeat_time` if previous instance is completed

**Weekly:** New instance created at `repeat_time` on each day in `repeat_days` (e.g., `{1,3,5}` = Mon/Wed/Fri) if previous instance is completed

**Monthly:** New instance created on `repeat_day_of_month` at `repeat_time` if previous instance is completed

**Spawning Logic:** Only if the previous instance is in 'approved' or 'paid' status. If previous is still 'submitted' or 'assigned', the old instance is cancelled and a new one created (no stacking).

**Spawn Authority:** `backend/src/jobs/spawnerOverhaul.js` is the **sole live spawner**. Legacy spawn functions in `payments.js` are dormant and only invoked by admin trigger (`/api/admin/trigger-job`).

---

## Chore Submission & Approval Workflow

### Creation (Parent)

Parent fills ChoreCreator form in strict field order:
1. **Images** (reference photos: optional, unlimited)
2. **Task Name** (required, 1-255 chars)
3. **Assigned To** (required: self, child, or parent)
4. **Notes** (optional, unlimited; read aloud available)
5. **Notifications** (optional: yes/no to push notifications)
6. **Schedule** (optional: due date, repeat, submission windows)
7. **Payment** (required: base units, rate per unit; optional: pay immediately, unpaid flag with reason)
8. **Repeat** (optional: frequency, specific days, cleanup rules)

### Submission (Child)

**Predefined Chore Self-Assignment:** Child selects from dropdown (organized by room category and emoji), immediately begins work, then submits proof afterward. Skips "assigned" status—goes straight to "submitted" after submission.

**Parent-Created Chore Submission:**
1. Child opens assigned chore
2. Taps "Submit" button
3. Camera/gallery flow to capture proof photo(s) (minimum 1 photo required)
4. Auto-resized to 1280×960 and converted to WebP (q85)
5. Optionally adjusts unit count (if `advanced_pay=true`)
6. Optionally adds comment/note
7. Confirms submission

**Submission Result:**
- Status changes to "submitted"
- Visible in child's "My Progress" tab
- Visible in parent's "Parent Hub → Pending" tab
- Push notification sent to all parents: "{Child Name} submitted {Task Name}"
- Audio cached for TTS delivery

### Approval & Rejection

**Quick Approve:** Parent sees "Submitted" card and taps "Approve" → status immediately becomes "approved", child notified, queued for payment.

**Detailed Review:**
1. Parent clicks into submitted chore detail view
2. Views all proof photos (carousel or grid)
3. Optionally draws red markup circles/freehand on images to highlight issues
4. Optionally adjusts unit count with required justification
5. Chooses: Approve, Reject, or Adjust Payment

**Rejection Workflow:**
1. Parent clicks "Reject"
2. **Required:** Rejection note (minimum 10 characters configurable)
3. **Optional:** Markup on proof image(s) to show what needs fixing
4. Submits rejection
5. **Result:**
   - Status: "rejected"
   - Marked-up image(s) added to chore's reference photos (child sees what parent circled)
   - Rejection note read aloud to child
   - Task returns to child's "Chore List" for retry
   - History: "{timestamp}: {Parent Name} Rejected - {reason}"

**Payment Adjustment Workflow:**
1. Parent changes unit count from submitted value (e.g., 15 → 7 pounds)
2. **Required:** Justification (minimum 10 characters)
3. Submits adjustment
4. **Result:**
   - Status: "payment_adjusted"
   - Notification to child: "Payment adjusted to {new amount}"
   - **Admin alert:** "Payment dispute: {Task Name} by {Child Name}"
   - Task shows original vs. adjusted with parent's reason
   - Child has two options:
     a. **Accept:** Auto-approved for payment (no second parent review)
     b. **Resubmit:** Adds more proof photos, resubmits at original unit count (goes back to "submitted")

---

## Payment System

### Payment Types

**Regular Weekly Payment (Default)**
- Processed once weekly at configured time (default: Friday 5:00 PM)
- Cron job runs nightly to filter by user's `preferred_payday` and process matching users
- Chores approved before payout time queued for that payout; approved after wait until next cycle
- Batch processing: All approved chores for a user paid in one transaction

**Immediate Payment**
- Flagged with `pay_immediately=true` at creation
- Processed hourly (configurable interval)
- Use cases: Large one-time jobs (mow lawn, major cleanup)
- Note: Per-user `preferred_payday` does NOT apply to immediate-pay chores; they process hourly regardless

**Unpaid Chores**
- Parent toggles `is_paid_chore=false` at creation
- **Required:** Unpaid reason (minimum 10 characters)
- Reason NOT displayed to child (avoids wagging the reason in their face)
- Reason visible only in parent/admin history view
- No payment occurs; chore can still be completed for tracking
- History: "{timestamp}: {User} Marked Unpaid - {reason}"

### Payout Process

```
1. Weekly cron runs nightly (23:59) to identify users whose preferred_payday matches today
2. Query: SELECT * FROM bank_transactions JOIN chores WHERE 
           transaction_type='approved' AND approved_at < payout_time AND user.preferred_payday = TODAY
3. For each matching chore:
   - Add to bank_transactions (earning type)
   - Update bank_balances.balance += amount
   - Update chore.status = 'paid'
   - Record paid_at timestamp
   - Create audit_log entry
   - Queue push notification to child
4. Update 90-day cleanup deadline on paid chore
```

### Pending Balance Display

**Visible to Child in Bank tab:**
- Current balance (large display)
- Breakdown:
  - "Pending Approval": Sum of submitted chores awaiting parent decision
  - "Pending Payout": Sum of approved chores awaiting payment processing
  - "Total Pending": Both categories combined
- Next payout date: "Next payout: {Day}, {Month} {Date} at {Time}"

---

## Banking & Ledger System

### Bank Ledger (Transactions)

The bank ledger shows all financial transactions tied to a child's account. Not all transactions are visible to children; parents see additional red-flagged uncompleted tasks.

**Transaction Types:**

1. **Earnings** (Green text)
   - Source: Paid chores
   - Display: Grouped by task name (expandable). "Dukey Scoopy (3x) +₢9.00" expands to show three individual dates/amounts
   - Clicking shows proof image(s) from original submission

2. **Expenses** (Red text, kid-created or parent-created)
   - **Kid-Created Expense:**
     - Kid navigates Bank → Add Expense
     - Selects Simple or Advanced invoice mode
     - Uploads receipt (preferred) or item photo (with optional 10% penalty)
     - Submits for parent approval
     - Any one parent can approve (no second parent required)
     - Immediately deducted on approval
   - **Parent-Created Expense:**
     - Parent adds expense directly to child's ledger
     - Immediately deducted (parent authority, no approval needed)
     - Child can add dispute note, parent can reverse voluntarily
   - **Reversal:** Within 2 weeks, creates refund transaction. After 2 weeks, creates offsetting transaction to preserve monthly statement integrity

3. **Punishments** (Red text)
   - **Required fields:** Amount, explanation (minimum 25 characters)
   - **48-hour dispute window:** Other parent can dispute within 48 hours
   - **Auto-approval:** If no dispute filed, auto-approved after 48 hours
   - **Disputed flow:** Requires both parents to agree (approve both, reject both, or stalemate indefinitely)
   - **While disputed:** Hidden from child's ledger, no deduction
   - **Reversal window:** 7 days (admin can reverse within window)

4. **Unpaid Chores** (Parent view only, never visible to child)
   - Displayed in red if chore was assigned and NOT completed
   - Shows in parent's ledger view as "Make Bed - NOT COMPLETED"
   - Child's ledger never shows unpaid chores (only paid earnings, expenses, punishments)

### Monthly Statements

**Auto-Generated:** End of each month at 23:59, one PDF per child

**Content:**
- Opening and closing balance
- Total earned, total spent, net change
- Optional charts (pie, bar, line graphs)
- Full transaction list with dates, descriptions, amounts

**Retention:** Indefinite (never deleted); all users can access via Bank → Statements

### Balance Management

**Current Balance Formula:**
```
Balance = Earnings - (Expenses + Punishments)
```

**Negative Balance Handling:**
- Child at negative balance: Cannot create new expenses (flagged as "request pending parent approval")
- Parent can add expenses/punishments to child regardless of balance (unlimited debt)
- Notifications sent when child goes negative

---

## Image Handling

### Upload & Storage

**Process:**
1. Child captures or selects image (camera or gallery)
2. Client-side resize to preserve aspect ratio, scale to 1280×960 minimum
3. Convert to WebP format (quality 85)
4. POST to `/api/chores/{choreId}/images` with multipart form data
5. Server stores in `backend/uploads/images/{choreId}/{type}/`
6. Database record in `chore_images` table with metadata

**Organization:**
```
/uploads/images/
  /{chore_id}/
    /reference/
      img_001.webp    (parent's "this is what clean looks like" photo)
      img_002_markup.webp (parent's marked-up version)
    /proof/
      img_001.webp    (child's proof submission)
      img_002.webp    (child's second angle)
    /markup/
      img_001_rejection_markup.webp  (parent's marked-up rejection feedback)
```

### Image Markup Tool

**Available in:** Chore detail view, accessible to parents/admins during chore creation, rejection, or payment adjustment

**Tools:**
- Freehand red marker (finger on mobile, mouse on desktop)
- Optional circle tool (tap to create red circle)
- Undo, Clear buttons

**Workflow:**
1. Parent opens image in editor
2. Draws annotations (freehand or circles)
3. Saves marked-up version
4. Original preserved in chain of custody
5. New marked-up image added to chore's images
6. Audit log: "{timestamp}: {User} Added Markup to Image"

**Use Cases:**
- **During creation:** Mark reference photos to highlight what "clean" looks like
- **During rejection:** Circle items in child's proof that weren't completed
- **During adjustment:** Point out the specific part of the photo that contradicts the unit count

### Retention

**Active images:** Kept as long as chore exists or 90 days from paid date (whichever is longer)

**Cleanup job:** Daily at 2 AM, deletes images associated with chores older than 90 days

---

## Text-to-Speech & Audio

### Core Concept

Every text element in the UI has an associated audio file cached on the server. Tapping the 🔊 icon plays back that audio.

### Audio URLs

**Generated by `audioUrl(text, context)` function** (`frontend/src/utils/tts.js`)

The function:
1. Converts text to a filesystem-safe filename slug via `textToFilename(text)` (lossy, NOT a hash)
2. Returns relative URL: `/api/tts/{slug}.mp3`
3. On first request, server generates audio, caches to `backend/submit-phrases/` or chore-specific cache
4. Subsequent requests return cached file

**Never compute filenames independently.** Always use `audioUrl()` to ensure consistency.

### Audio Caching Layers

**Layer 1: Per-Chore Audio** (Temporary)
- Task name, notes, rejection reasons, adjustment justifications
- Cached to `backend/uploads/{choreId}/audio/`
- Retention: Until chore is completed + 7 days
- **Purpose:** Quick playback during active chore lifecycle

**Layer 2: Pool Audio** (Permanent)
- Pre-recorded AI verdict sentences and comparison phrases (`backend/submit-phrases/pools.json`)
- 99 lines × 4 verdict buckets × 2 pools = permanent assets
- Never reaped, reused across all chores
- **Purpose:** Efficient, cacheable "Grandpa Choragous" responses without repeating

**Cache Key Format:**
- **NOT** SHA256 hash (legacy documentation was incorrect; migration 016 `audio_cache` table is orphaned)
- **IS** the output of `textToFilename(text)` — a lossy, human-readable slug
- Example: "Dukey Scoopy, 3 pounds" → `dukey_scoopy_3_pounds.mp3`

### Chatterbox TTS Server

**Location:** `backend/scripts/chatterbox-server.py` (Python, manages TTS queue)

**Behavior:**
- Idle timeout: 15 minutes (configurable via `TTS_IDLE_HOURS`)
- Self-terminates after idle time
- Systemd restarts on demand when audio generation is needed
- Prevents always-on resource consumption while ensuring quick startup on first TTS request

**Integration:** Backend `tts.js` route queues text jobs; Chatterbox worker processes and writes MP3 files.

### AI Review Verdicts

**Grandpa Choragous responses** (AI-assisted feedback on photo submissions)

Structure: **3 sentences, assembled not generated**
1. **S1 Verdict** — Generated per submission, chore-specific (from photo analysis)
   - Verdict bucket: `done`, `partial`, `not_done`, `cant_tell` (NOT `wrong_scene` or `location_blocked` as spec originally stated)
   - Optional nuance about what was detected
2. **S2 Comparison** — Pre-recorded, drawn from `backend/submit-phrases/pools.json`
   - Drawn from bucket matching S1 verdict
   - Assigned least-recently-used (LRU) per child so all 99 comparisons play before any repeat
   - Stored in `chore_notes` with `comparison_idx` (migration 023)
3. **S3 Pun** — Pre-recorded, drawn from same pool
   - Also stored via `pun_idx` (migration 023)

**Important:** Verdicts are **advisory only**. They gate no approval and no payment. Parent must explicitly approve.

**Caching:** All three sentences cached as one MP3 file using the slug key. Do not go back to generating all three per submission—original constraint demanded they never repeat, which guaranteed permanent cache misses.

---

## Notifications

### Notification Types & Recipients

**1. Chore Assignment**
- Trigger: Parent creates and assigns chore to child
- Recipient: Assigned child
- Content: "New Chore: {Task Name} — Due {Date} — {Amount}"
- Actions: Read Aloud, Open Task

**2. Submission Received**
- Trigger: Child submits proof photos
- Recipient: All parents
- Content: "{Child Name} submitted {Task Name}"
- Actions: Quick Approve, Read Aloud, Open Task

**3. Approval**
- Trigger: Parent approves submission
- Recipient: Child who submitted
- Content: "Approved: {Task Name} — {Amount} pending payout {Date}"
- Actions: Read Aloud, View Bank

**4. Rejection**
- Trigger: Parent rejects submission
- Recipient: Child who submitted
- Content: "Needs Work: {Task Name} — {Rejection Reason}"
- Actions: Read Aloud, View Task, Resubmit

**5. Payment Adjustment**
- Trigger: Parent changes payment after submission
- Recipient (child): "Payment Adjusted: {Task Name} — {Old} → {New} — {Reason}"
- Recipient (admin): "Payment Dispute: {Task Name} by {Child Name}"
- Actions: Read Aloud, Accept/Dispute, View Details

**6. Payment Received**
- Trigger: Payment processed (weekly or immediate)
- Recipient: Child who earned payment
- Content: "You've Been Paid! {Amount} for {Task Name} — New Balance: {Total}"
- Actions: View Bank

**7. Overdue Task**
- Trigger: Hourly check if task past due date
- Recipient: Child with overdue chore
- Content: "Overdue: {Task Name} — {Days} past due — {Amount}"
- Actions: Read Aloud, Open Task, Mark Complete
- Frequency: Hourly while overdue (configurable); respects quiet hours

**8. Notifications Disabled Alert**
- Trigger: System detects notifications turned off in device settings
- Recipient: All parents, Admin
- Content: "{Child Name} has turned off app notifications"
- Actions: View User Settings
- Consequence: Child may be prevented from submitting chores (configurable)

**9. Comment Added**
- Trigger: User adds note/comment to chore
- Recipient: All users associated with chore
- Content: "{User Name} commented on {Task Name}: {Text}"
- Actions: Read Aloud, View Task, Reply

**10. Punishment Pending**
- Trigger: Parent creates punishment
- Recipient: Other parent (within 48-hour dispute window)
- Content: "Punishment Pending: {Amount} for {Child Name} — {Reason}"
- Actions: View Details, Dispute, Approve
- Time remaining clearly displayed

**11. Punishment Auto-Approved**
- Trigger: 48-hour window expires without dispute
- Recipient: All users, Admin
- Content: "Punishment Approved: {Child Name} — {Amount} — {Reason}"

### Notification Scheduling (Per-User Configuration)

**Admin configures for each user:**
- Sleep hours: Start and end time (e.g., 21:00–07:00)
- School hours: Start and end time (e.g., 08:00–14:30)
- School year start: Date to toggle between school and summer schedules
- Per-notification-type: Enable/disable each type
- Quiet hours enforcement: Never send notifications during sleep or (optionally) school hours

**Enforcement:** Before sending notification, check recipient's schedule. If current time falls within quiet hours, queue for delivery at end of quiet period.

---

## Database Schema

### Users
```
id (SERIAL PK)
name (TEXT NOT NULL)
email (TEXT UNIQUE)
role (TEXT: 'child', 'parent', 'admin')
pin_hash (TEXT bcrypt)
avatar_color (TEXT default '#7c3aed')
is_active (BOOLEAN)
pin_attempts (INT)
locked_until (TIMESTAMPTZ)
notification_settings (JSONB)
preferred_payday (INT: 0-6 for Sun-Sat, default NULL = all days)
created_at, updated_at (TIMESTAMPTZ)
```

### Sessions
```
id (TEXT PK, 32-byte hex)
user_id (INT FK→users)
expires_at (TIMESTAMPTZ)
last_seen, created_at (TIMESTAMPTZ)
```

### Chores
```
id (SERIAL PK)
task_name (TEXT NOT NULL)
assigned_user_id (INT FK→users)
created_by_user_id (INT FK→users)
predefined_chore_id (INT FK→predefined_chores, nullable)
series_id (UUID NOT NULL, migration 022, identifies chore family)

base_units (NUMERIC)
rate_per_unit (NUMERIC)
payment_amount (NUMERIC GENERATED from base_units * rate_per_unit)
is_paid_chore (BOOLEAN, default true)
unpaid_reason (TEXT, hidden from child)
pay_immediately (BOOLEAN)

submitted_units (NUMERIC, what child claimed)
adjusted_units (NUMERIC, parent override)
adjustment_reason (TEXT)

status (TEXT: 'assigned','submitted','rejected','payment_adjusted','approved','paid')
due_date, deadline_enforced (TIMESTAMPTZ, BOOLEAN)

repeat_type (TEXT: 'none','daily','weekly','monthly')
repeat_days (INT[], for weekly: 0-6)
repeat_day_of_month (INT)
repeat_time (TIME)
parent_chore_id (INT FK→chores, template for instances)

window_start, window_end (TIME, submission window on due date only)

overdue_notification_count (INT)

created_at, updated_at, paid_at, submitted_at, approved_at, rejected_at (TIMESTAMPTZ)

Indexes: assigned_user_id, created_by, status, due_date, parent_chore_id, series_id, (series_id, due_date)
```

### Chore Images
```
id (SERIAL PK)
chore_id (INT FK→chores ON DELETE CASCADE)
image_path (TEXT relative to UPLOAD_DIR)
image_type (TEXT: 'reference','proof','markup')
uploaded_by (INT FK→users)
parent_image_id (INT FK→chore_images, for markup versions)
original_filename (TEXT)
created_at (TIMESTAMPTZ)

Indexes: chore_id
```

### Chore Notes
```
id (SERIAL PK)
chore_id (INT FK→chores ON DELETE CASCADE)
user_id (INT FK→users)
note_text (TEXT)
note_type (TEXT: 'task','rejection','adjustment','comment','delete_reason','ai_review')
created_at (TIMESTAMPTZ)

Indexes: chore_id
```

### Chore Prerequisites
```
id (SERIAL PK)
chore_id (INT FK→chores ON DELETE CASCADE, the dependent chore)
prerequisite_chore_id (INT FK→chores ON DELETE CASCADE, must complete first)
created_at (TIMESTAMPTZ)

Indexes: chore_id, prerequisite_chore_id
```

### Predefined Chores
```
id (SERIAL PK)
task_name (TEXT NOT NULL UNIQUE)
emoji (TEXT default '📋')
room_category (TEXT)
base_units (INT default 1)
rate_per_unit (NUMERIC default 1.00)
advanced_pay (BOOLEAN, child can set unit count)
pay_immediately (BOOLEAN)
default_notes (TEXT)
is_active (BOOLEAN default true)
submitted_by (INT FK→users)
approved_by (INT FK→users)
pending_approval (BOOLEAN)
created_at (TIMESTAMPTZ)
```

### Bank Balances
```
id (SERIAL PK)
user_id (INT UNIQUE FK→users ON DELETE CASCADE)
balance (NUMERIC default 0.00)
last_updated (TIMESTAMPTZ)
```

### Bank Transactions
```
id (SERIAL PK)
user_id (INT FK→users ON DELETE CASCADE)
chore_id (INT FK→chores ON DELETE SET NULL, nullable)
amount (NUMERIC)
transaction_type (TEXT: 'earning','adjustment','deduction')
description (TEXT)
created_at (TIMESTAMPTZ)

Indexes: user_id, created_at
```

### Audit Log (Append-Only)
```
id (SERIAL PK)
chore_id (INT FK→chores ON DELETE SET NULL, nullable)
user_id (INT FK→users ON DELETE SET NULL, nullable)
user_name (TEXT NOT NULL, snapshot at action time)
action_type (TEXT)
description (TEXT)
old_value (JSONB)
new_value (JSONB)
created_at (TIMESTAMPTZ)

Indexes: chore_id, user_id, action_type, created_at
```

### Additional Tables (From migrations)

**device_auth:** Device tokens for trusted device recognition
**webauthn_credentials:** Passkey/WebAuthn data
**tts_queue:** Pending TTS generation jobs
**submit_phrases:** AI verdict pools (migration 023)
**push_subscriptions:** Web Push API endpoints

---

## API Patterns

### Authentication & Authorization

**Pattern:** All routes use HttpOnly cookie session. Middleware stack enforces roles.

```javascript
app.get('/api/chores/:id',
  requireAuth,      // Must be logged in
  (req, res) => {   // req.user.id, req.user.role populated
    // Handler
  }
);

app.put('/api/chores/:id',
  requireAuth,
  requireParent,    // Blocks child AND kiosk
  (req, res) => {
    // Handler
  }
);

app.get('/api/chores/:id/images',
  requireAuth,
  blockKiosk,       // Blocks kiosk mode displays
  (req, res) => {
    // Handler
  }
);
```

### Chore Creation / Update

**POST /api/chores** (requireParent)
- Body: `{ task_name, assigned_user_id, due_date, repeat_type, repeat_days, base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately, series_id }`
- Returns: `{ id, series_id, status, created_at }`
- **CRITICAL:** If creating a spawned instance or sibling weekday, **MUST** pass `series_id` from parent template. Never let DEFAULT fire.

**PATCH /api/chores/:id** (requireParent)
- Updates task metadata, notes, reference images
- If `scope=all` requested, affects entire series (all rows with matching `series_id`)

**PUT /api/chores/:id/approve** (requireParent)
- Body: `{ quick: boolean }`
- Sets status='approved', records approved_at, queues for payment
- Returns: Updated chore object

**PUT /api/chores/:id/reject** (requireParent)
- Body: `{ reason: string, markup_image_ids: [int] }`
- Reason required (min 10 chars), validated server-side
- Sets status='rejected', adds marked-up images to reference set
- Returns: Updated chore object

**PUT /api/chores/:id/adjust-payment** (requireParent)
- Body: `{ adjusted_units: number, reason: string }`
- Sets status='payment_adjusted', alerts admin
- Returns: Updated chore object

**DELETE /api/chores/:id** (requireParent)
- Soft delete: Mark deleted, preserve history and images

### Image Upload

**POST /api/chores/:choreId/images** (requireAuth, multipart/form-data)
- Form fields: `file` (image), `type` ('reference','proof','markup'), `parent_image_id` (optional)
- Client-side: Pre-resize to 1280×960, convert to WebP
- Server: Sharp confirms format, stores to `uploads/images/{choreId}/{type}/`, creates DB record
- Returns: `{ id, image_path, created_at }`

### Child Submission

**POST /api/chores/:choreId/submit** (requireAuth, child only)
- Body: `{ submitted_units: number, image_ids: [int], notes: string }`
- Image validation: At least 1 image_id required
- Sets status='submitted', records submitted_at
- Queues push notification to parents
- Caches TTS for task name and notes
- Returns: Updated chore object

**PUT /api/chores/:choreId/respond-to-adjustment** (requireAuth, child only)
- Body: `{ action: 'accept'|'resubmit' }`
- If 'accept': Auto-approves for payment
- If 'resubmit': Returns to 'assigned' status, awaiting new submission
- Returns: Updated chore object

### Banking API

**GET /api/bank/ledger** (requireAuth)
- Query: `?user_id=X` (parent can view any child; child only views self)
- Returns: `{ balance, pending_approval, pending_payout, transactions: [{date, description, amount, type}] }`

**POST /api/bank/expense** (requireAuth)
- Body: `{ user_id, description, amount, receipt_image_id, mode: 'simple'|'advanced', items: [{desc, qty, price, notes}] }`
- Validation: Receipt required (or penalty flag)
- Status: 'pending_approval'
- Parent can then approve/reject
- Returns: Transaction object

**PUT /api/bank/transaction/:txId/approve** (requireParent)
- Body: `{ penalty_if_no_receipt: boolean, adjusted_amount: number }`
- Deducts from child's balance immediately
- Returns: Updated transaction and child's new balance

**PUT /api/bank/transaction/:txId/reject** (requireParent)
- Body: `{ reason: string }`
- Reason required, validated server-side
- Returns: Updated transaction

**POST /api/bank/punishment** (requireParent)
- Body: `{ user_id, amount, explanation, date }`
- Explanation required (min 25 chars)
- Status: 'pending_approval'
- Notifies other parent (48-hour dispute window)
- Returns: Transaction object

**PUT /api/bank/punishment/:txId/dispute** (requireParent)
- Sets dispute_status='disputed'
- Hides from child's ledger
- Requires both parents to resolve
- Returns: Updated transaction

**PUT /api/bank/transaction/:txId/reverse** (requireAdmin or parent within 2-week window)
- Body: `{ reason: string }`
- If within 2 weeks: Direct reversal (modifies original)
- If after 2 weeks: Creates offsetting transaction (preserves monthly statements)
- Refunds amount to child's balance
- Returns: Updated transaction(s)

### Admin API

**POST /api/admin/set-time** (requireAdmin, dev mode only)
- Body: `{ fake_now: ISO string }`
- Sets fake system time for testing cron jobs, spawners
- Returns: `{ current_time }`

**POST /api/admin/trigger-job** (requireAdmin, dev mode only)
- Body: `{ job: 'spawn'|'payout'|'cleanup'|'statements' }`
- Triggers named job immediately (ignores schedule)
- Returns: `{ status, records_affected }`

**DELETE /api/admin/test-data** (requireAdmin, dev mode only)
- Deletes all chores, transactions, images with task_name or description matching `%TEST:%`
- Recalculates bank_balances for affected users
- Returns: `{ chores_deleted, transactions_deleted, users_rebalanced }`

---

## Technical Stack

### Backend
- **Language:** Node.js (JavaScript)
- **Framework:** Express.js
- **Database:** PostgreSQL (user: choreuser, DB: choreboard, TCP connection on 127.0.0.1)
- **Authentication:** HttpOnly cookies + optional WebAuthn
- **Image Processing:** Sharp (WebP conversion, resizing)
- **Task Queue:** node-cron (payment processing, overdue notifications, cleanup)
- **Port:** 3001 (production), 3002 (development)

### Frontend
- **Framework:** React + Vite
- **PWA:** Service Worker (offline caching, install prompt)
- **API Client:** `frontend/src/utils/api.js` (axios-like wrapper, uses `PUT` for approval/rejection/payment APIs, not PATCH)
- **TTS Client:** `audioUrl()` function from `frontend/src/utils/tts.js`
- **Build:** `npm run build` → `frontend/dist/`
- **Port:** Served by nginx (see deployment)

### Deployment
- **Web Server:** nginx (port 443 HTTPS, port 80 redirected to lighttpd)
- **Process Manager:** systemd (`choreboard-backend` service)
- **SSL/TLS:** Let's Encrypt (DNS-01 challenge)
- **Architecture:** Systemd service runs Express backend; nginx reverse proxy serves frontend SPA and proxies API calls

### Runtime Dependencies

**Key Files:**
- `backend/src/config.js` — All tunable constants: payday, immediate-pay interval, retention days, currency, TTS idle time, etc.
- `backend/src/middleware/auth.js` — Authentication and role enforcement middleware
- `backend/src/routes/chores.js` — Chore lifecycle routes and TTS script building
- `backend/src/jobs/payments.js` — Legacy spawner (dormant; live spawning via `spawnerOverhaul.js`)
- `backend/src/jobs/spawnerOverhaul.js` — SOLE active spawner for recurring chores
- `backend/src/migrations/001_init.sql` — Schema initialization
- `backend/src/migrations/022_chore_series.sql` — series_id introduction and backfill
- `backend/scripts/chatterbox-server.py` — TTS queue worker (Python)
- `backend/submit-phrases/pools.json` — AI verdict pools (99 lines × 4 verdicts × 2 pools)
- `install/nginx.conf` — Production nginx configuration

---

## Deviations from Original Spec

The original specification (cold_storage/) outlined aspirations and requirements. Commission implements most of them with documented changes:

### Built & Live

✅ **Chore lifecycle:** Created, assigned, submitted, approved/rejected, paid  
✅ **Photo proof:** Required for children; server auto-converts to WebP  
✅ **Audit trail:** Every action logged with timestamp and attribution  
✅ **Repeating chores:** Daily, weekly (multi-day), monthly  
✅ **Payment system:** Weekly payouts + immediate-pay option  
✅ **Banking ledger:** Earnings, expenses, punishments  
✅ **Image markup:** Red freehand tool + optional circles  
✅ **Text-to-speech:** All content has audio via `audioUrl()` function  
✅ **Multi-role permissions:** Child, parent, admin, kiosk  
✅ **Notifications:** 11 types with per-user scheduling  
✅ **Predefined chore library:** ~27 default chores; parents can submit proposals  
✅ **Monthly statements:** Auto-generated PDFs with charts and summaries  
✅ **WebAuthn/passkeys:** Optional passwordless login  
✅ **Device auth:** Trusted device recognition  

### Spec vs. Implementation Differences

| Feature | Original Spec | Current Implementation | Notes |
|---------|---------------|------------------------|-------|
| **Database** | SQLite | PostgreSQL | TCP-based, multi-user ready |
| **AI Verdicts** | Auto-generated all 3 sentences | 1 generated, 2 from pre-recorded pools | Prevents cache misses, no repetition |
| **Payment Adjustments** | Status "Rejected - Payment Adjusted" | Status "payment_adjusted" | Cleaner state machine |
| **Punishment Dispute Window** | 48 hours (spec ambiguous) | 7 days (168 hours) | More time for fairness |
| **series_id** | Not mentioned | Core identity system (migration 022) | Solves repeating-chore family bugs |
| **Spawner Authority** | Not specified | `spawnerOverhaul.js` sole live spawner; `payments.js` spawner dormant (admin-trigger only) | Consolidation prevents duplication |
| **TTS Cache Key** | SHA256 hash (migration 016) | `textToFilename()` lossy slug | Migration 016 table orphaned; filesystem is source of truth |
| **Image Retention** | 90 days from paid date | 90 days from paid date (same) | Clarified in config.js |
| **Deadline Enforcement** | "Forfeit If Missed" checkbox | `deadline_enforced` boolean, hard close after due_date if true | Working as designed, tested |

### Spec Features Not Yet Built

❌ **Bulk chore creation with multi-angle grouping** (parked)  
❌ **Punishment edit value UI** (not built; admin can modify via DB only)  
❌ **Darkening layer for image markup** (low priority; complex)  
❌ **Reference image section collapsing after proof edit** (known bug; regression)  
❌ **Demo mode with 10-digit code** (not started)  
❌ **Inter-kid transfers** (spec mentioned; not built)  
❌ **Allowance system** (separate from chores; not built)  
❌ **Gamification (badges, leaderboards)** (intentionally avoided for fairness)  
❌ **Receipt OCR / amount verification** (expensive; not prioritized)  

---

## Known Gaps

### Production Issues

1. **Reference image section collapses after proof edit/markup**
   - User edits proof image with markup, then views the chore again
   - Reference image carousel unexpectedly collapses
   - Affects UX but does not block functionality
   - Root cause: Component state not preserving expanded state across re-renders

2. **Passkey login tap does nothing when accessed remotely**
   - Observed when device has multiple passkeys registered (e.g., Bitwarden + platform-native)
   - Registration succeeds; login button tap is no-op
   - Workaround: Fall back to PIN login
   - Occurs only over remote access (over DNS/Tailscale), not local network

3. **Punishment edit value UI not implemented**
   - Admin cannot change punishment amount via UI (only create or delete)
   - Workaround: Admin modifies `bank_transactions` table directly via SQL
   - Low priority: disputes typically cancel rather than edit

### Testing Gaps

1. **Test suite does not reliably exit**
   - `npm test` hangs and never completes
   - Cause: Requiring app registers 4 cron jobs (one runs every minute) and resumes TTS queue, preventing event loop drain
   - Chain dependency: `window-deadline.test.js` never runs due to hang in earlier test file
   - Status: Treat test suite as no safety net; use manual targeted checks

2. **Only 2 of 7 test files wired into npm test**
   - 24+ source files have no test coverage
   - `window-deadline.test.js` tests `spawnNextInstance` from `payments.js`, but the live spawner is `spawnerOverhaul.js`

3. **Test suite runs against live database**
   - `db.js` hardcodes database name
   - Tests use real `choreboard` DB (not a test instance)
   - Must clean up test data manually using `DELETE /api/admin/test-data`

### Documentation Gaps

1. **series_id backfill edge cases**
   - Orphaned rows (parent deleted before instances created) handled but not thoroughly tested

2. **Spawn deduplication across restarts**
   - If backend crashes during spawn cycle, edge cases in dedup logic not fully explored

3. **TTS cache invalidation**
   - When task name or notes change, audio cache must be invalidated
   - `recacheChoreTts()` function exists but timing of invalidation calls unclear

---

## Configuration

All tunable constants are defined in `backend/src/config.js` with detailed comments:

```javascript
module.exports = {
  // Payment & Banking
  DEFAULT_PAYDAY: "Friday 17:00",
  IMMEDIATE_PAY_CHECK_INTERVAL: "1 hour",
  PAID_CHORE_RETENTION_DAYS: 90,
  PUNISHMENT_DISPUTE_WINDOW_HOURS: 168,  // 7 days
  CURRENCY_SYMBOL: "₢",

  // Validation
  MIN_REJECTION_NOTE_LENGTH: 10,
  MIN_UNPAID_REASON_LENGTH: 10,
  MIN_PUNISHMENT_EXPLANATION_LENGTH: 25,

  // Images
  IMAGE_FORMAT: "webp",
  IMAGE_RESOLUTION: "1280x960",
  IMAGE_COMPRESSION_QUALITY: 85,

  // Notifications
  OVERDUE_NOTIFICATION_INTERVAL: "1 hour",
  MAX_OVERDUE_NOTIFICATIONS: 999,

  // TTS
  TTS_IDLE_HOURS: 0.25,  // 15 minutes

  // Authentication
  DEFAULT_PIN_LENGTH: 4,
  PIN_ATTEMPT_LIMIT: 5,
  PIN_LOCKOUT_MINUTES: 15,

  // School Year
  SCHOOL_YEAR_START: "2026-08-15",

  // Helper functions
  getNow(),       // Current time or fake time if set
  setFakeNow(ISO), // For testing
};
```

---

## Summary

Commission is a production-ready family chore and banking system emphasizing **accessibility** (TTS everywhere), **accountability** (immutable audit trail), and **fairness** (documented payment disputes, required justifications). 

The architecture is straightforward: stateless Express backend, React frontend PWA, PostgreSQL schema with explicit family identity (`series_id`), and single spawner (`spawnerOverhaul.js`) for repeating chores.

Critical to understanding the system: **series_id makes recurring chore families explicit**, eliminating the eight different string-match derivations that previously caused repeating-chore bugs.

Deployment is local-network by default (HTTP), with optional Tailscale remote access or public HTTPS. No external services required for core functionality (cloud TTS optional).
