---
title: Gate Code Vault (working name "Vault") — Future Option
tags: [sites, access, tidyhq, safa, security, future]
status: Planning only. Raised by Jon 2026-12-20. Nothing built; no build until Jon approves a plan.
updated: 2026-12-20
---

# Gate Code Vault

## What Jon wants (2026-12-20)
- On a **site page**, a card the pilot presses to get the gate code.
- The pilot enters their **SAFA number**.
- We **look it up via TidyHQ** to check the number is valid and current, and the pilot's **PG level**.
- **If OK:** the dialog shows the **gate code**, plus the **site contact's name and phone number**.
- **If not OK** (not a valid SAFA number, expired, rating below the site's requirement, etc.): the dialog says **Access denied**, **what the problem is**, and still gives the **site contact's name and phone number**.

## What exists today (from reading the code, 2026-12-20)
- **Site contact:** `sites."siteContact"` and `sites."siteContactPhone"` (migration 001). Not checked how many sites have them filled in.
- **Site rating rules:** `sites."pgRating"` / `"hgRating"` strings, and a tested, deterministic checker `server/utils/eligibility.ts` (`parseRatingString`, `computeEligibility`). It already handles tiers, supervised access ("PG2 with PG4/SO"), per-launch rules and "Not suitable", and says UNKNOWN rather than guessing. The vault should use it, not new rules.
- **TidyHQ:** `server/utils/tidyhqFetch.ts`, `server/routes/tidyhq.ts` (webhooks, groups), `server/routes/contacts.ts` (contact sync/search). **Nothing reads a SAFA number, SAFA expiry or pilot rating today.**
- **No gate code storage** anywhere.

## Questions for Jon (decide before any build)
1. **Where do SAFA number, SAFA expiry and rating live in TidyHQ?** Custom fields on the contact, a membership level, or not at all? Needs a look at the club's TidyHQ setup. If expiry and rating aren't there, the check can't be done from TidyHQ.
2. **Visiting pilots.** TidyHQ only knows SkyHigh members. A visiting pilot with a valid SAFA number would be denied. Is that intended ("members only"), or is there another source (SAFA has no public lookup that we know of; to confirm)?
3. **Guessing.** SAFA numbers are short and roughly sequential, so anyone could try numbers until one works. Options: A) also ask for surname (must match TidyHQ); B) pilot must be logged in to the site; C) number only, with strict rate limits and a log. A or B recommended.
4. **HG pilots.** Check HG rating against `hgRating` too, or PG only?
5. **Supervised access.** Site says "PG2 with PG4/SO supervising": show the code with a "supervised only" warning, or deny?
6. **Who edits the codes?** Admin → Site edit only, or also site contacts/SSOs? When a landowner changes a code, who updates it?
7. **One code per site, or per gate/launch?** Any expiry date on a code?
8. **Log of who got which code and when:** wanted (helps landowners), and who can see it?
9. **Offline:** many gates have no signal. Is "get the code before you drive up" acceptable?

## Security notes (proposed, not agreed)
- Store codes encrypted in the database, never in the public site data, never in the page until the check passes.
- Server does the whole check; the browser only gets the verdict plus (if allowed) the code.
- Rate-limit by IP and by SAFA number; log every request (number, site, verdict, time).
- Denial messages say what failed ("membership expired 30 Nov 2026", "site needs PG4, your rating is PG3") but never reveal the code or other members' details.
- Dev safe mode: TidyHQ reads are fine; no outside writes involved.

## Rough shape of a build (once questions are answered)
1. Migration: `site_gate_codes` (siteId, label, code encrypted, updatedAt, updatedBy) and `gate_code_requests` log.
2. Server: `POST /api/sites/:id/gate-code` → TidyHQ lookup → `computeEligibility` → verdict + code or denial.
3. Admin: codes on the site edit page; request log.
4. Site page: "Gate code" card and dialog (phone first), always showing the site contact.
5. Tests: eligibility cases, expired, unknown number, rate limit, code never in other responses.
