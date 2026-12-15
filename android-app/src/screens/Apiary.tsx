import React, {useCallback, useEffect, useState} from 'react';
import {Text} from 'react-native';
import {Btn, Card, Field, H, Mute, Screen} from './ui';
import * as repo from '../db/repo';
import type {Hive} from '../db/types';

export function ApiaryScreen({id, title, go, back}: {id: string; title: string; go: (r: any) => void; back: () => void}) {
  const [hives, setHives] = useState<Hive[]>([]);
  const [label, setLabel] = useState('');
  const load = useCallback(async () => setHives(await repo.listHives(id)), [id]);
  useEffect(() => { load(); }, [load]);
  const add = async () => {
    if (!label.trim()) return;
    await repo.createHive(id, {label: label.trim(), queen_status: 'UNKNOWN', frame_count: 0, brood_score: 0, pest_flags: [], honey_kg: 0});
    setLabel(''); load();
  };
  return (
    <Screen title={title} onBack={back}>
      <H>Hives ({hives.length})</H>
      {hives.map(h => (
        <Card key={h.id} onPress={() => go({name: 'hive', id: h.id, apiaryId: id})}>
          <Text style={{fontWeight: '600'}}>{h.label}</Text>
          <Mute>queen {h.queen_status} · {h.frame_count} frames · brood {h.brood_score}/10 · {h.honey_kg} kg · v{h.version}</Mute>
        </Card>
      ))}
      <Field label="New hive label" value={label} onChangeText={setLabel} placeholder="Hive #14" />
      <Btn title="Add hive" onPress={add} />
    </Screen>
  );
}
