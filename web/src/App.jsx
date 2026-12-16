import {useEffect, useState} from 'react';
import MapPage from './pages/MapPage.jsx';
import Conflicts from './pages/Conflicts.jsx';
import Audit from './pages/Audit.jsx';
import Brief from './pages/Brief.jsx';

const PAGES = {
  map: {label: 'Operations map', el: MapPage},
  conflicts: {label: 'Conflicts', el: Conflicts},
  audit: {label: 'Audit and harvest', el: Audit},
  brief: {label: 'Shift brief', el: Brief},
};
const current = () => (PAGES[location.hash.slice(2)] ? location.hash.slice(2) : 'map');

export default function App() {
  const [page, setPage] = useState(current);
  useEffect(() => {
    const onHash = () => setPage(current());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const Page = PAGES[page].el;
  return (
    <div className="shell">
      <header>
        <strong>Apiary Operations</strong>
        <nav aria-label="Sections">
          {Object.entries(PAGES).map(([k, p]) => (
            <a key={k} href={`#/${k}`} aria-current={k === page ? 'page' : undefined}>{p.label}</a>
          ))}
        </nav>
      </header>
      <main><Page /></main>
    </div>
  );
}
