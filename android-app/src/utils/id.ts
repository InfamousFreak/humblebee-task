import 'react-native-get-random-values';
import {v4 as uuidv4} from 'uuid';
export const newId = (): string => uuidv4();
export const nowIso = (): string => new Date().toISOString(); // always UTC, never local
