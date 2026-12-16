import {useCallback, useEffect, useState} from 'react';

export async function api(path, body) {
  const res = await fetch(`/api${path}`, body === undefined ? undefined : {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}). Is the API running?`);
  return data;
}

/** Load one or more GET endpoints; reload() refetches. Stale responses are ignored. */
export function useApi(...paths) {
  const key = paths.join('|');
  const [state, setState] = useState({data: null, error: null});
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all(key.split('|').map(p => api(p)))
      .then(data => live && setState({data, error: null}))
      .catch(e => live && setState({data: null, error: e.message}));
    return () => { live = false; };
  }, [key, tick]);
  const reload = useCallback(() => setTick(t => t + 1), []);
  return {...state, reload};
}

export const when = d => (d ? new Date(d).toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'}) : '—');
export const short = id => String(id).slice(0, 8);
