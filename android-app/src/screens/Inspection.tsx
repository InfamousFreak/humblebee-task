import React, {useEffect, useState} from 'react';
import {Alert} from 'react-native';
import {Btn, Chip, Field, H, Row, Screen, notify, DroneFields, droneForm, toDroneRef} from './ui';
import {PhotoPicker} from './PhotoPicker';
import * as repo from '../db/repo';
import {captureFix} from '../services/location';
import {ruleBasedSummary} from '../services/summary';
import {discardPhoto, type StagedPhoto} from '../services/media';
import {nowIso} from '../utils/id';
import {PEST_OPTIONS, type QueenStatus} from '../db/types';

const QUEENS: QueenStatus[] = ['PRESENT', 'ABSENT', 'VIRGIN', 'SWARMED', 'UNKNOWN'];

export function InspectionScreen({hiveId, apiaryId, inspectionId, back, onSaved}: {hiveId: string; apiaryId: string; inspectionId?: string;
  back: () => void; onSaved: () => void}) {
  const [queen, setQueen] = useState<QueenStatus>('PRESENT');
  const [frames, setFrames] = useState('8');
  const [brood, setBrood] = useState('6');
  const [harvest, setHarvest] = useState('0');
  const [notes, setNotes] = useState('');
  const [pests, setPests] = useState<string[]>([]);
  const [drone, setDrone] = useState(droneForm());
  const [photos, setPhotos] = useState<StagedPhoto[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!inspectionId) return;
    repo.getInspection(inspectionId).then(i => {
      if (!i) return;
      setQueen(i.queen_status ?? 'UNKNOWN'); setFrames(String(i.frame_count ?? 0)); setBrood(String(i.brood_score ?? 0));
      setHarvest(String(i.honey_kg_harvested)); setNotes(i.notes ?? ''); setPests(i.pest_flags); setDrone(droneForm(i.drone_ref));
    });
  }, [inspectionId]);

  const save = async () => {
    setSaving(true);
    try {
      const base = {queen_status: queen, frame_count: Math.max(0, parseInt(frames, 10) || 0),
        brood_score: Math.min(10, Math.max(0, parseInt(brood, 10) || 0)),
        pest_flags: pests, honey_kg_harvested: Math.max(0, parseFloat(harvest) || 0), notes: notes || null};
      if (inspectionId) {
        await repo.updateInspection(inspectionId, {...base, drone_ref: toDroneRef(drone)}, ruleBasedSummary(base));
        notify('Changes saved');
      } else {
        const fix = await captureFix(); // single fix; GPS released right after
        const hive = await repo.getHive(hiveId);
        await repo.saveInspection({
          ...base, hive_id: hiveId, apiary_id: apiaryId, lat: fix?.lat ?? null, lng: fix?.lng ?? null,
          gps_accuracy: fix?.accuracy ?? null, captured_at: nowIso(), drone_ref: toDroneRef(drone),
          summary_local: ruleBasedSummary(base), base_version: hive?.version ?? 0,
        }, photos);
        notify(fix ? 'Inspection saved' : 'Inspection saved without GPS');
      }
      onSaved(); back();
    } catch (e: any) {
      Alert.alert('Could not save', String(e?.message ?? e));
    } finally { setSaving(false); }
  };

  return (
    <Screen title={inspectionId ? 'Edit inspection' : 'New inspection'} onBack={() => { photos.forEach(discardPhoto); back(); }}>
      <H>Queen</H>
      <Row>{QUEENS.map(q => <Chip key={q} label={q} on={queen === q} onPress={() => setQueen(q)} />)}</Row>
      <Field label="Frames" keyboardType="numeric" value={frames} onChangeText={setFrames} />
      <Field label="Brood score (0-10)" keyboardType="numeric" value={brood} onChangeText={setBrood} />
      <Field label="Honey harvested this visit (kg)" keyboardType="decimal-pad" value={harvest} onChangeText={setHarvest} />
      <H>Pests</H>
      <Row>{PEST_OPTIONS.map(p => <Chip key={p} label={p} on={pests.includes(p)}
        onPress={() => setPests(pests.includes(p) ? pests.filter(x => x !== p) : [...pests, p])} />)}</Row>
      <Field label="Notes" multiline value={notes} onChangeText={setNotes} />
      <DroneFields value={drone} onChange={setDrone} />
      {inspectionId ? null : <>
        <H>Photos</H>
        <PhotoPicker photos={photos} onChange={setPhotos} />
      </>}
      <Btn title={saving ? 'Saving…' : inspectionId ? 'Save changes (offline-safe)' : 'Save inspection (offline-safe)'} onPress={save} disabled={saving} />
    </Screen>
  );
}
