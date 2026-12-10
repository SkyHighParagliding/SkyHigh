# AWS Open Data — Terrain Tiles

## What It Does

Provides terrain elevation (metres AMSL) for the Ground readout on the wind and thermal maps. When a user taps any point on either map, the browser fetches and decodes a "terrarium" format PNG tile to read the elevation at that coordinate.

## Setup

No API key or account required. Tiles are fetched directly from:

```
https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png
```

The tile URL base is overridable via the `VITE_TERRAIN_TILE_URL` build-time environment variable (useful if self-hosting tiles or switching providers).

## Technical Summary

| Property | Value |
|---|---|
| Format | Terrarium PNG tiles |
| Zoom level | 12 (~30 m/px at Victorian latitudes) |
| Encoding | `elevation = R × 256 + G + B / 256 − 32768` (metres) |
| API key | None required |
| Client file | `src/components/windmap/terrainTiles.ts` |
| Server fallback | `server/grid/elevationPoint.ts` via `GET /api/weather/elevation-at` |
| Cache (browser) | In-memory LRU, 64 tiles |
| Cache (server) | In-memory LRU, 128 decoded tiles (~17 MB) |

## Attribution Obligation (CC BY 4.0)

Australian terrain data is sourced from the **"DEM derived from LiDAR 5 Metre Grid"** published by Geoscience Australia. Use requires attribution under CC BY 4.0.

**Full notice (shown in `ThermalHelpModal.tsx` and on hover in the wind map legend):**

> Ground elevation from Mapzen/AWS Terrain Tiles. Australian data from the "DEM derived from LiDAR 5 Metre Grid" — © Commonwealth of Australia (Geoscience Australia) 2017, used under CC BY 4.0. Elsewhere: USGS 3DEP/SRTM/GMTED2010 and NOAA ETOPO1 (public domain).

**Short credit** (shown inline in the wind map legend): `Terrain © GA / USGS`

---

# TidyHQ Integration Setup Guide

How to connect TidyHQ to the SkyHigh website for contact import, shop products, and automatic role sync.

---

## What It Does

| Feature | Required Secret | What It Does |
|---|---|---|
| Contact Import & Groups | `TIDYHQ_ACCESS_TOKEN` | Import contacts, browse groups, bulk-import members |
| Shop Products | `TIDYHQ_ACCESS_TOKEN` | Show TidyHQ shop products on the website |
| Webhook Role Sync | `TIDYHQ_WEBHOOK_SIGNING_KEY` | Auto-update roles when group membership changes in TidyHQ |

---

## Step 1: Get a TidyHQ Access Token

1. Log in at **https://skyhigh.tidyhq.com**
2. Go to **Administration → Developer → OAuth Applications** (or visit `https://dev.tidyhq.com`)
3. Create or open an application (name it `SkyHigh Website`, redirect URI can be `https://localhost`)
4. Go to **Access Tokens → Generate New Token**
5. Select scopes: `contacts`, `groups`, `shop` at minimum
6. Copy the token — it is only shown once

---

## Step 2: Set Up a Webhook

1. In TidyHQ, go to **Administration → Developer → Webhooks**
2. Click **Add Webhook**
3. Configure:
   - **URL**: `https://skyhigh-production.up.railway.app/api/tidyhq/webhook`
   - **Events**: `contact.group.added` and `contact.group.removed`
4. Copy the **Signing Key** that TidyHQ generates

---

## Step 3: Save Secrets in Railway

1. Open your Railway project → **Variables** tab
2. Add both secrets:

| Key | Value |
|---|---|
| `TIDYHQ_ACCESS_TOKEN` | Access token from Step 1 |
| `TIDYHQ_WEBHOOK_SIGNING_KEY` | Signing key from Step 2 |

3. Restart the application

---

## Step 4: Configure Group Mappings

