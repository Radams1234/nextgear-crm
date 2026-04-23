#!/usr/bin/env python3
"""
NextGear CRM lead scraper — Google Places API
Streams JSON log lines to stdout for the Node host to capture.
Writes data/scraper-preview.json on completion.
"""

import os
import sys
import json
import time
import signal
import argparse
import requests
from datetime import datetime, timezone
from math import radians, cos, sin, asin, sqrt
import googlemaps

# ── pricing (USD per API call, approximate) ──────────────────────────────────
NEARBY_SEARCH_COST = 0.032
PLACE_DETAILS_COST = 0.017

# ── search categories ─────────────────────────────────────────────────────────
CATEGORIES = [
    'barber shop', 'nail salon', 'hair salon', 'beauty salon', 'day spa',
    'lawn care service', 'landscaping', 'house cleaning', 'pest control',
    'painter', 'handyman', 'general contractor',
    'dog grooming', 'pet grooming', 'dog boarding', 'veterinarian',
    'restaurant', 'food truck', 'bakery', 'catering',
    'plumber', 'electrician', 'roofing contractor', 'hvac contractor',
    'auto repair shop', 'car wash',
    'gym', 'yoga studio', 'massage therapist', 'martial arts school',
    'dance studio', 'tattoo shop', 'florist', 'photographer',
]

# ── hub centroids ─────────────────────────────────────────────────────────────
HUBS = {
    'nc': {'name': 'Randleman, NC', 'lat': 35.8268, 'lng': -79.8089},
    'al': {'name': 'Mobile, AL',    'lat': 30.6954, 'lng': -88.0399},
    'ga': {'name': 'Atlanta, GA',   'lat': 33.7490, 'lng': -84.3880},
}

# ── free-builder domains ──────────────────────────────────────────────────────
FREE_BUILDERS = [
    'weebly.com', 'wix.com', 'jimdo.com', 'yolasite.com', 'site123.com',
    'godaddysites.com', 'webnode.com', 'strikingly.com', 'blogspot.com',
    'wordpress.com',
]
SOCIAL_DOMAINS = ['facebook.com', 'instagram.com', 'tiktok.com', 'linktr.ee']

# ── globals for cost tracking and kill switch ─────────────────────────────────
api_calls = 0
api_cost  = 0.0
killed    = False

def handle_sigterm(signum, frame):
    global killed
    killed = True
    log({'event': 'kill_switch', 'msg': 'SIGTERM received — stopping after current request'})

signal.signal(signal.SIGTERM, handle_sigterm)


def log(obj):
    """Emit a JSON log line to stdout — Node host captures these."""
    print(json.dumps(obj), flush=True)


def haversine(lat1, lng1, lat2, lng2):
    """Distance in km between two lat/lng points."""
    R = 6371
    dlat = radians(lat2 - lat1)
    dlng = radians(lng2 - lng1)
    a = sin(dlat/2)**2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlng/2)**2
    return R * 2 * asin(sqrt(a))


def grid_points(center_lat, center_lng, radius_km=100, step_km=40):
    """Square grid of search points covering radius_km around center."""
    pts = []
    lat_step = step_km / 111.0
    lng_step = step_km / (111.0 * cos(radians(center_lat)))
    steps = int(radius_km / step_km) + 1
    for i in range(-steps, steps + 1):
        for j in range(-steps, steps + 1):
            lat = center_lat + i * lat_step
            lng = center_lng + j * lng_step
            if haversine(center_lat, center_lng, lat, lng) <= radius_km:
                pts.append((round(lat, 4), round(lng, 4)))
    return list(set(pts))


class CostCapError(Exception):
    pass


def charge(cost_per_call):
    global api_calls, api_cost
    api_calls += 1
    api_cost += cost_per_call


def check_limits(max_calls, max_cost):
    if killed:
        raise CostCapError('Killed by user')
    if api_calls >= max_calls:
        raise CostCapError(f'Hit API call limit ({max_calls} calls)')
    if api_cost >= max_cost:
        raise CostCapError(f'Hit cost cap (${max_cost:.2f})')


def classify_website(url):
    """Returns (status_string, website_score 7-10)."""
    if not url:
        return 'no_website', 10

    domain = url.lower().split('//')[-1].split('/')[0].replace('www.', '')

    for sd in SOCIAL_DOMAINS:
        if sd in domain:
            return 'social_only', 9

    for fb in FREE_BUILDERS:
        if fb in domain:
            return 'free_builder', 7

    try:
        r = requests.get(url, timeout=7, allow_redirects=True,
                         headers={'User-Agent': 'Mozilla/5.0'})
        final = r.url.lower()
        for sd in SOCIAL_DOMAINS:
            if sd in final:
                return 'social_redirect', 6
        if r.status_code >= 400:
            return 'dead_link', 8
        return 'real_website', 0
    except Exception:
        return 'dead_link', 8


