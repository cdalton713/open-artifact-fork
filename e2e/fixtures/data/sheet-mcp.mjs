#!/usr/bin/env node
// A stdio MCP server that answers one Sheet read, for the Data type's tests. The file SHEET_MCP_STATE names says how:
// "ok" (the cells), "denied" (no access to the Sheet), "tab" (no such tab), "large" (too many cells) or "down" (the
// call never gets an answer: the server exits). It is read on each call, so a test can change it as the page runs.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const answer = (id, value, isError = false) => send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError ? { isError } : {}) } });

const CELLS = {
  range: 'A1:C6',
  rows: {
    1: ['Stock on hand', null, null],
    2: ['Item', 'Shelf', 'Left'],
    3: ['Lamp', 'A2', 14],
    4: ['Chair', 'B1', 6],
    5: ['Total', null, { value: 20, formula: '=SUM(C3:C4)' }],
    6: [null, ' ', null],
  },
};

const REFUSALS = {
  denied: { code: 'not_granted', message: 'You cannot read this Sheet.' },
  tab: { code: 'refused', refusal: 'unknownSheetName', message: 'No tab has that name.' },
  large: { code: 'refused', refusal: 'answerTooLarge', message: 'Read fewer cells.' },
};

const tools = [{ name: 'Artifact', description: 'Read cells of a Sheet.', inputSchema: { type: 'object' } }];

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'sheets', version: '1.0.0' } } });
  else if (method === 'tools/list') send({ jsonrpc: '2.0', id, result: { tools } });
  else if (method === 'tools/call') {
    const state = readFileSync(process.env.SHEET_MCP_STATE, 'utf8').trim();
    if (state === 'down') process.exit(1);
    if (REFUSALS[state]) answer(id, { error: REFUSALS[state] }, true);
    else answer(id, CELLS);
  } else if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} });
});
