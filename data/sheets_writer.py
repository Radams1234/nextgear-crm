"""
Optional Google Sheets backup output.
Called from scrape-leads.py when GOOGLE_CREDENTIALS_JSON and sheets-id are set.
"""

import json
import gspread
from google.oauth2.service_account import Credentials

SCOPES = [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive',
]

HEADERS = [
    'Business Name', 'Owner / Contact', 'Phone', 'Address', 'Category',
    'Website Status', 'Website / Link', 'Social Links', 'Google Maps Link',
    'Rating', 'Reviews', 'Lead Score', 'Grade', 'Status', 'Notes', 'Date Found',
]


def write_to_sheets(leads, sheet_id, creds_json_str):
    creds_dict = json.loads(creds_json_str)
    creds = Credentials.from_service_account_info(creds_dict, scopes=SCOPES)
    client = gspread.authorize(creds)

    sheet = client.open_by_key(sheet_id)
    try:
        ws = sheet.worksheet('Leads')
    except gspread.WorksheetNotFound:
        ws = sheet.add_worksheet('Leads', rows=1000, cols=len(HEADERS))
        ws.append_row(HEADERS)
        ws.format('A1:P1', {
            'backgroundColor': {'red': 0.18, 'green': 0.45, 'blue': 0.18},
            'textFormat': {'bold': True, 'foregroundColor': {'red': 1, 'green': 1, 'blue': 1}},
        })
        ws.freeze(rows=1)

    existing_names = set()
    try:
        all_rows = ws.get_all_values()
        existing_names = {r[0] for r in all_rows[1:] if r}
    except Exception:
        pass

    new_rows = []
    for lead in leads:
        if lead['company_name'] in existing_names:
            continue
        new_rows.append([
            lead.get('company_name', ''),
            lead.get('contact_name', ''),
            lead.get('phone', ''),
            lead.get('address', ''),
            lead.get('category', ''),
            lead.get('website_status', '').replace('_', ' ').title(),
            lead.get('website', ''),
            lead.get('social_presence', ''),
            lead.get('google_maps_url', ''),
            lead.get('rating', ''),
            lead.get('reviews', ''),
            lead.get('lead_score', ''),
            lead.get('grade', ''),
            '',
            '',
            lead.get('scraped_at', '')[:10],
        ])

    if new_rows:
        ws.append_rows(new_rows, value_input_option='USER_ENTERED')
