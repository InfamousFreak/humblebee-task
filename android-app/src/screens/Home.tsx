import React, {useCallback, useEffect, useState} from 'react';
import {Text, View, Alert} from 'react-native';
import {Btn, Card, Field, H, Mute, Screen, notify} from './ui';
import * as repo from '../db/repo';
import {captureFix} from '../services/location';
import {syncNow} from '../services/sync';

export function Home({go, tick}: {go: (r: any) => void; tick: number}) {
  const [apiaries, setApiaries] = useState<any[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setApiaries(await repo.listApiaries());
    setCounts(await repo.outboxCounts());
  }, []);
  useEffect(() => { load(); }, [load, tick]);

  const add = async () => {
    if (adding) return;
    if (!name.trim()) return notify('Type an apiary name first');
    setAdding(true);
    const fix = await captureFix(); // explicit user action -> single GPS fix
    await repo.createApiary(name.trim(), fix?.lat ?? null, fix?.lng ?? null);
    notify(fix ? `${name.trim()} added` : `${name.trim()} added without GPS`);
    setName(''); setAdding(false); load();
  };
  const sync = async () => {
    setBusy(true);
    const r = await syncNow();
    setBusy(false); load();
    Alert.alert('Sync', r.offline ? 'Offline - will retry automatically.' :
      `Synced ${r.synced}, conflicts ${r.conflicts}, failed ${r.failed}`);
  };
  const pending = (counts.PENDING ?? 0) + (counts.UPLOADING_MEDIA ?? 0) + (counts.FAILED ?? 0);

  return (
    <Screen title="Apiary Field">
      <Card onPress={() => go({name: 'queue'})}>
        <Text style={{fontWeight: '700'}}>Sync queue</Text>
        <Mute>{pending} pending · {counts.SYNCED ?? 0} synced · {counts.CONFLICT ?? 0} conflicts</Mute>
      </Card>
      <Btn title={busy ? 'Syncing…' : 'Sync now'} onPress={sync} disabled={busy} />
      <Btn kind="ghost" title="Move hives between apiaries" onPress={() => go({name: 'move'})} />
      <H>Apiaries</H>
      {apiaries.map(a => (
        <Card key={a.id} onPress={() => go({name: 'apiary', id: a.id, title: a.name})}>
          <Text style={{fontWeight: '600'}}>{a.name}</Text>
          <Mute>{a.hive_count} hives · {a.lat != null ? `${a.lat.toFixed(4)}, ${a.lng.toFixed(4)}` : 'no GPS'}</Mute>
        </Card>
      ))}
      <View style={{marginTop: 8}}>
        <Field label="New apiary name" value={name} onChangeText={setName} placeholder="e.g. Mustard Field North" />
        <Btn title={adding ? 'Getting location…' : 'Add apiary (captures GPS)'} onPress={add} disabled={adding} />
      </View>
    </Screen>
  );
}
