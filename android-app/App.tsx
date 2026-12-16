import React, {useCallback, useEffect, useState} from 'react';
import {BackHandler, StatusBar, Text, View} from 'react-native';
import {initDb} from './src/db';
import {startSyncTriggers} from './src/services/background';
import {Home} from './src/screens/Home';
import {ApiaryScreen} from './src/screens/Apiary';
import {HiveScreen} from './src/screens/HiveScreen';
import {InspectionScreen} from './src/screens/Inspection';
import {MovementScreen} from './src/screens/Movement';
import {QueueScreen} from './src/screens/Queue';

type Route = {name: string; [k: string]: any};

export default function App() {
  const [ready, setReady] = useState(false);
  const [stack, setStack] = useState<Route[]>([{name: 'home'}]);
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick(t => t + 1), []);
  const go = useCallback((r: Route) => setStack(s => [...s, r]), []);
  const back = useCallback(() => setStack(s => (s.length > 1 ? s.slice(0, -1) : s)), []);

  useEffect(() => {
    let stop: (() => void) | undefined;
    initDb().then(async () => { setReady(true); stop = await startSyncTriggers(bump); });
    return () => stop?.();
  }, [bump]);
  useEffect(() => {
    const h = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stack.length > 1) { back(); return true; }
      return false;
    });
    return () => h.remove();
  }, [stack, back]);

  if (!ready) return <View style={{flex: 1, justifyContent: 'center', alignItems: 'center'}}><Text>Opening database…</Text></View>;
  const r = stack[stack.length - 1];
  return (
    <>
      <StatusBar barStyle="dark-content" />
      {r.name === 'home' && <Home go={go} tick={tick} />}
      {r.name === 'apiary' && <ApiaryScreen id={r.id} title={r.title} go={go} back={back} />}
      {r.name === 'hive' && <HiveScreen id={r.id} go={go} back={back} tick={tick} />}
      {r.name === 'inspect' && <InspectionScreen hiveId={r.hiveId} apiaryId={r.apiaryId} inspectionId={r.inspectionId} back={back} onSaved={bump} />}
      {r.name === 'move' && <MovementScreen back={back} onSaved={bump} />}
      {r.name === 'queue' && <QueueScreen back={back} tick={tick} />}
    </>
  );
}