def score_lead(website_score, reviews, rating):
    if reviews >= 50:
        health = 10
    elif reviews >= 20:
        health = 8
    elif reviews >= 10:
        health = 6
    else:
        health = 4

    if rating and rating >= 4.5:
        health = min(10, health + 1)
    elif rating and rating < 3.5:
        health = max(0, health - 1)

    final = round(website_score * 0.6 + health * 0.4, 1)
    if final >= 8.5:
        grade = 'A'
    elif final >= 7.0:
        grade = 'B'
    elif final >= 5.5:
        grade = 'C'
    else:
        grade = 'D'

    return final, grade


def fetch_existing_place_ids(crm_url, crm_token):
    """Pull all place_ids already in the CRM so we skip re-scraping them."""
    if not crm_url or not crm_token:
        log({'event': 'dedup_skip', 'msg': 'No CRM credentials — skipping dedup'})
        return set()

    existing = set()
    page = 1
    headers = {'Authorization': f'Bearer {crm_token}'}

    while True:
        try:
            r = requests.get(f'{crm_url}/api/leads?page={page}&limit=500',
                             headers=headers, timeout=10)
            r.raise_for_status()
            data = r.json()
        except Exception as e:
            log({'event': 'dedup_error', 'msg': str(e)})
            break

        leads = data if isinstance(data, list) else data.get('leads', [])
        for lead in leads:
            if lead.get('place_id'):
                existing.add(lead['place_id'])

        pagination = data.get('pagination') if isinstance(data, dict) else None
        if not pagination or page >= pagination.get('pages', 1):
            break
        page += 1

    log({'event': 'dedup_loaded', 'existing_count': len(existing)})
    return existing


