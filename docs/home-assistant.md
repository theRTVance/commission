# Home Assistant

## In plain words

Home Assistant can show each child's chores and balance, and play the chore audio on a smart speaker or display.
It only **reads**. It cannot create, approve or pay anything.

You need one key: a token **you make up yourself** (nobody issues it). No OpenRouter or Anthropic key goes into Home Assistant.

### On the Commission server

1. Make a token:
   ```bash
   openssl rand -hex 32
   ```
2. Put it in `backend/.env`, with the address your speaker will use to reach this server (your server's own network address):
   ```
   HA_API_TOKEN=paste-the-token-here
   LAN_BASE_URL=http://192.168.1.50:3001
   ```
3. Open that address to your home network only. The app listens on the server itself, so nginx passes on just the summary and the audio files:
   ```bash
   sed 's/LAN_IP/192.168.1.50/' install/nginx-ha.conf | sudo tee /etc/nginx/sites-available/choreboard-ha >/dev/null
   sudo ln -s /etc/nginx/sites-available/choreboard-ha /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo systemctl restart choreboard-backend
   ```
4. Check it. This should print `200` (a wrong token gives `401`, no token set gives `404`):
   ```bash
   HA_API_TOKEN=paste-the-token-here
   curl -s -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer $HA_API_TOKEN" http://192.168.1.50:3001/api/ha/summary
   ```

### In Home Assistant

The examples below are a starting point; the server side is tested, the Home Assistant YAML is not. Change the
child names (`Alex`) and the speaker (`media_player.kitchen_display`) to yours.

`secrets.yaml`:
```yaml
commission_url: "http://192.168.1.50:3001/api/ha/summary"
commission_auth: "Bearer paste-the-token-here"
```

`configuration.yaml`:
```yaml
rest:
  - resource: !secret commission_url
    headers:
      Authorization: !secret commission_auth
    scan_interval: 60
    sensor:
      - name: commission_today
        value_template: "{{ value_json.today_all | count }}"
        json_attributes: [today_all]
      - name: commission_pending
        value_template: "{{ value_json.pending | count }}"
        json_attributes: [pending]
      - name: commission_balance_alex
        unit_of_measurement: "USD"
        value_template: "{{ value_json.balances['Alex'] }}"

recorder:
  exclude:
    entity_globs:
      - sensor.commission_*

script:
  commission_play:          # plays one chore's clips in order; pass that row's "audio" list as "urls"
    mode: restart
    fields:
      urls:
        description: Audio links for one chore
    sequence:
      - repeat:
          for_each: "{{ urls }}"
          sequence:
            - action: media_player.play_media
              target: { entity_id: media_player.kitchen_display }
              data: { media_content_id: "{{ repeat.item }}", media_content_type: music }
            - wait_template: "{{ is_state('media_player.kitchen_display', 'playing') }}"
              timeout: 10
            - wait_template: "{{ not is_state('media_player.kitchen_display', 'playing') }}"
              timeout: 60
```

---

## Reference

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
