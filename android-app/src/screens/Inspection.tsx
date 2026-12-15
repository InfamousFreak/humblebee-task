import React, {useState} from 'react';
import {Alert} from 'react-native';
import {Btn, Chip, Field, H, Row, Screen} from './ui';
import {PhotoPicker} from './PhotoPicker';
import * as repo from '../db/repo';
import {captureFix} from '../services/location';
import {ruleBasedSummary} from '../services/summary';
import {discardPhoto, type StagedPhoto} from '../services/media';
import {nowIso} from '../utils/id';
import {PEST_OPTIONS, type QueenStatus} from '../db/types';

const QUEENS: QueenStatus[] = ['PRESENT', 'ABSENT', 'VIRGIN', 'SWARMED', 'UNKNOWN'];

export function InspectionScreen({hiveId, apiaryId, back, onSaved}: {hiveId: string; apiaryId: string; back: () => void; onSaved: () => void}) {
  const [queen, setQueen] = useState<QueenStatus>('PRESENT');
  const [frames, setFrames] = useState('8');
  const [brood, setBrood] = useState('6');
  const [harvest, setHarvest] = useState('0');
  const [notes, setNotes] = useState('');
  const [pests, setPests] = useState<string[]>([]);
  const [drone, setDrone] = useState('');
  const [photos, setPhotos] = useState<StagedPhoto[]>([]);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const fix = await captureFix(); // single fix; GPS released right after
      const hive = await repo.getHive(hiveId);
      const base = {queen_status: queen, frame_count: parseInt(frames, 10) || 0, brood_score: parseInt(brood, 10) || 0,
        pest_flags: pests, honey_kg_harvested: Math.max(0, parseFloat(harvest) || 0), notes: notes || null};
      await repo.saveInspection({
        ...base, hive_id: hiveId, apiary_id: apiaryId, lat: fix?.lat ?? null, lng: fix?.lng ?? null,
        gps_accuracy: fix?.accuracy ?? null, captured_at: nowIso(),
        drone_ref: drone ? {mission_id: drone, captured_at: nowIso()} : null,
        summary_local: ruleBasedSummary(base), base_version: hive?.version ?? 0,
      }, photos);
      onSaved(); back();
    } catch (e: any) {
      Alert.alert('Could not save', String(e?.message ?? e));
    } finally { setSaving(false); }
  };

  return (
    <Screen title="New inspection" onBack={() => { photos.forEach(discardPhoto); back(); }}>
      <H>Queen</H>
      <Row>{QUEENS.map(q => <Chip key={q} label={q} on={queen === q} onPress={() => setQueen(q)} />)}</Row>
      <Field label="Frames" keyboardType="numeric" value={frames} onChangeText={setFrames} />
      <Field label="Brood score (0-10)" keyboardType="numeric" value={brood} onChangeText={setBrood} />
      <Field label="Honey harvested this visit (kg)" keyboardType="decimal-pad" value={harvest} onChangeText={setHarvest} />
      <H>Pests</H>
      <Row>{PEST_OPTIONS.map(p => <Chip key={p} label={p} on={pests.includes(p)}
        onPress={() => setPests(pests.includes(p) ? pests.filter(x => x !== p) : [...pests, p])} />)}</Row>
      <Field label="Notes" multiline value={notes} onChangeText={setNotes} />
      <Field label="Drone mission / orthomosaic ref (optional)" value={drone} onChangeText={setDrone} />
      <H>Photos</H>
      <PhotoPicker photos={photos} onChange={setPhotos} />
      <Btn title={saving ? 'Saving…' : 'Save inspection (offline-safe)'} onPress={save} disabled={saving} />
    </Screen>
  );
}
