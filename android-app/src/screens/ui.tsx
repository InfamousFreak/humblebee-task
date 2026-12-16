import React from 'react';
import {Pressable, StyleSheet, ToastAndroid, Text, TextInput, View, ScrollView, type TextInputProps} from 'react-native';
import type {DroneRef, SyncState} from '../db/types';

export const C = {bg: '#fffbeb', card: '#fff', ink: '#1c1917', mute: '#78716c', amber: '#d97706', line: '#e7e5e4',
  ok: '#16a34a', bad: '#dc2626', warn: '#ea580c'};

/** Short native message confirming what just happened. */
export const notify = (message: string) => ToastAndroid.show(message, ToastAndroid.SHORT);
/** Darkens whatever is being touched, so a tap is always visible. */
const PRESSED = {filter: [{brightness: 0.8}]};

export const Btn = ({title, onPress, kind = 'primary', disabled}: {title: string; onPress: () => void;
  kind?: 'primary' | 'ghost' | 'danger'; disabled?: boolean}) => (
  <Pressable onPress={onPress} disabled={disabled} android_disableSound={false} style={({pressed}) => [s.btn, kind === 'ghost' && s.ghost,
    kind === 'danger' && {backgroundColor: C.bad}, disabled && {opacity: 0.5}, pressed && PRESSED,
    pressed && kind === 'ghost' && {backgroundColor: '#fde68a'}]}>
    <Text style={[s.btnT, kind === 'ghost' && {color: C.amber}]}>{title}</Text>
  </Pressable>
);
export const Field = ({label, ...p}: {label: string} & TextInputProps) => (
  <View style={{marginBottom: 10}}>
    <Text style={s.lbl}>{label}</Text>
    <TextInput {...p} placeholderTextColor="#a8a29e" style={[s.in, p.multiline && {height: 80, textAlignVertical: 'top'}]} />
  </View>
);
export interface DroneForm {mission_id: string; altitude_m: string; gsd_cm: string; ortho_url: string}
export const droneForm = (d?: DroneRef | null): DroneForm => ({mission_id: d?.mission_id ?? '',
  altitude_m: d?.altitude_m ? String(d.altitude_m) : '', gsd_cm: d?.gsd_cm ? String(d.gsd_cm) : '', ortho_url: d?.ortho_url ?? ''});
/** Returns null when no mission was entered; blank or non-positive numbers are left out. */
export const toDroneRef = (f: DroneForm): DroneRef | null => (f.mission_id.trim() ? {mission_id: f.mission_id.trim(),
  altitude_m: parseFloat(f.altitude_m) > 0 ? parseFloat(f.altitude_m) : undefined,
  gsd_cm: parseFloat(f.gsd_cm) > 0 ? parseFloat(f.gsd_cm) : undefined, ortho_url: f.ortho_url.trim() || undefined} : null);
export const DroneFields = ({value, onChange}: {value: DroneForm; onChange: (v: DroneForm) => void}) => (
  <View>
    <Field label="Drone mission ID (optional)" value={value.mission_id} onChangeText={v => onChange({...value, mission_id: v})} />
    {value.mission_id ? <>
      <Field label="Flight altitude (m)" keyboardType="decimal-pad" value={value.altitude_m} onChangeText={v => onChange({...value, altitude_m: v})} />
      <Field label="Ground resolution, GSD (cm/pixel)" keyboardType="decimal-pad" value={value.gsd_cm} onChangeText={v => onChange({...value, gsd_cm: v})} />
      <Field label="Orthomosaic link or file reference" autoCapitalize="none" value={value.ortho_url} onChangeText={v => onChange({...value, ortho_url: v})} />
    </> : null}
  </View>
);
export const Card = ({children, onPress}: {children: React.ReactNode; onPress?: () => void}) => (
  <Pressable onPress={onPress} style={({pressed}) => [s.card, pressed && !!onPress && {backgroundColor: '#f5f5f4'}]}>{children}</Pressable>
);
export const Screen = ({title, onBack, children}: {title: string; onBack?: () => void; children: React.ReactNode}) => (
  <View style={{flex: 1, backgroundColor: C.bg}}>
    <View style={s.bar}>
      {onBack ? <Pressable onPress={onBack} hitSlop={12} style={({pressed}) => pressed && {opacity: 0.4}}><Text style={s.back}>{'‹ Back'}</Text></Pressable> : null}
      <Text style={s.title}>{title}</Text>
    </View>
    <ScrollView contentContainerStyle={{padding: 14, paddingBottom: 40}} keyboardShouldPersistTaps="handled">{children}</ScrollView>
  </View>
);
const stateColor: Record<SyncState, string> = {PENDING: C.warn, UPLOADING_MEDIA: C.amber, SYNCED: C.ok, CONFLICT: C.bad, FAILED: C.bad};
export const Badge = ({state}: {state: SyncState}) => (
  <Text style={[s.badge, {backgroundColor: stateColor[state]}]}>{state}</Text>
);
export const Chip = ({label, on, onPress}: {label: string; on: boolean; onPress: () => void}) => (
  <Pressable onPress={onPress} style={({pressed}) => [s.chip, on && {backgroundColor: C.amber, borderColor: C.amber}, pressed && PRESSED]}>
    <Text style={{color: on ? '#fff' : C.ink, fontSize: 13}}>{label}</Text>
  </Pressable>
);
export const Row = ({children}: {children: React.ReactNode}) => <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10}}>{children}</View>;
export const H = ({children}: {children: React.ReactNode}) => <Text style={s.h}>{children}</Text>;
export const Mute = ({children}: {children: React.ReactNode}) => <Text style={{color: C.mute, fontSize: 12}}>{children}</Text>;

export const s = StyleSheet.create({
  btn: {backgroundColor: C.amber, borderRadius: 10, paddingVertical: 11, paddingHorizontal: 16, alignItems: 'center', marginVertical: 4},
  ghost: {backgroundColor: 'transparent', borderWidth: 1, borderColor: C.amber},
  btnT: {color: '#fff', fontWeight: '600'},
  lbl: {fontSize: 12, color: C.mute, marginBottom: 3},
  in: {backgroundColor: '#fff', borderWidth: 1, borderColor: C.line, borderRadius: 8, padding: 10, color: C.ink},
  card: {backgroundColor: C.card, borderRadius: 12, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: C.line},
  bar: {paddingTop: 36, paddingBottom: 10, paddingHorizontal: 14, backgroundColor: '#fef3c7', borderBottomWidth: 1, borderColor: C.line},
  title: {fontSize: 20, fontWeight: '700', color: C.ink}, back: {color: C.amber, marginBottom: 4},
  badge: {color: '#fff', fontSize: 10, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, alignSelf: 'flex-start', overflow: 'hidden'},
  chip: {borderWidth: 1, borderColor: C.line, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#fff'},
  h: {fontSize: 15, fontWeight: '700', color: C.ink, marginVertical: 8},
});