The groups are read by the two buttons in **Contact Manager**: **Update SH Committee** and **Update Safety Committee** (`server/services/committeeSync.ts`, since 2026-10-27; they replaced Quick Import and Import THQ Group). Each button shows a confirm list first, then makes the site match TidyHQ: members of the groups get the flags and titles, old titles are replaced (hand-typed titles that aren't group names are kept), and anyone flagged locally but in none of the groups is taken off. Leaving the SH committee also removes admin login unless "Keep admin login" is ticked; it never removes the last admin or the person pressing the button. Contacts are matched by email.

1. Log in as admin → **Connections** page → **TidyHQ Group Sync** (or the "Change groups" link in either confirm box)
2. Click **Add group** in the list for the right button
3. Select a TidyHQ group and what its members get:

| UI Label | Internal Flag | Effect |
|---|---|---|
| **Committee member** (SH Committee) | `isCommittee` | Marks the contact as a committee member, with admin login |
| **Position title** (SH Committee) | `isPosition` | Sets the contact's position to the group name (e.g. "President", "Treasurer") |
| **Safety Committee member** (Safety) | `isSafetyCommittee` | Marks as safety committee (shows on Safety page) |
| **SO / SSO** (Safety) | `safetyOfficerType:SO` / `:SSO` | Safety committee + SO or SSO (SSO wins if in both) |
| **Contractor** (neither button) | `isContractor` | Marks as a contractor (webhook only) |
| **Parks Vic** (neither button) | `isParksVic` | Marks as Parks Victoria contact (webhook only) |

4. Repeat for each group

**Position Title** is special — it uses the TidyHQ group name as the position label on the website (committee widget, About page). Map each named position group (President, Vice President, Secretary, Treasurer, etc.) with the **Position Title** role.

### Special Note: Safety Officer Titles (SO vs SSO)

When you map a group as **Safety Committee**, the system automatically:
1. Marks the contact as `isSafetyCommittee=1` (shows on Safety page)
2. Extracts the officer type from the group name:
   - Group name contains **"SSO"** → displays as **Senior Safety Officer**
   - Group name contains **"SO"** (but not SSO) → displays as **Safety Officer**

Example: Create two groups in TidyHQ named "SSO" and "SO" and map both as **Safety Committee**. When members are imported or their membership changes, the system will automatically assign the correct title based on the group name.

---

## Step 5: Verify

- **Access Token**: Admin → Contacts → Import from TidyHQ Group. You should see your groups listed.
- **Shop**: Visit the Shop page. Products appear if your TidyHQ org has them configured.
- **Webhook**: In TidyHQ, add a test contact to a mapped group. Check the Webhook Sync Log on the API Settings page — you should see the role applied.

---

## Troubleshooting

| Problem | Solution |
|---|---|
| "TidyHQ access token not configured" | Add `TIDYHQ_ACCESS_TOKEN` in Secrets and restart |
| Groups list is empty | Regenerate the token with `groups` scope |
| Webhook shows "No mapping configured" | Add a mapping for that group in TidyHQ Group Sync |
| Webhook returns 401 | Check `TIDYHQ_WEBHOOK_SIGNING_KEY` matches the key in TidyHQ |
| Contact not found after webhook | The contact's TidyHQ email must match an email in the SkyHigh contact directory. If no match, the system auto-creates the contact |

---

## Important Notes

- The webhook matches contacts by email address. Ensure TidyHQ contacts have the same email as their SkyHigh record.
- The Admin role can never be set via webhook — it must be assigned manually for security.
- When a contact is removed from a Position Title group, their position field is cleared.
- When a contact is removed from a Committee group, their committee flag and display settings are cleared.
- Shop product links point to `skyhigh.tidyhq.com`. Update `server/routes/shop.ts` if the subdomain changes.

---

## Scheduled Closure Banners

Site scheduled closures **do not require a manual banner entry**. The system auto-generates home-page banners based on closure dates set by an admin in the site edit page.

### How it works

1. Admin opens the site edit page → "Closure Dates" section → clicks future dates in the calendar (selected days turn red)
2. On save, those dates are written to `site_closure_dates` table
3. Starting 7 days before the first closure date (and until the last closure date), `GET /api/sites/closure-banners` returns that site in its response
4. Home.tsx fetches this endpoint (60s cache via react-query) and renders a **blue banner** for each active closure window

### What the banner shows

```
⚠ Three Sisters — Closed Fri 29 May
⚠ Mt Baw Baw — Closed Fri 29 – Sun 31 May
```

The date range format:
- Single date: "Fri 29 May"
- Consecutive range: "Fri 29 – Sun 31 May" (uses first and last date, regardless of gaps)

### Permanent closure

Checking "Permanently Closed" in the site edit page sets `sites.status = 'closed'` (existing field). This disables the calendar and shows a red "Closed" badge on site cards. No banner is generated for permanently closed sites — the badge itself is the signal.

### Emergency closure (temporarilyClosed)

The `temporarilyClosed` flag (managed by Safety Officers via a separate admin control) is completely independent of scheduled closures. Its amber "Temporarily Closed" badge renders in the same badge stack, below scheduled-closure badges but above the base open/closed state.


---

# Flowerdale Camera Feed (airportweathercams)

## What It Does

Supplies the Flowerdale north/south webcam images (2560x1920, about every 6 minutes, roughly 06:00-18:00 local). The server fetches them and keeps its own 90-day archive; the site never depends on the operator's page at view time.

## Setup

No account or API key. The club owns the cameras and is entitled to retrieve the images. The feed address lives in the `webcam_sources` table (`baseUrl`, editable at **Admin → Cameras**). Only the server calls it; it sends a descriptive User-Agent and waits 250 ms between images.

## Technical Summary

- Day list: `GET {baseUrl}timelapse.php?action=getFrames&day=YYYYMMDD` (JSON; 8 days of history).
- Images: `Camera1` = North, `Camera2` = South, path `CameraN/YYYYMMDD/images/PYYMMDDHHMMSSnn.jpg`. Filenames are not predictable, so the day list is always read first.
- Times are station-local (Australia/Melbourne).
- Storage: `webcams/<siteId>/<YYYYMMDD>/...` in R2 (prod) or `/uploads` (dev). Retention `webcamRetentionDays` (default 90).
- **First production check:** after deploy, open Admin → Cameras and press **Run now**. If `Last error` says the host cannot be reached, Railway cannot see the operator's site (the dev sandbox could not test this).
- File map: `wiki/05-file-map.md` (Camera Archive section). Design: `wiki/future/flowerdale-cameras-plan.md`.

---

# Weather Balloons (University of Wyoming sounding service)

Supplies observed radiosonde ascents (Bureau of Meteorology balloons) for the SkewT's "Weather balloon" overlay and model check. See DECISION-027.

## Setup

No account or API key. Server-only; hourly at :20 Melbourne (and 2 min after startup), asking only for ascents not yet in `radiosonde_obs`. Stations live in `RADIOSONDE_STATIONS` (`server/radiosonde/index.ts`): Laverton 94865 (~23:15Z and ~11:15Z), Wagga Wagga 94910 (~23:15Z). Add a station there.

## Technical Summary

- `GET https://weather.uwyo.edu/wsgi/sounding?datetime=YYYY-MM-DD HH:00:00&id=<WMO>&type=TEXT:CSV`: ~2,000 rows (2-second samples), UTC times, wind in m/s. Ask for the nominal slot (23:00 / 11:00 UTC); a "no data" answer is HTTP 400.
- Often answers **503 "server is too busy"**: retried 3× with back-off; a miss is re-asked after 3 h.
- Not used: Windy's download link (their site), NOAA IGRA2 (days behind).
- Attribution shown in the modal: "Bureau of Meteorology balloon data, via University of Wyoming".
