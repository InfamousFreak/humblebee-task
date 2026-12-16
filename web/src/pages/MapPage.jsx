import {useState} from 'react';
import {MapContainer, TileLayer, CircleMarker, Polygon, Polyline, Tooltip} from 'react-leaflet';
import {useApi, when, short} from '../api.js';
import {Status} from '../ui.jsx';

const ll = ([lng, lat]) => [lat, lng]; // GeoJSON -> Leaflet
const ring = g => g.coordinates[0].map(ll);
const LAYERS = [
  ['apiaries', 'Apiaries', '#8a5a00'],
  ['trails', 'Hive movements', '#1d4ed8'],
  ['crops', 'Sentinel crop polygons', '#3f7d20'],
  ['drones', 'Drone footprints', '#7e22ce'],
];

export default function MapPage() {
  const {data, error, reload} = useApi('/admin/map', '/admin/apiaries');
  const [on, setOn] = useState({apiaries: true, trails: true, crops: true, drones: true});
  if (!data) return <Status error={error} data={data} />;
  const [map, apiaries] = data;
  const names = Object.fromEntries(apiaries.map(a => [a._id, a.name]));
  const points = [
    ...map.apiaries.filter(a => a.location).map(a => ll(a.location.coordinates)),
    ...map.crop_polygons.flatMap(p => ring(p.geometry)),
  ];

  return (
    <section>
      <div className="title">
        <h1>Operations map</h1>
        <button onClick={reload}>Refresh</button>
      </div>
      <fieldset className="layers">
        <legend>Layers</legend>
        {LAYERS.map(([k, label, color]) => (
          <label key={k}>
            <input type="checkbox" checked={on[k]} onChange={e => setOn({...on, [k]: e.target.checked})} />
            <span className="swatch" style={{background: color}} />{label}
          </label>
        ))}
      </fieldset>
      <MapContainer className="map" {...(points.length ? {bounds: points, boundsOptions: {padding: [40, 40]}} : {center: [22.5, 79], zoom: 5})}>
        <TileLayer attribution="&copy; OpenStreetMap contributors" url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
        {on.crops && map.crop_polygons.map(p => (
          <Polygon key={p.id} positions={ring(p.geometry)} pathOptions={{color: '#3f7d20', fillOpacity: 0.25}}>
            <Tooltip sticky>{p.crop} ({p.id})</Tooltip>
          </Polygon>
        ))}
        {on.drones && map.drone_footprints.map(d => (
          <Polygon key={d.id} positions={ring(d.geometry)} pathOptions={{color: '#7e22ce', fillOpacity: 0.05, dashArray: '6 4'}}>
            <Tooltip sticky>Drone {d.id}, {when(d.captured_at)}. Overlaps: {d.overlaps.map(o => o.kind === 'APIARY' ? names[o.id] || short(o.id) : o.id).join(', ') || 'none'}</Tooltip>
          </Polygon>
        ))}
        {on.trails && map.trails.filter(t => t.path.length === 2).map(t => (
          <Polyline key={t.id} positions={t.path.map(ll)} pathOptions={{color: '#1d4ed8', weight: 4}}>
            <Tooltip sticky>{names[t.from]} → {names[t.to]}, {when(t.dep_at)}{t.flags.length ? ` (${t.flags.join(', ')})` : ''}</Tooltip>
          </Polyline>
        ))}
        {on.apiaries && apiaries.filter(a => a.location).map(a => (
          <CircleMarker key={a._id} center={ll(a.location.coordinates)} radius={10} pathOptions={{color: '#5c3b00', fillColor: '#e0a21b', fillOpacity: 1}}>
            <Tooltip>{a.name}: {a.hive_count} hives</Tooltip>
          </CircleMarker>
        ))}
      </MapContainer>
      <table>
        <thead><tr><th>Apiary</th><th className="num">Hives</th><th>Location</th></tr></thead>
        <tbody>
          {apiaries.map(a => (
            <tr key={a._id}>
              <td>{a.name}</td><td className="num">{a.hive_count}</td>
              <td>{a.location ? ll(a.location.coordinates).map(n => n.toFixed(4)).join(', ') : 'No GPS recorded'}</td>
            </tr>
          ))}
          {!apiaries.length && <tr><td colSpan="3">No apiaries yet. They appear after a device syncs.</td></tr>}
        </tbody>
      </table>
    </section>
  );
}
