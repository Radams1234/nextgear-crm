import { useState, useEffect, useRef, useCallback } from 'react';
import { api } from '../api/client';

const GRADE_COLOR = { A: '#16a34a', B: '#2563eb', C: '#d97706', D: '#dc2626' };
const WS_LABEL = {
  no_website:      'No Website',
  social_only:     'Social Only',
  dead_link:       'Dead Link',
  free_builder:    'Free Builder',
  social_redirect: 'Social Redirect',
};

export default function LeadScraper() {
  const [tab,    setTab]    = useState('scrape');
  const [status, setStatus] = useState({ status: 'idle', logs: [], apiCalls: 0, estimatedCost: 0 });
  const [config, setConfig] = useState({
    states: 'NC', limit: 50, maxCalls: 150, maxCost: 10.0, dryRun: true,
  });
  const [results,  setResults]  = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [history,  setHistory]  = useState([]);
  const [logLines, setLogLines] = useState([]);
  const logRef    = useRef(null);
  const pollRef   = useRef(null);
  const offsetRef = useRef(0);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logLines]);

  const poll = useCallback(async () => {
    try {
      const [st, lr] = await Promise.all([
        api.scraperStatus(),
        api.scraperLogs(offsetRef.current),
      ]);
      setStatus(st);
      if (lr.logs?.length) {
        setLogLines(prev => [...prev, ...lr.logs]);
        offsetRef.current = lr.total;
      }
      if (st.status !== 'running') {
        clearInterval(pollRef.current);
        if (st.status === 'done') {
          const r = await api.scraperResults();
          setResults(Array.isArray(r) ? r : []);
          setTab('preview');
        }
      }
    } catch (e) {
      console.error('Poll error:', e);
    }
  }, []);

  useEffect(() => {
    api.scraperHistory().then(h => setHistory(Array.isArray(h) ? h : [])).catch(() => {});
    api.scraperStatus().then(s => {
      setStatus(s);
      if (s.status === 'running') pollRef.current = setInterval(poll, 2000);
      if (s.status === 'done') {
        api.scraperResults().then(r => setResults(Array.isArray(r) ? r : [])).catch(() => {});
      }
    }).catch(() => {});
    return () => clearInterval(pollRef.current);
  }, [poll]);

  const handleRun = async () => {
    try {
      offsetRef.current = 0;
      setLogLines([]);
      await api.scraperRun(config);
      pollRef.current = setInterval(poll, 2000);
    } catch (e) { alert(e.message); }
  };

  const handleStop = async () => {
    try { await api.scraperStop(); } catch (e) { alert(e.message); }
  };

  const handleClear = async () => {
    if (!confirm('Clear preview and logs?')) return;
    try {
      await api.scraperClear();
      setStatus({ status: 'idle', logs: [], apiCalls: 0, estimatedCost: 0 });
      setResults([]); setSelected(new Set()); setLogLines([]);
      offsetRef.current = 0; setTab('scrape');
    } catch (e) { alert(e.message); }
  };

  const handleImport = async () => {
    if (selected.size === 0) return alert('Select at least one lead to import.');
    if (!confirm(`Import ${selected.size} lead(s) into CRM?`)) return;
    try {
      const res = await api.scraperImport([...selected]);
      alert(`Imported: ${res.imported}  Skipped (already in CRM): ${res.skipped}`);
      setSelected(new Set());
      const updated = await api.scraperHistory();
      setHistory(Array.isArray(updated) ? updated : []);
    } catch (e) { alert(e.message); }
  };

  const toggleSelect = (pid) => setSelected(prev => {
    const next = new Set(prev);
    next.has(pid) ? next.delete(pid) : next.add(pid);
    return next;
  });

  const toggleAll = () => {
    setSelected(selected.size === results.length ? new Set() : new Set(results.map(r => r.place_id)));
  };

  const parsedLogs = logLines.map(line => {
    try { return JSON.parse(line); } catch { return { event: 'raw', msg: line }; }
  });

  const running = status.status === 'running';
  const done    = status.status === 'done';

  return (
    <div style={{ padding: '1.5rem', maxWidth: 1100 }}>
      <h1 style={{ marginBottom: '0.25rem' }}>Lead Scraper</h1>
      <p style={{ color: '#6b7280', marginBottom: '1.5rem', fontSize: '0.9rem' }}>
        Google Places API · Preview-first · Cost-capped
      </p>

      <div style={{ display: 'flex', gap: 8, marginBottom: '1.5rem', borderBottom: '1px solid #e5e7eb' }}>
        {['scrape', 'preview'].map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: '0.5rem 1.25rem', border: 'none', cursor: 'pointer',
            background: tab === t ? '#1f2937' : 'transparent',
            color: tab === t ? '#fff' : '#374151',
            borderRadius: '6px 6px 0 0',
            fontWeight: tab === t ? 600 : 400,
          }}>
            {t === 'scrape' ? 'Scrape' : `Preview (${results.length})`}
          </button>
        ))}
      </div>

      {tab === 'scrape' && (
        <div>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: '1rem' }}>
            <label style={labelStyle}>
              States
              <select value={config.states}
                onChange={e => setConfig(c => ({ ...c, states: e.target.value }))}
                style={inputStyle}>
                <option value="NC">NC — Randleman</option>
                <option value="AL">AL — Mobile</option>
                <option value="GA">GA — Atlanta</option>
                <option value="NC,AL,GA">All Active States</option>
              </select>
            </label>
            <label style={labelStyle}>
              Max Leads
              <input type="number" min={1} max={500} value={config.limit}
                onChange={e => setConfig(c => ({ ...c, limit: +e.target.value }))}
                style={{ ...inputStyle, width: 80 }} />
            </label>
            <label style={labelStyle}>
              Max API Calls
              <input type="number" min={10} max={500} value={config.maxCalls}
                onChange={e => setConfig(c => ({ ...c, maxCalls: +e.target.value }))}
                style={{ ...inputStyle, width: 90 }} />
            </label>
            <label style={labelStyle}>
              Cost Cap ($)
              <input type="number" min={1} max={50} step={0.5} value={config.maxCost}
                onChange={e => setConfig(c => ({ ...c, maxCost: +e.target.value }))}
                style={{ ...inputStyle, width: 80 }} />
            </label>
            <label style={{ ...labelStyle, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={config.dryRun}
                onChange={e => setConfig(c => ({ ...c, dryRun: e.target.checked }))} />
              Dry Run (preview only)
            </label>
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: '1rem' }}>
            <span style={{
              padding: '2px 10px', borderRadius: 12, fontSize: '0.8rem', fontWeight: 600,
              background: running ? '#fef3c7' : done ? '#dcfce7' : '#f3f4f6',
              color: running ? '#92400e' : done ? '#166534' : '#374151',
            }}>
              {status.status.toUpperCase()}
            </span>
            {status.apiCalls > 0 && (
              <span style={{ fontSize: '0.85rem', color: '#6b7280' }}>
                {status.apiCalls} API calls · ~${Number(status.estimatedCost).toFixed(2)}
              </span>
            )}
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              {!running && <button onClick={handleRun} style={btnStyle('#1f2937')}>▶ Run Scraper</button>}
              {running && <button onClick={handleStop} style={btnStyle('#dc2626')}>■ Stop</button>}
              {(done || status.status === 'error') && (
                <button onClick={handleClear} style={btnStyle('#6b7280')}>Clear</button>
              )}
            </div>
          </div>

          <div ref={logRef} style={{
            background: '#111827', color: '#d1fae5', fontFamily: 'monospace',
            fontSize: '0.8rem', padding: '1rem', borderRadius: 8,
            height: 360, overflowY: 'auto',
          }}>
            {parsedLogs.length === 0 && (
              <span style={{ color: '#6b7280' }}>No logs yet — run the scraper to start.</span>
            )}
            {parsedLogs.map((obj, i) => (
              <div key={i} style={{
                color: obj.event === 'error' ? '#fca5a5'
                     : obj.event === 'lead_found' ? '#86efac'
                     : obj.event === 'cost_cap' ? '#fbbf24'
                     : '#d1fae5',
                marginBottom: 2,
              }}>
                {obj.event === 'lead_found'
                  ? `✓ ${obj.name} [${obj.state}] Grade ${obj.grade} (${obj.score}) — ${obj.ws_status?.replace('_', ' ')} · ${obj.api_calls} calls ~$${Number(obj.est_cost).toFixed(3)}`
                  : obj.event === 'start'
                  ? `▶ Starting — states: ${obj.states} · limit: ${obj.limit} · cap: ${obj.max_calls} calls / $${obj.max_cost}`
                  : obj.event === 'done'
                  ? `✓ Done — ${obj.leads_found} leads · ${obj.api_calls} calls · ~$${obj.est_cost}`
                  : obj.event === 'dedup_loaded'
                  ? `⊘ Dedup: ${obj.existing_count} existing place_ids loaded from CRM`
                  : obj.event === 'cost_cap'
                  ? `⚠ Cost cap: ${obj.msg}`
                  : obj.event === 'hub_start'
                  ? `◉ Hub: ${obj.hub} (${obj.grid_points} grid points)`
                  : obj.msg ?? JSON.stringify(obj)}
              </div>
            ))}
          </div>

          {history.length > 0 && (
            <div style={{ marginTop: '1.5rem' }}>
              <h3 style={{ fontSize: '0.9rem', color: '#374151', marginBottom: 8 }}>Run History</h3>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                <thead>
                  <tr style={{ background: '#f9fafb', textAlign: 'left' }}>
                    {['Date', 'States', 'Leads', 'API Calls', 'Est. Cost', 'Dry Run'].map(h => (
                      <th key={h} style={{ padding: '6px 10px', border: '1px solid #e5e7eb' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...history].reverse().slice(0, 20).map((r, i) => (
                    <tr key={i}>
                      <td style={tdStyle}>{r.run_at?.slice(0, 16).replace('T', ' ')}</td>
                      <td style={tdStyle}>{r.states}</td>
                      <td style={tdStyle}>{r.leads_found}</td>
                      <td style={tdStyle}>{r.api_calls}</td>
                      <td style={tdStyle}>${Number(r.est_cost).toFixed(3)}</td>
                      <td style={tdStyle}>{r.dry_run ? '✓' : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'preview' && (
        <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: '1rem', alignItems: 'center' }}>
            <button onClick={toggleAll} style={btnStyle('#374151')}>
              {selected.size === results.length ? 'Deselect All' : 'Select All'}
            </button>
            <button onClick={handleImport} disabled={selected.size === 0}
              style={btnStyle(selected.size > 0 ? '#16a34a' : '#9ca3af')}>
              Import {selected.size > 0 ? `(${selected.size})` : ''} to CRM
            </button>
            <span style={{ fontSize: '0.85rem', color: '#6b7280', marginLeft: 8 }}>
              {results.length} leads in preview
            </span>
          </div>

          {results.length === 0 ? (
            <p style={{ color: '#9ca3af' }}>No preview results. Run the scraper first.</p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
              <thead>
                <tr style={{ background: '#f9fafb', textAlign: 'left' }}>
                  {['', 'Grade', 'Business', 'State', 'Category', 'Website Status', 'Rating', 'Reviews', 'Score', 'Hub'].map(h => (
                    <th key={h} style={thStyle}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {results
                  .sort((a, b) => (b.lead_score ?? 0) - (a.lead_score ?? 0))
                  .map(lead => (
                    <tr key={lead.place_id} style={{
                      background: selected.has(lead.place_id) ? '#eff6ff' : 'white',
                    }}>
                      <td style={tdStyle}>
                        <input type="checkbox"
                          checked={selected.has(lead.place_id)}
                          onChange={() => toggleSelect(lead.place_id)} />
                      </td>
                      <td style={tdStyle}>
                        <span style={{ fontWeight: 700, color: GRADE_COLOR[lead.grade] ?? '#374151' }}>
                          {lead.grade}
                        </span>
                      </td>
                      <td style={{ ...tdStyle, maxWidth: 220 }}>
                        <div style={{ fontWeight: 600 }}>{lead.company_name}</div>
                        {lead.google_maps_url && (
                          <a href={lead.google_maps_url} target="_blank" rel="noopener noreferrer"
                            style={{ color: '#2563eb', fontSize: '0.75rem' }}>Maps ↗</a>
                        )}
                      </td>
                      <td style={tdStyle}>{lead.state}</td>
                      <td style={tdStyle}>{lead.category}</td>
                      <td style={tdStyle}>
                        <span style={{
                          background: lead.website_status === 'no_website' ? '#fee2e2' : '#fef3c7',
                          padding: '2px 6px', borderRadius: 4, fontSize: '0.75rem',
                        }}>
                          {WS_LABEL[lead.website_status] ?? lead.website_status}
                        </span>
                      </td>
                      <td style={tdStyle}>{lead.rating ?? '—'}</td>
                      <td style={tdStyle}>{lead.reviews ?? '—'}</td>
                      <td style={{ ...tdStyle, fontWeight: 600 }}>{lead.lead_score}</td>
                      <td style={tdStyle}>{lead.nearest_hub}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

const labelStyle = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: '0.85rem', fontWeight: 600, color: '#374151' };
const inputStyle = { padding: '5px 8px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: '0.85rem' };
const tdStyle    = { padding: '7px 10px', border: '1px solid #e5e7eb', verticalAlign: 'middle' };
const thStyle    = { padding: '8px 10px', border: '1px solid #e5e7eb', fontWeight: 600, color: '#374151' };
const btnStyle   = (bg) => ({
  padding: '6px 14px', background: bg, color: 'white',
  border: 'none', borderRadius: 6, cursor: 'pointer', fontWeight: 600, fontSize: '0.85rem',
});
