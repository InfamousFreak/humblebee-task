import React, {useEffect, useState} from 'react';
import {Alert, Text} from 'react-native';
import {Btn, Chip, Field, H, Mute, Row, Screen, notify, DroneFields, droneForm, toDroneRef} from './ui';
import {PhotoPicker} from './PhotoPicker';
import * as repo from '../db/repo';
import {captureFix} from '../services/location';
import {discardPhoto, type StagedPhoto} from '../services/media';
import {nowIso} from '../utils/id';
import type {Hive} from '../db/types';

export function MovementScreen({back, onSaved}: {back: () => void; onSaved: () => void}) {
  const [apiaries, setApiaries] = useState<any[]>([]);
  const [src, setSrc] = useState<string | null>(null);
  const [dst, setDst] = useState<string | null>(null);
  const [hives, setHives] = useState<Hive[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [arrived, setArrived] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [notes, setNotes] = useState('');
  const [drone, setDrone] = useState(droneForm());
  const [photos, setPhotos] = useState<StagedPhoto[]>([]);
  const [dep, setDep] = useState<{lat: number; lng: number; at: string} | null>(null);
  const [arr, setArr] = useState<{lat: number; lng: number; at: string} | null>(null);

  useEffect(() => { repo.listApiaries().then(setApiaries); }, []);
  useEffect(() => { if (src) repo.listHives(src).then(h => { setHives(h); setSel(h.map(x => x.id)); }); }, [src]);

  const mark = async (kind: 'dep' | 'arr') => {
    const fix = await captureFix();
    const v = {lat: fix?.lat ?? NaN, lng: fix?.lng ?? NaN, at: nowIso()};
    if (!fix) Alert.alert('No GPS fix', 'Timestamp recorded without coordinates.');
    (kind === 'dep' ? setDep : setArr)(v);
  };
  const num = (v?: number) => (v == null || Number.isNaN(v) ? null : v);

  const save = async () => {
    if (!src || !dst || src === dst || !sel.length) return Alert.alert('Pick different source/target and at least one hive');
    const arrivedN = arrived === '' ? sel.length : parseInt(arrived, 10) || 0;
    await repo.saveMovement({
      source_apiary_id: src, target_apiary_id: dst, hive_ids: sel, expected_count: sel.length, arrived_count: arrivedN,
      dep_lat: num(dep?.lat), dep_lng: num(dep?.lng), dep_at: dep?.at ?? nowIso(),
      arr_lat: num(arr?.lat), arr_lng: num(arr?.lng), arr_at: arr?.at ?? null,
      transit_notes: notes || null, vehicle: vehicle || null, drone_ref: toDroneRef(drone)}, photos);
    notify(`${sel.length} hive(s) moved`);
    onSaved(); back();
  };

  return (
    <Screen title="Move hives" onBack={() => { photos.forEach(discardPhoto); back(); }}>
      <H>From</H>
      <Row>{apiaries.map(a => <Chip key={a.id} label={a.name} on={src === a.id} onPress={() => setSrc(a.id)} />)}</Row>
      <H>To</H>
      <Row>{apiaries.filter(a => a.id !== src).map(a => <Chip key={a.id} label={a.name} on={dst === a.id} onPress={() => setDst(a.id)} />)}</Row>
      {src ? <>
        <H>Hives ({sel.length}/{hives.length})</H>
        <Row>
          <Chip label="All" on={sel.length === hives.length} onPress={() => setSel(hives.map(h => h.id))} />
          {hives.map(h => <Chip key={h.id} label={h.label} on={sel.includes(h.id)}
            onPress={() => setSel(sel.includes(h.id) ? sel.filter(x => x !== h.id) : [...sel, h.id])} />)}
        </Row></> : null}
      <Btn kind="ghost" title={dep ? `Departed ${dep.at.slice(11, 19)}Z` : 'Mark departure (GPS + time)'} onPress={() => mark('dep')} />
      <Btn kind="ghost" title={arr ? `Arrived ${arr.at.slice(11, 19)}Z` : 'Mark arrival (GPS + time)'} onPress={() => mark('arr')} />
      <Field label={`Hives counted on arrival (expected ${sel.length})`} keyboardType="numeric" value={arrived} onChangeText={setArrived} />
      {arrived !== '' && parseInt(arrived, 10) !== sel.length ?
        <Text style={{color: '#dc2626', marginBottom: 8}}>Count mismatch: {sel.length - (parseInt(arrived, 10) || 0)} hive(s) unaccounted</Text> : null}
      <Field label="Vehicle" value={vehicle} onChangeText={setVehicle} />
      <Field label="Transit notes" multiline value={notes} onChangeText={setNotes} />
      <DroneFields value={drone} onChange={setDrone} />
      <H>Photos</H>
      <PhotoPicker photos={photos} onChange={setPhotos} />
      <Mute>Hives move locally right away; the server reconciles on sync.</Mute>
      <Btn title="Save movement" onPress={save} />
    </Screen>
  );
}
