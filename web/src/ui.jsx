export function Status({error, data}) {
  if (error) return <p className="notice error" role="alert">{error}</p>;
  if (!data) return <p className="notice">Loading…</p>;
  return null;
}

const FLAG_LABEL = {
  CLOCK_SKEW: 'Clock ahead of server',
  IMPOSSIBLE_TRAVEL_SPEED: 'Impossible travel speed',
  MOVED_DURING_SYNC: 'Hive moved before sync',
  COUNT_MISMATCH: 'Hive count mismatch',
};
export const flagLabel = f => FLAG_LABEL[f] || f;
export const Flag = ({value}) => <span className={`flag ${value}`} title={value}>{flagLabel(value)}</span>;
export const FLAGS = Object.keys(FLAG_LABEL);
