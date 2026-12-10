# Cinderella — FCM push sender (Google Apps Script)

Sends real push notifications to the Cinderella Android app (v2.0+) via
Firebase Cloud Messaging HTTP v1. **Project: processing-hub-93f97 only.**
Mahra's project is separate and is NOT touched by this script.

## Files
- `Code.gs` — the whole sender (paste into a new Apps Script project).
  500 lines, syntax-checked. The 100 daily messages are embedded
  verbatim from the app's `src/messages.js` (generator: `/tmp/gen_sender.py`;
  re-run it and re-paste if a message text is ever edited in the app).
- `appsscript.json` — the project manifest: timezone **Africa/Cairo**
  and the only two OAuth scopes the script needs (Firebase Messaging +
  Datastore). Paste it as the manifest file in the Apps Script project.
- No service account, no key file: the script authenticates with its
  own OAuth token (`ScriptApp.getOAuthToken()`), authorized once by
  Ahmed when `setupTriggers()` is first run.

## What it sends (bidirectional — each notification goes to the OTHER person)
| Trigger | Event | To | Opens |
|---|---|---|---|
| Daily 00:00 Cairo | New daily message (Day 1 = 2026-12-08, wrapping; Firestore `daily_messages/day-N` override wins) | Alaa only | messages |
| Poll every 10 min | `meta/updates`: new/edited writing, today's message edited (always Ahmed → Alaa); new photo (newest photo's `by` decides direction) | the other person | poems / messages / photos |
| Poll every 10 min | `message_reads`: a read recorded (`who` decides direction) | the other person | messages |
| Poll every 10 min | `theme/current`: theme changed (`updatedBy` decides direction) | the other person | themes |
| Poll every 10 min | `visits`: Alaa opened the app (`who: 'alaa'`) | Ahmed | messages |

- Polling sources: `meta/updates`, `message_reads`, `theme/current`,
  `visits` (all via Firestore REST). Notifications arrive within ~10
  minutes; the midnight daily message stays on its exact 00:00 trigger.
- Dedup: last processed timestamp/id per source in Script Properties
  (`last_daily_day`, `last_meta_ms`, `last_read_ms`, `last_theme_ms`,
  `last_visit_ms`) — no event ever notifies twice.
- Messages are DATA-only: `{title, body, view, kind}`. The app shows
  the system notification and opens the right tab on tap.
- Dead tokens (FCM `UNREGISTERED`) are deleted from `push_tokens`.
- Visit notifications are one per app open and can be frequent — switch
  them off with script property `notify_visits = "off"`.

## Setup (needs Ahmed — full steps are in the Code.gs header)
1. Apps Script project: paste `Code.gs` and `appsscript.json` (as the
   project manifest); timezone **Africa/Cairo** (set in the manifest).
   No script properties are needed for auth (optional `notify_visits`).
2. Run `setupTriggers()` once in the editor — Google will ask Ahmed to
   approve the script's access (scopes: Firebase Messaging + Datastore);
   approve it. This creates the daily 00:00 + every-10-min triggers.
3. Firestore rule for `push_tokens` (publish in Firebase console):
   ```
   match /push_tokens/{token} {
     allow read: if request.auth != null
       && request.auth.token.email == 'ahmedmohamedabdullah132006@gmail.com';
     allow create, update: if true;
     allow delete: if false;
   }
   ```
4. Install Cinderella v2.0 on both phones and ALLOW notifications.
5. Test: run `testSend('alaa')` / `testSend('ahmed')` from the editor.
