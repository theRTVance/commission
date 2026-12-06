# Home Assistant integration (contract for the HA side)

One read-only pull endpoint. Home Assistant does all sorting, filtering and truncating.

```
GET {LAN_BASE_URL}/api/ha/summary
Authorization: Bearer <HA_API_TOKEN>      # from backend/.env; unset = endpoint 404s
```
Poll about every 60 s. Keep this LAN-only (do not expose it through the public nginx vhost).
Exclude the resulting sensors from the HA recorder: the attributes are large.

## Response
```json
{
  "generated_at": "...",
  "balances": { "Alex": -16.5, "Sam": 6.07 },
  "today":     { "Alex": [Row, ...max 5], "Sam": [Row, ...max 5] },
  "today_all": [Row, ...],                       // flat, both kids, up to 10 rows
  "pending":   [PendingRow, ...]                 // every submitted chore, all kids
}
Row        = { id, title, child, label: "Sam: Tubby", due, status, pays, audio: [url, ...] }
PendingRow = Row + { submitted_at, review: [{speaker, name, text, audio_url}, ...] }
```

## Play buttons are PER CHORE, never per list
- **Today row:** `audio` = `[title clip, notes clip]`. Play in order; a missing clip is simply absent.
- **Pending row:** `audio` = that chore's AI review clips in play order (Grandpa/Timber in random
  order, Catcha last). `review` carries the same lines with text, for display.
- A pending chore with no AI review has `review: []` and `audio: []` (disable its button).
- Nothing in the API plays a whole list; a list-level button would be an HA script, not requested.

## Rules
- "Today" = due date is today in LOCAL time, status assigned/rejected, capped at 5 per child.
- Audio URLs are absolute (`LAN_BASE_URL` + `/uploads/audio/...`) so the Nest hub can fetch plain http.
- Auth is a bearer token, not a role: this route is intentionally absent from `feature-roles.json`.
- Row labels are ready to display: `"Alex: Clean Bathroom"`.
