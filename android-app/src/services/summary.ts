import type {Inspection} from '../db/types';

/** Deterministic, rule-based on-device summary (no ML runtime, works offline). */
export function ruleBasedSummary(i: Pick<Inspection, 'queen_status' | 'frame_count' | 'brood_score' | 'pest_flags' |
  'honey_kg_harvested' | 'notes'>): string {
  const out: string[] = [];
  const q = i.queen_status ?? 'UNKNOWN';
  if (q === 'ABSENT' || q === 'SWARMED') out.push(`ALERT: queen ${q.toLowerCase()} - requeen or merge colony.`);
  else if (q === 'PRESENT') out.push('Queen present.');
  else out.push('Queen status not confirmed.');

  const b = i.brood_score ?? 0;
  out.push(b >= 7 ? `Brood strong (${b}/10).` : b >= 4 ? `Brood moderate (${b}/10).` : `Brood weak (${b}/10) - monitor closely.`);

  const f = i.frame_count ?? 0;
  if (f < 5) out.push(`Low colony size (${f} frames); consider feeding.`);
  else if (f >= 10) out.push(`Strong colony (${f} frames); watch for swarm cells.`);

  if (i.pest_flags.length) out.push(`Pests flagged: ${i.pest_flags.join(', ')} - treat per protocol.`);
  if (i.honey_kg_harvested > 0) out.push(`Harvested ${i.honey_kg_harvested.toFixed(1)} kg honey.`);
  return out.join(' ');
}
