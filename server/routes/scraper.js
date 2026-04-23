import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { dbAll, dbRun, dbTransaction } from '../db.js';

const router = express.Router();
const __dir = dirname(fileURLToPath(import.meta.url));
const DATA_DIR     = join(__dir, '../../data');
const PREVIEW_FILE = join(DATA_DIR, 'scraper-preview.json');
const HISTORY_FILE = join(DATA_DIR, 'scraper-history.json');
const SCRAPER_PY   = join(DATA_DIR, 'scrape-leads.py');

let state = {
  status:        'idle',
  startedAt:     null,
  finishedAt:    null,
  config:        null,
  logs:          [],
  apiCalls:      0,
  estimatedCost: 0,
  proc:          null,
};

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

function safeState() {
  const { proc, ...rest } = state;
  return rest;
}

router.get('/status', (req, res) => res.json(safeState()));

router.get('/logs', (req, res) => {
  const offset = parseInt(req.query.offset ?? '0', 10);
  res.json({ logs: state.logs.slice(offset), total: state.logs.length });
});

router.get('/results', (req, res) => {
  if (!existsSync(PREVIEW_FILE)) return res.json([]);
  try {
    res.json(JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')));
  } catch {
    res.status(500).json({ error: 'Could not read preview file' });
  }
});

router.get('/history', (req, res) => {
  if (!existsSync(HISTORY_FILE)) return res.json([]);
  try {
    res.json(JSON.parse(readFileSync(HISTORY_FILE, 'utf8')));
  } catch {
    res.json([]);
  }
});

router.post('/run', requireAdmin, (req, res) => {
  if (state.status === 'running') {
    return res.status(409).json({ error: 'Scraper already running' });
  }

  const {
    states   = 'NC',
    limit    = 50,
    maxCalls = 150,
    maxCost  = 10.0,
    dryRun   = true,
  } = req.body ?? {};

  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GOOGLE_MAPS_API_KEY not set in environment' });
  }

  const crmToken = (req.headers.authorization ?? '').replace('Bearer ', '');
  const crmUrl   = `http://localhost:${process.env.PORT ?? 3001}`;

  const args = [
    SCRAPER_PY,
    '--api-key',   apiKey,
    '--states',    states,
    '--limit',     String(limit),
    '--max-calls', String(maxCalls),
    '--max-cost',  String(maxCost),
    '--crm-url',   crmUrl,
    '--crm-token', crmToken,
  ];
  if (dryRun) args.push('--dry-run');

  if (process.env.GOOGLE_SHEET_ID && process.env.GOOGLE_CREDENTIALS_JSON) {
    args.push('--sheets-id',    process.env.GOOGLE_SHEET_ID);
    args.push('--google-creds', process.env.GOOGLE_CREDENTIALS_JSON);
  }

  state = {
    status: 'running', startedAt: new Date().toISOString(), finishedAt: null,
    config: { states, limit, maxCalls, maxCost, dryRun },
    logs: [], apiCalls: 0, estimatedCost: 0, proc: null,
  };

  const child = spawn('python3', args, { cwd: DATA_DIR });
  state.proc = child;

  child.stdout.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      try {
        const obj = JSON.parse(line);
        state.logs.push(line);
        if (obj.api_calls !== undefined) {
          state.apiCalls      = obj.api_calls;
          state.estimatedCost = obj.est_cost ?? state.estimatedCost;
        }
      } catch {
        state.logs.push(JSON.stringify({ event: 'raw', msg: line }));
      }
    }
  });

  child.stderr.on('data', (chunk) => {
    state.logs.push(JSON.stringify({ event: 'error', msg: chunk.toString().trim() }));
  });

  child.on('close', (code) => {
    state.status     = code === 0 ? 'done' : 'error';
    state.finishedAt = new Date().toISOString();
    state.proc       = null;
  });

  res.json({ started: true, config: state.config });
});

router.post('/stop', requireAdmin, (req, res) => {
  if (state.status !== 'running' || !state.proc) {
    return res.status(409).json({ error: 'No scraper running' });
  }
  state.proc.kill('SIGTERM');
  res.json({ stopped: true });
});

router.post('/clear', requireAdmin, (req, res) => {
  if (state.status === 'running') {
    return res.status(409).json({ error: 'Stop scraper before clearing' });
  }
  state = {
    status: 'idle', startedAt: null, finishedAt: null,
    config: null, logs: [], apiCalls: 0, estimatedCost: 0, proc: null,
  };
  res.json({ cleared: true });
});

router.post('/import', requireAdmin, (req, res) => {
  const { placeIds } = req.body ?? {};
  if (!Array.isArray(placeIds) || placeIds.length === 0) {
    return res.status(400).json({ error: 'placeIds array required' });
  }

  if (!existsSync(PREVIEW_FILE)) {
    return res.status(400).json({ error: 'No preview file — run scraper first' });
  }

  let preview;
  try {
    preview = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8'));
  } catch {
    return res.status(500).json({ error: 'Could not read preview file' });
  }

  const toImport = preview.filter(l => placeIds.includes(l.place_id));
  const existingRows = dbAll('SELECT place_id FROM leads WHERE place_id IS NOT NULL');
  const existingSet  = new Set(existingRows.map(r => r.place_id));
  const newLeads     = toImport.filter(l => !existingSet.has(l.place_id));

  if (newLeads.length === 0) {
    return res.json({ imported: 0, skipped: toImport.length, message: 'All selected leads already in CRM' });
  }

  dbTransaction(() => {
    for (const l of newLeads) {
      dbRun(
        `INSERT INTO leads
          (company_name, contact_name, phone, website, tier, category,
           address, city, state, rating, reviews, lead_score, grade,
           rating_flag, distance_mi, nearest_hub, google_maps_url,
           social_presence, place_id, scraped_at, stage, source, notes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'new','lead_scraper',?)`,
        [
          l.company_name, l.contact_name, l.phone, l.website,
          l.tier ?? 1, l.category, l.address, l.city, l.state,
          l.rating, l.reviews, l.lead_score, l.grade,
          l.rating_flag, l.distance_mi, l.nearest_hub,
          l.google_maps_url, l.social_presence,
          l.place_id, l.scraped_at, l.notes,
        ],
      );
    }
  });

  res.json({ imported: newLeads.length, skipped: toImport.length - newLeads.length });
});

export default router;
