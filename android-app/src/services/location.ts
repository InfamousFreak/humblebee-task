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
  return new Promise(resolve => {
    Geolocation.getCurrentPosition(
      p => resolve({lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy}),
      () => resolve(null),
      {enableHighAccuracy: true, timeout: timeoutMs, maximumAge: CONFIG.GPS_MAX_AGE_MS},
    );
  });
}
