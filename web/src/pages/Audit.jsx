import {useState} from 'react';
import {useApi, when, short} from '../api.js';
import {Status, Flag, FLAGS, flagLabel} from '../ui.jsx';

export default function Audit() {
  const [flag, setFlag] = useState('');
  const [agent, setAgent] = useState('');
  const query = new URLSearchParams({...(flag && {flag}), ...(agent && {agent_id: agent})}).toString();
  const log = useApi(`/admin/anomalies${query ? `?${query}` : ''}`);
  const ledger = useApi('/admin/ledger/harvest', '/admin/apiaries');
  const [rows] = log.data || [];
  const [harvest, apiaries] = ledger.data || [];
  const names = Object.fromEntries((apiaries || []).map(a => [a._id, a.name]));
  const agents = [...new Set((harvest?.rows || []).map(r => r.agent_id))];

  return (
    <section>
      <div className="title">
        <h1>Audit and harvest</h1>
        <button onClick={() => { log.reload(); ledger.reload(); }}>Refresh</button>
      </div>

      <h2>Suspicious records</h2>
      <p className="meta">Records are flagged, never dropped. Travel speed is measured between capture times, not sync times.</p>
      <div className="filters">
        <label>Flag
          <select value={flag} onChange={e => setFlag(e.target.value)}>
            <option value="">All flags</option>
            {FLAGS.map(f => <option key={f} value={f}>{flagLabel(f)}</option>)}
          </select>
        </label>
        <label>Field agent
          <select value={agent} onChange={e => setAgent(e.target.value)}>
            <option value="">All agents</option>
            {agents.map(a => <option key={a}>{a}</option>)}
          </select>
        </label>
      </div>
      {!log.data ? <Status {...log} /> : (
        <table>
          <thead><tr><th>Captured</th><th>Received</th><th>Agent</th><th>Record</th><th>Why it was flagged</th><th>Position</th></tr></thead>
          <tbody>
            {rows.map(r => {
              const travel = r.details?.IMPOSSIBLE_TRAVEL_SPEED;
              return (
                <tr key={r._id}>
                  <td>{when(r.client_timestamp)}</td><td>{when(r.received_at)}</td><td>{r.agent_id}</td>
                  <td title={r.record_id}>{r.record_type} {short(r.record_id)}</td>
                  <td>
                    {r.flags.map(f => <Flag key={f} value={f} />)}
                    {travel && <small>{travel.km.toFixed(0)} km in {travel.minutes.toFixed(0)} min</small>}
                  </td>
                  <td>{r.lat != null ? `${r.lat.toFixed(4)}, ${r.lng.toFixed(4)}` : '—'}</td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan="6">No records match these filters.</td></tr>}
          </tbody>
        </table>
      )}

      <h2>Honey harvest by apiary and agent</h2>
      {!ledger.data ? <Status {...ledger} /> : (
        <table>
          <thead><tr><th>Apiary</th><th>Agent</th><th className="num">Inspections</th><th className="num">Flagged</th><th className="num">Honey (kg)</th></tr></thead>
          <tbody>
            {harvest.rows.map(r => (
              <tr key={`${r.apiary_id}|${r.agent_id}`}>
                <td>{names[r.apiary_id] || short(r.apiary_id)}</td><td>{r.agent_id}</td>
                <td className="num">{r.inspections}</td><td className="num">{r.suspicious}</td><td className="num">{r.total_honey_kg.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th colSpan="4" scope="row">Total</th><td className="num">{harvest.grand_total_kg.toFixed(2)}</td></tr></tfoot>
        </table>
      )}
    </section>
  );
}
