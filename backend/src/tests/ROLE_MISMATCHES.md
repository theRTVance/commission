# Role Access Mismatches
Source of truth: `backend/src/tests/feature-roles.json`
These are confirmed intentional decisions where the JSON reflects INTENDED behavior but the code does not yet match. Fix the code to match the JSON.

---

## Fix Now

### 1. Admin-only routes currently using `requireParent`
These routes in `backend/src/routes/admin.js` all use `requireParent` middleware but must be restricted to `requireAdmin`.

Change `requireParent` → `requireAdmin` on each:

| Route | Current | Intended |
|---|---|---|
| `POST /api/admin/simulate-payday` | requireParent | requireAdmin |
| `DELETE /api/admin/test-data` | requireParent | requireAdmin |
| `POST /api/admin/seed-test-data` | requireParent | requireAdmin |
| `POST /api/admin/run-archive` | requireParent | requireAdmin |
| `POST /api/admin/generate-statement` | requireParent | requireAdmin |
| `GET /api/admin/storage-stats` | requireParent | requireAdmin |
| `DELETE /api/admin/purge-old-data/:days` | requireParent | requireAdmin |
| `GET /api/admin/time` | requireParent | requireAdmin |
| `POST /api/admin/set-time` | requireParent | requireAdmin |
| `POST /api/admin/trigger-job` | requireParent | requireAdmin |

---

### 2. Bulk AI reset-usage — admin only
`backend/src/routes/chores.js`

| Route | Current | Intended |
|---|---|---|
| `POST /api/chores/bulk-detect/reset-usage` | requireParent | requireAdmin |

---

### 3. Dev mode toggle — admin only
`frontend/src/views/SettingsTab.jsx` **line 591**

```js
// CURRENT (wrong):
{user.role !== 'child' && (

// INTENDED:
{user.role === 'admin' && (
```

Parents should not be able to enable dev mode or see the Admin tab.

---

### 4. Parent partial edit on PATCH /users/:id
`backend/src/routes/users.js` — `PATCH /:id`

Currently uses `requireAdmin`, blocking parents entirely.
Intended: parent can edit **sleep and school time fields only**; admin can edit all fields.

Implementation guidance:
- Keep `requireAuth` on the route
- Remove `requireAdmin`
- Inside the handler, if `req.user.role === 'parent'`, whitelist only the sleep/school time fields (e.g. `sleep_time`, `wake_time`, `school_start`, `school_end` — confirm field names from schema)
- If `req.user.role === 'admin'`, allow all fields as today
- If `req.user.role === 'child'`, return 403

---

## Future — v1.0.0 (do not fix yet, tracked separately)

### 5. Login requires LAN
`POST /api/auth/login` currently has no network restriction.
Intended: block login entirely unless request is from LAN OR the user already has a registered passkey.
Tracked in task: **Passkey-first auth flow — v1.0.0 requirement**

### 6. VAPID key requires LAN or passkey
`GET /api/notifications/vapid-key` currently has no auth/network check.
Intended: only accessible on LAN or with an active passkey session.
Blocked on the same v1.0.0 passkey work above.
