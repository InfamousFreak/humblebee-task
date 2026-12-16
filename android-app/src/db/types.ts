export type SyncState = 'PENDING' | 'UPLOADING_MEDIA' | 'SYNCED' | 'CONFLICT' | 'FAILED';
export type QueenStatus = 'PRESENT' | 'ABSENT' | 'VIRGIN' | 'SWARMED' | 'UNKNOWN';
export const PEST_OPTIONS = ['VARROA', 'SHB', 'WAX_MOTH', 'NOSEMA', 'FOULBROOD'] as const;

export interface Apiary {id: string; name: string; lat: number | null; lng: number | null; version: number; updated_at: string}
export interface Hive {
  id: string; apiary_id: string; label: string; queen_status: QueenStatus; frame_count: number;
  brood_score: number; pest_flags: string[]; honey_kg: number; version: number; updated_at: string;
}
export interface Inspection {
  id: string; hive_id: string; apiary_id: string; notes: string | null; queen_status: QueenStatus | null;
  frame_count: number | null; brood_score: number | null; pest_flags: string[]; honey_kg_harvested: number;
  lat: number | null; lng: number | null; gps_accuracy: number | null; captured_at: string;
  drone_ref: DroneRef | null; summary_local: string | null; brief_server: string | null;
  sync_state: SyncState; base_version: number;
}
export interface DroneRef {mission_id: string; captured_at?: string; altitude_m?: number; gsd_cm?: number; ortho_url?: string}
export interface Movement {
  id: string; source_apiary_id: string; target_apiary_id: string; hive_ids: string[];
  expected_count: number; arrived_count: number;
  dep_lat: number | null; dep_lng: number | null; dep_at: string | null;
  arr_lat: number | null; arr_lng: number | null; arr_at: string | null;
  transit_notes: string | null; vehicle: string | null; drone_ref: DroneRef | null; sync_state: SyncState;
}
export interface MediaItem {
  id: string; parent_type: 'inspection' | 'movement'; parent_id: string; local_path: string; mime: string;
  size: number; sync_state: SyncState; remote_url: string | null; attempts: number; last_error: string | null;
}
export interface OutboxRow {
  client_tx_id: string; op: 'CREATE' | 'UPDATE' | 'DELETE' | 'MOVE_HIVES'; entity: string; entity_id: string;
  base_version: number; payload: any; client_timestamp: string; lat: number | null; lng: number | null;
  sync_state: SyncState; attempts: number; last_error: string | null;
}