def run_scrape(args):
    gmaps = googlemaps.Client(key=args.api_key)
    existing_ids = fetch_existing_place_ids(args.crm_url, args.crm_token)

    target_states = [s.upper() for s in args.states.split(',')]
    hubs_to_run = [h for k, h in HUBS.items()
                   if k.upper() in target_states or target_states == ['ALL']]

    leads = []
    seen_place_ids = set(existing_ids)

    log({'event': 'start', 'states': target_states, 'limit': args.limit,
         'max_calls': args.max_calls, 'max_cost': args.max_cost,
         'hub_count': len(hubs_to_run), 'dry_run': args.dry_run})

    try:
        for hub in hubs_to_run:
            if killed:
                break
            search_pts = grid_points(hub['lat'], hub['lng'], radius_km=100, step_km=40)
            log({'event': 'hub_start', 'hub': hub['name'], 'grid_points': len(search_pts)})

            for lat, lng in search_pts:
                if killed or len(leads) >= args.limit:
                    break

                for category in CATEGORIES:
                    if killed or len(leads) >= args.limit:
                        break

                    check_limits(args.max_calls, args.max_cost)

                    try:
                        results = gmaps.places_nearby(
                            location=(lat, lng),
                            radius=50000,
                            keyword=category,
                        )
                        charge(NEARBY_SEARCH_COST)
                    except Exception as e:
                        log({'event': 'api_error', 'phase': 'nearby', 'msg': str(e)})
                        continue

                    for place in results.get('results', []):
                        if killed or len(leads) >= args.limit:
                            break

                        pid = place.get('place_id')
                        if not pid or pid in seen_place_ids:
                            continue
                        if place.get('business_status') == 'CLOSED_PERMANENTLY':
                            continue
                        if place.get('user_ratings_total', 0) < 5:
                            continue

                        plat = place['geometry']['location']['lat']
                        plng = place['geometry']['location']['lng']
                        dist = haversine(hub['lat'], hub['lng'], plat, plng)
                        if dist > 160:
                            continue

                        check_limits(args.max_calls, args.max_cost)
                        try:
                            detail = gmaps.place(pid, fields=[
                                'name', 'formatted_address', 'formatted_phone_number',
                                'website', 'rating', 'user_ratings_total',
                                'types', 'url', 'address_component',
                            ])['result']
                            charge(PLACE_DETAILS_COST)
                        except Exception as e:
                            log({'event': 'api_error', 'phase': 'details', 'msg': str(e)})
                            continue

                        city, state = '', ''
                        for comp in detail.get('address_components', []):
                            if 'locality' in comp['types']:
                                city = comp['long_name']
                            if 'administrative_area_level_1' in comp['types']:
                                state = comp['short_name']

                        website_url = detail.get('website', '')
                        ws_status, ws_score = classify_website(website_url)

                        if ws_status == 'real_website':
                            seen_place_ids.add(pid)
                            continue

                        reviews = detail.get('user_ratings_total', 0)
                        rating  = detail.get('rating')
                        lead_score, grade = score_lead(ws_score, reviews, rating)

                        rating_flag = ''
                        if not reviews:
                            rating_flag = 'no reviews'
                        elif rating and rating < 3.5:
                            rating_flag = 'low rating'

                        notes = (f"[{state}] {grade} (Score: {lead_score}) — "
                                 f"{ws_status.replace('_', ' ')}"
                                 f"{', ' + rating_flag if rating_flag else ''}")

                        lead = {
                            'company_name':   detail.get('name', ''),
                            'contact_name':   '',
                            'phone':          detail.get('formatted_phone_number', ''),
                            'website':        website_url,
                            'website_status': ws_status,
                            'tier':           1,
                            'category':       category,
                            'address':        detail.get('formatted_address', ''),
                            'city':           city,
                            'state':          state,
                            'rating':         rating,
                            'reviews':        reviews,
                            'lead_score':     lead_score,
                            'grade':          grade,
                            'rating_flag':    rating_flag,
                            'distance_mi':    round(dist * 0.621371, 1),
                            'nearest_hub':    hub['name'],
                            'google_maps_url': detail.get('url', ''),
                            'social_presence': '',
                            'place_id':       pid,
                            'scraped_at':     datetime.now(timezone.utc).isoformat(),
                            'stage':          'new',
                            'source':         'lead_scraper',
                            'notes':          notes,
                        }

                        leads.append(lead)
                        seen_place_ids.add(pid)
                        log({'event': 'lead_found', 'name': lead['company_name'],
                             'grade': grade, 'score': lead_score,
                             'ws_status': ws_status, 'state': state,
                             'api_calls': api_calls, 'est_cost': round(api_cost, 4)})

                    time.sleep(0.05)

    except CostCapError as e:
        log({'event': 'cost_cap', 'msg': str(e), 'api_calls': api_calls,
             'est_cost': round(api_cost, 4)})

    preview_path = os.path.join(os.path.dirname(__file__), 'scraper-preview.json')
    with open(preview_path, 'w') as f:
        json.dump(leads, f, indent=2)

    summary = {
        'event':       'done',
        'leads_found': len(leads),
        'api_calls':   api_calls,
        'est_cost':    round(api_cost, 4),
        'preview_file': preview_path,
        'dry_run':     args.dry_run,
    }
    log(summary)

    history_path = os.path.join(os.path.dirname(__file__), 'scraper-history.json')
    history = []
    if os.path.exists(history_path):
        with open(history_path) as f:
            history = json.load(f)

    history.append({
        'run_at':      datetime.now(timezone.utc).isoformat(),
        'states':      args.states,
        'leads_found': len(leads),
        'api_calls':   api_calls,
        'est_cost':    round(api_cost, 4),
        'limit':       args.limit,
        'dry_run':     args.dry_run,
    })
    with open(history_path, 'w') as f:
        json.dump(history, f, indent=2)

    if not args.dry_run and args.sheets_id and args.google_creds:
        try:
            from sheets_writer import write_to_sheets
            write_to_sheets(leads, args.sheets_id, args.google_creds)
            log({'event': 'sheets_written', 'count': len(leads)})
        except Exception as e:
            log({'event': 'sheets_error', 'msg': str(e)})


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--api-key',     required=True)
    parser.add_argument('--states',      default='NC',
                        help='Comma-separated: NC,AL,GA or ALL')
    parser.add_argument('--limit',       type=int, default=50)
    parser.add_argument('--max-calls',   type=int, default=150)
    parser.add_argument('--max-cost',    type=float, default=10.0)
    parser.add_argument('--dry-run',     action='store_true', default=True)
    parser.add_argument('--crm-url',     default='')
    parser.add_argument('--crm-token',   default='')
    parser.add_argument('--sheets-id',   default='')
    parser.add_argument('--google-creds', default='')
    args = parser.parse_args()
    run_scrape(args)
