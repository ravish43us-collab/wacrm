# Deploy wacrm on Vercel — permanent WhatsApp webhook URL

Goal: replace the Cloudflare quick tunnel (new URL on every restart, dead
when the laptop sleeps) with a permanent production callback:

```
https://<your-project>.vercel.app/api/whatsapp/webhook
```

No `vercel.json` needed — Vercel auto-detects Next.js. Hobby ($0) is fine
for personal/dev; use Pro for commercial use. Never commit secrets:
`.env*` is gitignored; env values go in the Vercel dashboard only.

## 1. Link the project (your Vercel account, browser login)

```bash
cd /Users/ravishsehgal/codebase/wacrm
npx vercel login     # browser OAuth — account holder only
npx vercel link      # create/select project "wacrm", accept Next.js defaults
```

## 2. Production environment variables (Vercel → Project → Settings → Environment Variables)

Copy values from your local `.env.local` — **identically**, especially
`ENCRYPTION_KEY` (a different key makes the stored WhatsApp token
undecryptable: "token corrupted"):

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | same as `.env.local` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | same as `.env.local` |
| `SUPABASE_SERVICE_ROLE_KEY` | same as `.env.local` |
| `ENCRYPTION_KEY` | **same as `.env.local`** |
| `META_APP_SECRET` | same as `.env.local` (secret of the app behind the token) |
| `NEXT_PUBLIC_SITE_URL` | `https://<your-project>.vercel.app` (not localhost) |
| `NEXT_PUBLIC_APP_LOCALE` | `en` (optional) |
| `META_APP_ID` | optional; only for image-header templates |
| `AUTOMATION_CRON_SECRET` | optional; only if you use automation Wait steps |

`NEXT_PUBLIC_*` are inlined at build time — set them **before** deploying,
and redeploy after changing any of them. Leave
`WHATSAPP_TEMPLATES_DRY_RUN` unset/false in production.

## 3. Deploy

```bash
npx vercel deploy --prod
```

Note the production domain it prints, e.g.
`https://wacrm.vercel.app`. Use **only this production domain** for the
webhook — preview deployment URLs change on every deploy and may sit
behind deployment protection.

> **Deployment Protection trap:** the team domain
> (`<project>-<team>.vercel.app`) may answer with a Vercel SSO redirect
> (`Protected by Vercel Authentication`) while the per-deployment URL
> works publicly. Meta cannot pass SSO, so set Project → Settings →
> Deployment Protection → **Production: Disabled** (Preview can stay on).
> Re-probe `GET /api/whatsapp/webhook` (expect `400 Missing verification
> parameters`, not a `302` to vercel.com) before updating Meta. The
> per-deployment URL (`<project>-<random-words>.vercel.app`) changes on
> every deploy — never put it in Meta.

## 4. Supabase Auth URLs (login links break without this)

Supabase Dashboard → Authentication → URL Configuration:

- **Site URL:** `https://<your-project>.vercel.app`
- **Redirect URLs:** add `https://<your-project>.vercel.app/**`
  (keep `http://localhost:3000/**` if you still dev locally)

## 5. Point Meta at Vercel (once)

[WhatsApp → Configuration](https://developers.facebook.com/apps/1945790450133033/use_cases/customize/wa-configurations-v2?business_id=4391190257802631&use_case_enum=WHATSAPP_BUSINESS_MESSAGING)
→ Webhook → Edit:

- **Callback URL:** `https://<your-project>.vercel.app/api/whatsapp/webhook`
- **Verify token:** unchanged (the one in wacrm Settings → WhatsApp)
- **Verify and save** → `messages` field subscribed

## 6. Verify end-to-end

1. Open `https://<your-project>.vercel.app`, log in, **Settings → WhatsApp**:
   **Test API Connection** + **Verify with Meta** must pass (this also proves
   `ENCRYPTION_KEY` matches — the saved token decrypts and Meta accepts it).
2. Send a WhatsApp message from an allowlisted number to the business
   number → appears in Inbox; reply within 24h to test outbound.
3. Vercel → Project → Logs: watch for `[webhook]` lines. `401` = wrong
   `META_APP_SECRET`; no lines at all = Meta callback still points elsewhere.
4. Automation Wait steps (optional): ping
   `GET /api/automations/cron` every minute from an external cron service
   with `AUTOMATION_CRON_SECRET` — see `docs/automations-and-cron.md`.
   (Vercel Cron on Hobby is too infrequent for this.)

## After this works

The tunnel steps in `docs/whatsapp-restart-checklist.md` (steps 2 and 4)
are no longer needed — laptop sleep/reboots don't affect the callback.
Keep the tunnel only as a local-dev fallback by pointing Meta back to it
temporarily when developing webhook changes locally.

Custom domain later: Vercel → Project → Domains → add domain, then repeat
steps 2 (`NEXT_PUBLIC_SITE_URL`), 4, and 5 with the new host.
