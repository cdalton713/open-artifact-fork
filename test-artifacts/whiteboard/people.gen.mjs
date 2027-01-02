#!/usr/bin/env node
import assert from 'node:assert/strict';
import { drawPeople, svgToBase64DataUrl } from '@openartifactsai/whiteboard-core';
import { writeBoard } from './write-board.mjs';

const ivy = 'who Ivy; look woman; age 44; hair bun; wear shirt; top #237f86; bottom #294652';
function picture(id, x, alt, layers) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 300" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round"><desc>${alt}</desc>${layers.join('')}</svg>`;
  const rendered = drawPeople(svg);
  assert.match(rendered, /data-drawn=/);
  assert.equal(drawPeople(rendered), rendered);
  return { type: 'image', id, by: 'agent', x, y: 88, w: 360, h: 300, style: 'marker', src: svgToBase64DataUrl(svg), alt };
}
const welcome = picture('welcome', 0, 'Ivy welcomes a group at the museum desk.', [
  '<g id="sun"><circle cx="179" cy="128" r="114" fill="#f8e6be" stroke="none"/></g>',
  `<g id="guide" data-person="floor 173 273; ${ivy}; tall 238; far wave; near 199 161; mood happy; over arms"/>`,
  '<g id="lectern"><path d="M100 161H242L234 276H110Z" fill="#d7905c"/><path d="M92 167L103 149H241L251 167Z" fill="#efbd83"/><circle cx="171" cy="211" r="21" fill="#fff2dc"/><path d="M157 207L171 197L185 207ZM158 221H184M163 211V218M171 211V218M179 211V218"/></g>',
  '<g id="guide-front"/>',
]);
const tour = picture('tour', 400, 'Ivy points to a sailing boat in a painting.', [
  '<g id="wall"><rect x="109" y="18" width="226" height="189" rx="10" fill="#e1ece9" stroke="none"/></g>',
  '<g id="landscape"><rect x="164" y="43" width="149" height="121" fill="#fff6e8"/><path d="M175 55H302V152H175Z" fill="#a9d3d7"/><circle cx="274" cy="80" r="15" fill="#e89150" stroke="none"/><path d="M175 125Q208 105 244 119T302 120V152H175Z" fill="#4b878f"/><path d="M206 112H251L241 123H214Z" fill="#be5941"/><path d="M229 111V64L198 105H229M235 74V105H254Z" fill="#fff6e8"/><path d="M225 181H271M225 187H254"/></g>',
  `<g id="guide" data-person="floor 87 278; ${ivy}; tall 232; facing 65; looks 220 108; lean 0.15; near 178 120; far hip; mood focused"/>`,
]);
const discussion = picture('discussion', 800, 'A guest shows Ivy the exhibition catalogue.', [
  '<g id="arch"><path d="M64 249V120A116 110 0 0 1 296 120V249Z" stroke="none" fill="#f5dccb"/></g>',
  `<g id="guide" data-person="floor 99 277; ${ivy}; tall 226; facing 58; near 153 143; far hip; looks 225 123; mood happy"/>`,
  '<g id="visitor" data-person="floor 261 276; who Arun; tall 238; look man; age 58; hair curly; wear jacket; top #c56339; bottom #35435a; facing -58; holds book both; looks 116 93; mood happy"/>',
]);
const caption = (id, x, y, text, size = 'large') => ({ id, type: 'text', x, y, text, size, color: 'ink', by: 'agent' });
writeBoard('people', 'A morning at the museum', [
  caption('title', 20, 0, 'A morning at the museum', 'title'),
  welcome, tour, discussion,
  caption('arrival', 40, 414, '1   Welcome the group'),
  caption('painting', 442, 414, '2   Find the sailboat'),
  caption('questions', 837, 414, '3   Compare notes'),
]);
