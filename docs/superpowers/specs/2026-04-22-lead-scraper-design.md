# Lead Scraper — Design Spec
**Date:** 2026-04-22
**Project:** `/home/raeadams/lead-scraper`

---

## Overview

An automated lead generation tool for Rae's web design business. Runs weekly on GitHub's free servers (GitHub Actions), searches Google Places for local businesses within 100 miles of Randleman NC, filters for businesses with weak or missing web presence, scores each lead by opportunity quality, and writes results to a Google Sheet.

Rae never needs to run anything manually — she opens the Sheet on Monday morning and her leads are already there.

---

## Goals

- Find local businesses that need a real website (no site, dead site, social-only, or free builder)
- Confirm businesses have verified income (minimum 5 Google reviews)
- Score leads so the best opportunities appear at the top
- Run fully automatically, weekly, in the cloud
- Keep Rae's existing notes and status tags intact across refreshes

---

## Architecture

### Execution Environment
- **GitHub Actions** (free tier) — runs the Python script on a cron schedule
- Schedule: Every Sunday at 11 PM ET (`0 3 * * 1` UTC)
- Repository: `lead-scraper` (private), Rae + Gage as collaborators

### Data Sources
| Source | Purpose | Cost |
|--------|---------|------|
| Google Places API (Text Search + Place Details) | Business discovery — name, address, phone, website, rating, reviews | ~$15–25/run, covered by $200/mo free credit |
| HTTP requests (Python `requests` lib) | Website quality check — dead, redirect, free builder detection | Free |
| Google Business profile page scraping | Owner name lookup (found ~30–40% of the time) | Free |
| Google Sheets API | Write results to spreadsheet | Free |

### Search Strategy
- Center point: Randleman, NC (35.8147° N, 79.8003° W)
- Coverage: Hexagonal grid of search points within 100-mile radius, each with 50km search radius (API maximum), overlapping for full coverage (~19–25 grid points)
- Categories searched (all of them):
  - Hair/beauty: barber, nail salon, hair salon, beauty salon, spa
  - Home services: lawn care, landscaping, house cleaning, pest control, painter, handyman, contractor
  - Pet services: dog grooming, pet grooming, boarding, veterinarian
  - Food: restaurant, food truck, bakery, catering
  - Trades: plumber, electrician, roofer, HVAC, auto repair, car wash
  - Fitness/wellness: gym, yoga, massage, martial arts, dance studio
  - Other: tattoo, florist, photographer
- Results deduplicated by Google `place_id` to avoid counting the same business twice

---

## Filtering Rules

A business is included **only if** all of the following are true:

1. `user_ratings_total >= 5` (verified income — has real customers)
2. `business_status != CLOSED_PERMANENTLY`
3. Website status is NOT `real_website` (businesses with proper sites are skipped)
4. Located within 100 miles of Randleman NC (distance verified with haversine formula)

---

## Website Quality Check

For each business, the script fetches their website URL and classifies it:

| Status | Condition | Website Score |
|--------|-----------|---------------|
| `No Website` | No URL in Places data | 10 |
| `Social Only` | URL domain is Facebook, Instagram, TikTok, etc. | 9 |
| `Dead Link` | HTTP 4xx/5xx or connection timeout | 8 |
| `Social Redirect` | URL redirects to a social media domain | 6 |
| `Free Builder` | URL contains weebly.com, wix.com (free subdomain), jimdo.com, yolasite.com, site123.com, godaddysites.com, webnode.com, strikingly.com, blogspot.com, wordpress.com (free subdomain) | 7 |
| `Real Website` | Working site on own domain — **filtered out** | — |

---

## Lead Scoring

**Final Lead Score = (Website Score × 0.6) + (Business Health Score × 0.4)**

**Website Score** — based on table above (7–10)

**Business Health Score:**
| Reviews | Base Score |
|---------|-----------|
| 50+ | 10 |
| 20–49 | 8 |
| 10–19 | 6 |
| 5–9 | 4 |

Rating adjustments:
- 4.5+ stars: +1
- Under 3.5 stars: −1
- Min 0, max 10

Score range: 1.0–10.0, displayed as one decimal place.

---

## Google Sheet Layout

Sheet name: `Leads` inside a Google Sheet Rae creates and shares with the service account.

| Column | Source | Notes |
|--------|--------|-------|
| Business Name | Google Places | |
| Owner / Contact | Google Business page scrape or Facebook (best effort) | Blank if not found |
| Phone | Google Places | |
| Address | Google Places | Full formatted address |
| Category | Search keyword that found this business | |
| Website Status | Script classification | No Website / Social Only / Dead Link / Free Builder / Social Redirect |
| Website / Link | Google Places | Current URL if any |
| Social Links | Google Business profile scrape | Facebook, Instagram if found |
| Google Maps Link | Google Places `url` field | Direct Maps link |
| Rating | Google Places | |
| Reviews | Google Places | Total review count |
| Lead Score | Calculated | 1.0–10.0 |
| Status | **User-managed** | Contacted / Not Interested / Signed / etc. |
| Notes | **User-managed** | Never overwritten by script |
| Date Found | Script | YYYY-MM-DD |

### Refresh Behavior
- New businesses (not already in sheet) are appended
- Existing rows are **never modified** — Status and Notes columns are preserved
- Sheet re-sorts by Lead Score descending after each run, but rows with Status = `Signed` or `Not Interested` are pushed to the bottom
- Header row frozen, bold, dark green background

---

## File Structure

```
lead-scraper/
├── scraper.py              # Main script
├── requirements.txt        # Python dependencies
├── .github/
│   └── workflows/
│       └── weekly-scrape.yml   # GitHub Actions cron workflow
├── docs/
│   └── superpowers/
│       └── specs/
│           └── 2026-04-22-lead-scraper-design.md
└── README.md               # Setup instructions
```

---

## Credentials & Secrets

All API keys stored as GitHub Actions Secrets — never in code:

| Secret Name | Value |
|-------------|-------|
| `GOOGLE_MAPS_API_KEY` | Google Places API key |
| `GOOGLE_SHEET_ID` | ID from the Google Sheet URL |
| `GOOGLE_CREDENTIALS_JSON` | Google service account credentials (for Sheets write access) |

---

## Setup Steps (for Rae)

1. Create a Google Cloud project and enable Places API + Sheets API (walkthrough provided)
2. Create a Google service account and download credentials JSON
3. Create a new Google Sheet and share it with the service account email
4. Create a GitHub account (if not already done) and create the `lead-scraper` private repo
5. Add Gage as collaborator (`Settings → Collaborators`)
6. Add the 3 secrets to GitHub (`Settings → Secrets and variables → Actions`)
7. Push the code — the first run triggers immediately, then weekly every Sunday

---

## Dependencies

```
googlemaps
gspread
google-auth
requests
beautifulsoup4
```

---

## Constraints

- Google Places Nearby Search max radius: 50,000 meters (~31 miles) — handled by grid search strategy
- Google Places returns max 60 results per search — categories searched individually to maximize coverage
- Owner name lookup is best-effort only; expected hit rate ~30–40%
- GitHub Actions free tier: 2,000 minutes/month — estimated job runtime 15–30 minutes/week, well within limits
