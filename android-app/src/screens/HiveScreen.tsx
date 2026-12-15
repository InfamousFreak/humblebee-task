import React, {useCallback, useEffect, useState} from 'react';
import {Text} from 'react-native';
import {Btn, Card, Chip, Field, H, Mute, Row, Screen, Badge} from './ui';
import * as repo from '../db/repo';
import {PEST_OPTIONS, type Hive, type Inspection, type QueenStatus} from '../db/types';

const QUEENS: QueenStatus[] = ['PRESENT', 'ABSENT', 'VIRGIN', 'SWARMED', 'UNKNOWN'];

export function HiveScreen({id, go, back, tick}: {id: string; go: (r: any) => void; back: () => void; tick: number}) {
  const [hive, setHive] = useState<Hive | null>(null);
  const [insp, setInsp] = useState<Inspection[]>([]);
  const [f, setF] = useState({frame_count: '0', brood_score: '0', honey_kg: '0'});

  const load = useCallback(async () => {
    const h = await repo.getHive(id);
    setHive(h);
    if (h) setF({frame_count: String(h.frame_count), brood_score: String(h.brood_score), honey_kg: String(h.honey_kg)});
    setInsp(await repo.listInspections(id));
  }, [id]);
  useEffect(() => { load(); }, [load, tick]);
  if (!hive) return null;

  const save = async (patch: Parameters<typeof repo.updateHive>[1]) => { await repo.updateHive(id, patch); load(); };
  const togglePest = (p: string) => save({pest_flags: hive.pest_flags.includes(p) ?
    hive.pest_flags.filter(x => x !== p) : [...hive.pest_flags, p]});

  return (
    <Screen title={hive.label} onBack={back}>
      <Mute>server version v{hive.version}</Mute>
      <H>Queen</H>
      <Row>{QUEENS.map(q => <Chip key={q} label={q} on={hive.queen_status === q} onPress={() => save({queen_status: q})} />)}</Row>
      <Field label="Frames" keyboardType="numeric" value={f.frame_count} onChangeText={v => setF({...f, frame_count: v})} />
      <Field label="Brood score (0-10)" keyboardType="numeric" value={f.brood_score} onChangeText={v => setF({...f, brood_score: v})} />
      <Field label="Honey (kg)" keyboardType="decimal-pad" value={f.honey_kg} onChangeText={v => setF({...f, honey_kg: v})} />
      <Btn title="Save changes" onPress={() => save({
        frame_count: Math.max(0, parseInt(f.frame_count, 10) || 0),
        brood_score: Math.min(10, Math.max(0, parseInt(f.brood_score, 10) || 0)),
        honey_kg: Math.max(0, parseFloat(f.honey_kg) || 0)})} />
      <H>Pests</H>
      <Row>{PEST_OPTIONS.map(p => <Chip key={p} label={p} on={hive.pest_flags.includes(p)} onPress={() => togglePest(p)} />)}</Row>
      <Btn title="New inspection" onPress={() => go({name: 'inspect', hiveId: id, apiaryId: hive.apiary_id})} />
      <H>Inspections</H>
      {insp.map(i => (
        <Card key={i.id}>
          <Badge state={i.sync_state} />
          <Mute>{new Date(i.captured_at).toLocaleString()}</Mute>
          <Text style={{marginTop: 4}}>{i.summary_local}</Text>
          {i.brief_server ? <Text style={{marginTop: 6, color: '#166534'}}>Server brief: {i.brief_server}</Text> : null}
        </Card>
      ))}
    </Screen>
  );
}
