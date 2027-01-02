#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const db = join(import.meta.dirname, 'night-trains', 'db');
function write(section, file, value) {
  mkdirSync(join(db, section), { recursive: true });
  writeFileSync(join(db, section, file + '.json'), JSON.stringify(value) + '\n');
}

write('film', 'meta', { v: 1, title: 'Night trains' });
write('film', 'script', { code: 'window.CUT = kit.stills({ duration: 14 });' });
const logo = '<svg viewBox="0 0 102 66" xmlns="http://www.w3.org/2000/svg"><path d="M0 12H48L77 54H102 M0 54H22L51 12H102" fill="none" stroke="currentColor" stroke-width="12"/></svg>';
const table = `<div class="app-side">
  <b>Rail desk</b>
  <div class="app-nav is-on"><i class="app-ico"></i>Platform 6</div>
  <div class="app-nav"><i class="app-ico"></i>Departures</div>
</div>
<div class="app-main">
  <div class="app-header"><b class="tx-view" data-text="station"></b><span class="tx-range">22:00</span></div>
  <div class="app-kpis">
    <div class="app-kpi"><p class="tx-kpilabel">Train</p><b class="tx-kpi">N16</b></div>
    <div class="app-kpi"><p class="tx-kpilabel">Boarding</p><b class="tx-kpi">22:15</b></div>
  </div>
  <div class="app-card"><b class="tx-charttitle">Seats booked</b>
    <div class="app-chart"><svg class="ch-svg" viewBox="0 0 600 180"><path class="ch-band" d="M0 160L132 92L202 127L366 52L429 72L600 14L600 180L429 180L322 180L202 180L132 180L0 180Z"/><path class="ch-line" d="M0 160L132 92L202 127L366 52L429 72L600 14"/></svg></div>
  </div>
  <div class="app-alert" data-pop><strong class="tx-alert" data-text="notice"></strong></div>
</div>`;
write('modules', 'line.html', { kind: 'html', text: logo });
write('modules', 'board.html', { kind: 'html', text: table });
const look = {
  v: 1, look: 'midnight', palette: 'aurora', logo: 'line.html',
  frames: [
    { id: 'ticket', layout: 'title', text: { kicker: 'N16 / overnight service', head: 'Night *trains*', sub: 'A field guide to the sleeper.' } },
    { id: 'depart', layout: 'statement', text: { head: 'Leave after *dinner.*\nArrive before breakfast.' } },
    { id: 'pack', layout: 'points', text: { kicker: 'On board', head: 'For the night', item1: 'A book', note1: 'A story for lights out', item2: 'Water', note2: 'A refillable bottle', item3: 'An eye mask', note3: 'For the early light', item4: 'A charger', note4: 'By the lower bunk' } },
    { id: 'time', layout: 'stat', text: { value: '8 h', label: 'Between stations', note: 'Wake to the sound of the coast.' } },
    { id: 'gate', layout: 'screen', body: 'board.html', text: { head: 'Find your *platform*', address: 'N16 / departures', station: 'North station', notice: 'Boarding at gate 6' } },
    { id: 'note', layout: 'quote', text: { quote: 'The easiest way to travel is to *sleep* through it.', name: 'Platform notes', role: 'Issue 16' } },
    { id: 'arrive', layout: 'end', text: { wordmark: 'Rail desk', head: 'First light.', cta: 'Plan the journey', url: 'rail.example' } },
  ],
};
write('modules', 'look.json', { kind: 'json', text: JSON.stringify(look, null, 2) + '\n' });
