import {useState} from 'react';
import {api, useApi, when, short} from '../api.js';
import {Status} from '../ui.jsx';

const show = v => (Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : String(v ?? '—'));
const TITLE = {movement: 'Hive movement', hive_delete: 'Deleted or changed hive', apiary_delete: 'Apiary delete', apiary_edit: 'Apiary rename', inspection_edit: 'Inspection change'};
const NUMERIC = ['frame_count', 'brood_score', 'honey_kg'];
const toValue = (field, text) => {
  if (field === 'pest_flags') return text.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
  if (NUMERIC.includes(field)) return text.trim() === '' ? NaN : Number(text);
  return text.trim();
};

function ConflictCard({c, hive, onDone}) {
  const clashing = new Set(c.fields.map(f => f.field));
  const others = Object.entries(c.client_patch).filter(([k]) => !clashing.has(k));
  const isHive = c.entity === 'hive';
  const [merge, setMerge] = useState(null); // {field: text} while editing
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function resolve(action, merged) {
    setBusy(true); setError(null);
    try {
      await api(`/admin/conflicts/${c._id}/resolve`, {action, merged});
      onDone();
    } catch (e) {
      setError(e.message); setBusy(false);
    }
  }
  const startMerge = () => setMerge(Object.fromEntries(Object.entries(c.client_patch).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)])));

  return (
    <article className="card">
      <h2>{isHive ? hive?.label || `Hive ${short(c.entity_id)}` : `${TITLE[c.entity] || c.entity} ${short(c.entity_id)}`}</h2>
      <p className="meta">
        Edit by <b>{c.agent_id}</b> made {when(c.client_timestamp)}, received {when(c.created_at)}, based on version {c.base_version}
        {c.server_version ? `; server is at version ${c.server_version}` : ''}.
      </p>
      <table className="diff">
        <thead><tr><th>Field</th><th>Server value (kept now)</th><th>Incoming value</th></tr></thead>
        <tbody>
          {c.fields.map(f => (
            <tr key={f.field}>
              <th scope="row">{f.field}</th>
              <td className="server">{show(f.server_value)}{f.server_agent_id && <small>{f.server_agent_id}, {when(f.server_at)}</small>}</td>
              <td className="incoming">{show(f.client_value)}<small>{c.agent_id}, {when(c.client_timestamp)}</small></td>
            </tr>
          ))}
        </tbody>
      </table>
      {isHive && others.length > 0 && (
        <p className="meta">Also in this edit, not yet applied: {others.map(([k, v]) => `${k} = ${show(v)}`).join('; ')}.</p>
      )}
      {merge && (
        <form className="merge" onSubmit={e => { e.preventDefault(); resolve('CUSTOM_MERGE', Object.fromEntries(Object.entries(merge).map(([k, v]) => [k, toValue(k, v)]))); }}>
          {Object.keys(merge).map(k => (
            <label key={k}>{k}<input value={merge[k]} onChange={e => setMerge({...merge, [k]: e.target.value})} /></label>
          ))}
          <button className="primary" disabled={busy}>Save merged values</button>
          <button type="button" onClick={() => setMerge(null)}>Cancel</button>
        </form>
      )}
      {error && <p className="notice error" role="alert">{error}</p>}
      {!merge && (
        <div className="actions">
          <button disabled={busy} onClick={() => resolve('KEEP_SERVER')}>Keep server</button>
          {isHive && <button disabled={busy} onClick={() => resolve('ACCEPT_INCOMING')}>Accept incoming</button>}
          {isHive && <button disabled={busy} onClick={startMerge}>Custom merge</button>}
        </div>
      )}
    </article>
  );
}

export default function Conflicts() {
  const {data, error, reload} = useApi('/admin/conflicts', '/admin/hives');
  if (!data) return <Status error={error} data={data} />;
  const [conflicts, hives] = data;
  const byId = Object.fromEntries(hives.map(h => [h._id, h]));
  return (
    <section>
      <div className="title">
        <h1>Conflicts <span className="count">{conflicts.length} open</span></h1>
        <button onClick={reload}>Refresh</button>
      </div>
      {!conflicts.length && <p className="notice">No open conflicts. Same-field edits from two devices will appear here.</p>}
      {conflicts.map(c => <ConflictCard key={c._id} c={c} hive={byId[c.entity_id]} onDone={reload} />)}
    </section>
  );
}
