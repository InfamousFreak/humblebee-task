import {PermissionsAndroid, Platform} from 'react-native';
import RNFS from 'react-native-fs';
import {launchCamera, launchImageLibrary} from 'react-native-image-picker';
import ImageResizer from '@bam.tech/react-native-image-resizer';
import {CONFIG} from '../config';
import {newId} from '../utils/id';

export interface StagedPhoto {id: string; local_path: string; mime: string; size: number}

const MEDIA_DIR = `${RNFS.DocumentDirectoryPath}/media`;

async function ensureCamera(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
  return r === PermissionsAndroid.RESULTS.GRANTED;
}

/**
 * Capture -> compress -> MOVE into DocumentDirectoryPath (app-private, persistent).
 * The picker/resizer output lives in cache, which Android may purge, so we never keep it.
 */
export async function takePhoto(fromGallery = false): Promise<StagedPhoto | null> {
  if (!fromGallery && !(await ensureCamera())) return null;
  const res = await (fromGallery ? launchImageLibrary : launchCamera)({
    mediaType: 'photo', saveToPhotos: false, quality: 1,
  });
  const asset = res.assets?.[0];
  if (!asset?.uri) return null;

  const resized = await ImageResizer.createResizedImage(
    asset.uri, CONFIG.PHOTO_MAX_DIM, CONFIG.PHOTO_MAX_DIM, 'JPEG', CONFIG.PHOTO_QUALITY, 0);

  await RNFS.mkdir(MEDIA_DIR);
  const id = newId();
  const dest = `${MEDIA_DIR}/${id}.jpg`;
  await RNFS.moveFile(resized.uri.replace('file://', ''), dest);
  // Remove the raw capture from cache immediately; hardware/temp copies are released.
  if (asset.uri.startsWith('file://')) RNFS.unlink(asset.uri.replace('file://', '')).catch(() => {});
  const st = await RNFS.stat(dest);
  return {id, local_path: dest, mime: 'image/jpeg', size: Number(st.size)};
}

export async function discardPhoto(p: StagedPhoto) {
  await RNFS.unlink(p.local_path).catch(() => {});
}
