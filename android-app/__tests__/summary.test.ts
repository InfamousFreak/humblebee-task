import {ruleBasedSummary} from '../src/services/summary';

const base = {queen_status: 'PRESENT' as const, frame_count: 8, brood_score: 8, pest_flags: [], honey_kg_harvested: 0, notes: null};

test('healthy hive has no alert', () => {
  const s = ruleBasedSummary(base);
  expect(s).toContain('Queen present');
  expect(s).toContain('Brood strong');
  expect(s).not.toContain('ALERT');
});
test('absent queen raises alert', () => {
  expect(ruleBasedSummary({...base, queen_status: 'ABSENT'})).toContain('ALERT');
});
test('pests and harvest are reported', () => {
  const s = ruleBasedSummary({...base, pest_flags: ['VARROA'], honey_kg_harvested: 2.5});
  expect(s).toContain('VARROA');
  expect(s).toContain('2.5 kg');
});
