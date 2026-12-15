import React from 'react';
import {Image, View, Pressable, Text} from 'react-native';
import {Btn, Mute} from './ui';
import {takePhoto, discardPhoto, type StagedPhoto} from '../services/media';
import {CONFIG} from '../config';

export function PhotoPicker({photos, onChange}: {photos: StagedPhoto[]; onChange: (p: StagedPhoto[]) => void}) {
  const add = async () => {
    if (photos.length >= CONFIG.MAX_PHOTOS) return;
    const p = await takePhoto();
    if (p) onChange([...photos, p]);
  };
  return (
    <View>
      <View style={{flexDirection: 'row', gap: 8, marginBottom: 6}}>
        {photos.map(p => (
          <Pressable key={p.id} onPress={() => { discardPhoto(p); onChange(photos.filter(x => x.id !== p.id)); }}>
            <Image source={{uri: `file://${p.local_path}`}} style={{width: 80, height: 80, borderRadius: 8}} />
            <Text style={{position: 'absolute', right: 4, top: 2, color: '#fff'}}>✕</Text>
          </Pressable>
        ))}
      </View>
      <Mute>{photos.length}/{CONFIG.MAX_PHOTOS} photos · {Math.round(photos.reduce((a, p) => a + p.size, 0) / 1024)} KB</Mute>
      <Btn kind="ghost" title="Take photo" onPress={add} disabled={photos.length >= CONFIG.MAX_PHOTOS} />
    </View>
  );
}
