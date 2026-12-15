import React, {useCallback, useEffect, useState} from 'react';
import {Text} from 'react-native';
import {Badge, Btn, Card, Mute, Screen} from './ui';
import * as repo from '../db/repo';
import {syncNow} from '../services/sync';
import type {OutboxRow} from '../db/types';

export function QueueScreen({back, tick}: {back: () => void; tick: number}) {
  const [rows, setRows] = useState<OutboxRow[]>([]);
  const load = useCallback(async () => setRows(await repo.listOutbox()), []);
  useEffect(() => { load(); }, [load, tick]);
  return (
    <Screen title="Sync queue" onBack={back}>
      <Btn title="Retry failed + sync now" onPress={async () => { await repo.resetFailed(); await syncNow(); load(); }} />
      {rows.map(r => (
        <Card key={r.client_tx_id}>
          <Badge state={r.sync_state} />
          <Text style={{fontWeight: '600'}}>{r.op} {r.entity}</Text>
          <Mute>tx {r.client_tx_id.slice(0, 8)} · base v{r.base_version} · attempts {r.attempts}</Mute>
          {r.last_error ? <Mute>{r.last_error}</Mute> : null}
        </Card>
      ))}
    </Screen>
  );
}
