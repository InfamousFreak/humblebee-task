import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Text} from 'react-native';
import {Btn, Card, Field, H, Mute, Screen, notify} from './ui';
import * as repo from '../db/repo';
import type {Hive} from '../db/types';

export function ApiaryScreen({id, title, go, back}: {id: string; title: string; go: (r: any) => void; back: () => void}) {
  const [hives, setHives] = useState<Hive[]>([]);
  const [label, setLabel] = useState('');
  const [name, setName] = useState(title);
  const [shown, setShown] = useState(title);
  const load = useCallback(async () => setHives(await repo.listHives(id)), [id]);
  useEffect(() => { load(); }, [load]);
  const add = async () => {
    if (!label.trim()) return notify('Type a hive label first');
    await repo.createHive(id, {label: label.trim(), queen_status: 'UNKNOWN', frame_count: 0, brood_score: 0, pest_flags: [], honey_kg: 0});
    notify(`Hive "${label.trim()}" added`);
    setLabel(''); load();
  };
  const remove = () => Alert.alert('Delete apiary?', `${title} will be removed.`, [
    {text: 'Cancel', style: 'cancel'},
    {text: 'Delete', style: 'destructive', onPress: async () => { await repo.deleteApiary(id); notify(`${title} deleted`); back(); }},
  ]);
  const rename = async () => {
    const next = name.trim();
    if (!next) return notify('Type a name first');
    if (next === shown) return notify('Name is unchanged');
    await repo.renameApiary(id, next);
    setShown(next); notify('Apiary renamed');
  };
  return (
    <Screen title={shown} onBack={back}>
      <H>Hives ({hives.length})</H>
      {hives.map(h => (
        <Card key={h.id} onPress={() => go({name: 'hive', id: h.id, apiaryId: id})}>
          <Text style={{fontWeight: '600'}}>{h.label}</Text>
          <Mute>queen {h.queen_status} · {h.frame_count} frames · brood {h.brood_score}/10 · {h.honey_kg} kg · v{h.version}</Mute>
        </Card>
      ))}
      <Field label="New hive label" value={label} onChangeText={setLabel} placeholder="Hive #14" />
      <Btn title="Add hive" onPress={add} />
      <H>Apiary</H>
      <Field label="Apiary name" value={name} onChangeText={setName} />
      <Btn kind="ghost" title="Rename apiary" onPress={rename} />
      {hives.length === 0 ? <Btn kind="ghost" title="Delete apiary" onPress={remove} /> : null}
    </Screen>
  );
}
