import {AppState} from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import BackgroundFetch from 'react-native-background-fetch';
import {initDb} from '../db';
import {syncNow} from './sync';

/** Headless task: runs even if the app was swiped away / after reboot (WorkManager-backed, battery-friendly). */
export async function headlessSync(taskId: string) {
  try { await initDb(); await syncNow(); } finally { BackgroundFetch.finish(taskId); }
}

export async function startSyncTriggers(onDone: () => void) {
  // Foreground triggers: only on connectivity regained or app resume - no timers, no polling.
  let wasOnline = false;
  const unsubNet = NetInfo.addEventListener(s => {
    const online = !!s.isConnected && s.isInternetReachable !== false;
    if (online && !wasOnline) syncNow().then(onDone).catch(() => {});
    wasOnline = online;
  });
  const sub = AppState.addEventListener('change', st => {
    if (st === 'active') syncNow().then(onDone).catch(() => {});
  });
  // Batched background sync (>=15 min, network required, survives reboot).
  await BackgroundFetch.configure({
    minimumFetchInterval: 15, stopOnTerminate: false, startOnBoot: true, enableHeadless: true,
    requiredNetworkType: BackgroundFetch.NETWORK_TYPE_ANY, requiresBatteryNotLow: true,
  }, async id => { await initDb(); await syncNow(); onDone(); BackgroundFetch.finish(id); },
  id => BackgroundFetch.finish(id));
  return () => { unsubNet(); sub.remove(); };
}
