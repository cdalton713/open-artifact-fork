#!/usr/bin/env node
import { writeBoard } from './write-board.mjs';

const agenda = { id: 'agenda', type: 'text', x: 0, y: 0, text: 'Collections team  /  Friday review', size: 'large', color: 'ink', by: 'agent' };
writeBoard('meeting', 'Planning the evening tour', [agenda], [
  {
    at: '2026-09-18T16:00:00Z',
    cover: { title: 'Museum after hours', line: 'Which exhibits should stay open late?' },
    names: ['Ivy', 'Arun', 'Morgan'],
    stops: [
      { id: 'poll', title: 'Visitor poll', blocks: [
        { form: 'bars', head: 'First choice', items: [
          { text: 'Harbour paintings', value: '52,5%' }, { text: 'Print studio', value: '32,5%' }, { text: 'Archive', value: '15%' },
        ] },
      ] },
      { id: 'walk', title: 'Evening route', blocks: [
        { form: 'flow', items: ['Meet at the desk', 'Gallery tour', 'Make a print'] },
      ] },
    ],
  },
  {
    at: '2026-09-18T16:12:00Z',
    decided: ['Keep the gallery and studio open until 9 pm.'],
    next: [{ who: 'Ivy', text: 'Confirm two guides.' }, { who: 'Morgan', text: 'Order ink and paper.' }],
  },
]);
