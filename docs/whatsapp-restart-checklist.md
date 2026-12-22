# WhatsApp restart checklist — do this every time the server/tunnel restarts

> ✅ **Resolved 2026-12-21 — permanent callback live:** Meta webhook now
> points at `https://wacrm-lonewolf-0fd5.vercel.app/api/whatsapp/webhook`
> (Vercel, see `docs/deploy-vercel-whatsapp.md`). Tunnel steps below are
> only needed if you ever point Meta back to local dev. Laptop sleep does
> not affect the Vercel callback.

> Why: the permanent token does **not** expire on restart, but the Cloudflare
> *quick tunnel* URL changes every restart. Meta must be pointed at the new
> URL each time, or inbound WhatsApp messages silently stop arriving.
> Never paste the access token, App Secret, or verify token into this file.

Setup this applies to: wacrm on `http://localhost:3000`, Meta app
`wacrm-explore` (1945790450133033), test number `+1 555-195-6875`.

## 1. Start wacrm

```bash
cd /Users/ravishsehgal/codebase/wacrm
npm run dev        # serves http://localhost:3000
```

Leave `.env.local` untouched (`ENCRYPTION_KEY` / `META_APP_SECRET` must stay
the same or the stored WhatsApp token can't be decrypted).

## 2. Start the tunnel (this prints a NEW url every restart)

```bash
cd /tmp
./cloudflared tunnel --url http://localhost:3000
```

Copy the `https://<random>.trycloudflare.com` URL it prints, e.g.:

```bash
curl -s http://localhost:20241/metrics | grep userHostname   # same URL, anytime
```

_Last known 2026-12-21 20:56 UTC (stale after any tunnel restart):_
`https://dial-atlantic-difficulties-mit.trycloudflare.com`

## 3. Token — only if wacrm says it's invalid/expired

Skip this if **Settings → WhatsApp → Test API Connection** passes (the saved
permanent System User token was validated 2026-12-21, expires 2027-02-19).

1. Open [System Users](https://business.facebook.com/latest/settings/system_users?business_id=4391190257802631&selected_user_id=61598084961926)
2. Confirm the user is assigned to the WhatsApp Business Account
   (Add assets → WhatsApp accounts) **before** generating.
3. **Generate new token** with `whatsapp_business_management` +
   `whatsapp_business_messaging`.
4. Paste it in wacrm → **Settings → WhatsApp** and **Save Configuration**
   (Phone Number ID / WABA ID unchanged; PIN only if asked to register).

## 4. Point Meta's webhook at the new tunnel URL — every restart

Open [WhatsApp → Configuration](https://developers.facebook.com/apps/1945790450133033/use_cases/customize/wa-configurations-v2?business_id=4391190257802631&use_case_enum=WHATSAPP_BUSINESS_MESSAGING)
→ Webhook → **Edit**:

- **Callback URL:** `https://<new-tunnel-host>/api/whatsapp/webhook`
- **Verify token:** exactly the token saved in wacrm Settings → WhatsApp
- **Verify and save** → confirm the `messages` field is subscribed.

## 5. Verify it works (2 minutes)

1. wacrm **Settings → WhatsApp → Test API Connection** and **Verify with Meta**
   (expect subscribed + registered).
2. Add your handset under Meta **WhatsApp → API Setup → "To"** recipient list
   (test numbers can only message allowlisted numbers, max 5).
3. Send `hi test` on WhatsApp to `+1 555-195-6875` → conversation appears in
   wacrm **Inbox**. Reply from wacrm within 24h to test outbound.
   Outside 24h / first-touch: send an approved **template**, not free text.

## If something fails

| Symptom | Likely cause |
| --- | --- |
| No inbound at all | Tunnel URL in Meta is stale → redo step 4; verify token mismatch → `403` |
| Webhook log shows `401` | `META_APP_SECRET` ≠ secret of app `wacrm-explore` |
| Send error `131030` | Recipient not in test-number allowlist (step 5.2) |
| Send error `131047` | Outside 24h window → use an approved template |
| `190` on Test API Connection | Token expired/revoked/wrong scopes → redo step 3 |

Long-term fix (when ready): replace the quick tunnel with a named tunnel /
ngrok static domain / deployed host so step 4 is one-time. See
`docs/whatsapp-connection-troubleshooting.md`. Chosen path: Vercel —
follow `docs/deploy-vercel-whatsapp.md`; once the Meta callback points at
the Vercel production domain, steps 2 and 4 above are no longer needed.
