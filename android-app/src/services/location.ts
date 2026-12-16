import {PermissionsAndroid, Platform} from 'react-native';
import Geolocation from '@react-native-community/geolocation';
import {CONFIG} from '../config';

export interface Fix {lat: number; lng: number; accuracy: number}

async function ensurePermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
  return r === PermissionsAndroid.RESULTS.GRANTED;
}

/**
 * One-shot fix on explicit user action. No watchPosition => no continuous polling, so the
 * GPS hardware is released as soon as the callback fires. Resolves null on timeout/denial
 * so an offline inspection is never blocked by a poor fix.
 */
export async function captureFix(timeoutMs: number = CONFIG.GPS_TIMEOUT_MS): Promise<Fix | null> {
  if (!(await ensurePermission())) return null;
  const attempt = (enableHighAccuracy: boolean, timeout: number) => new Promise<Fix | null>(resolve => {
    Geolocation.getCurrentPosition(
      p => resolve({lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy}),
      () => resolve(null),
      {enableHighAccuracy, timeout, maximumAge: CONFIG.GPS_MAX_AGE_MS},
    );
  });
  // Satellite GPS rarely locks indoors, so fall back to a coarser network fix. Accuracy is recorded with the fix.
  return (await attempt(true, timeoutMs)) ?? attempt(false, timeoutMs);
}
