/**
 * The shapes a page declares for its records (`capabilities.db.records`), and what a refusal says of a record that
 * does not fit one.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileRecordShapes, recordProblem, recordShapeOf } from '../src/db-records.ts';

const db = {
  records: {
    chapters: { required: ['title', 'order'], fields: { title: 'string', order: 'integer', status: ['draft', 'done'], tags: 'string[]', 'meta.pov': 'string' }, closed: true },
    'books/{id}/notes': { fields: { text: 'string', stars: 'number', pinned: 'boolean', where: 'object', marks: 'number[]', parts: 'array' } },
  },
};

test('a declaration is read into shapes, and a record is matched to its collection', () => {
  const { shapes, problems } = compileRecordShapes(db);
  assert.deepEqual(problems, []);
  assert.deepEqual(shapes.map((shape) => shape.collection), ['chapters', 'books/{id}/notes']);
  assert.equal(recordShapeOf(shapes, 'chapters/c1')?.collection, 'chapters');
  assert.equal(recordShapeOf(shapes, 'books/b7/notes/n1')?.collection, 'books/{id}/notes');
  for (const other of ['chapters', 'scenes/s1', 'books/b7', 'books/b7/pages/p1', 'chapters/c1/notes/n1']) assert.equal(recordShapeOf(shapes, other), null, other);
  // Nothing declared: nothing checked.
  for (const none of [undefined, true, {}, { rules: [] }]) assert.deepEqual(compileRecordShapes(none), { shapes: [], problems: [] });
});

test('a record that fits is written, and one that does not is refused with each field named', () => {
  const { shapes } = compileRecordShapes(db);
  const good = { title: 'Arrival', order: 1, status: 'draft', tags: ['sea'], meta: { pov: 'Ana' } };
  assert.equal(recordProblem(shapes, 'chapters/c1', good), undefined);
  assert.equal(recordProblem(shapes, 'chapters/c1', { title: 'Arrival', order: 1 }), undefined, 'fields that are not required may be left out');
  assert.equal(recordProblem(shapes, 'chapters/c1', { title: 'Arrival', order: 1, status: null }), undefined, 'null is a field left out');
  assert.equal(recordProblem(shapes, 'scenes/s1', { anything: 1 }), undefined, 'a collection with no shape is not checked');
  assert.equal(recordProblem(shapes, 'chapters/c1', undefined), undefined, 'a delete');

  assert.equal(recordProblem(shapes, 'chapters/c1', { order: '3', status: 'finished', tags: ['a', 2], meta: { pov: 7 }, colour: 'red' }),
    'title is missing (a string); order is "3"; it takes a whole number; status is "finished"; it takes one of "draft", "done"; tags is ["a",2]; it takes a list of strings; meta.pov is 7; it takes a string; and 1 more.');
  assert.equal(recordProblem(shapes, 'chapters/c1', { title: 'A', order: 1, colour: 'red' }), 'colour is not a field of chapters (its fields: title, order, status, tags, meta).');
  assert.equal(recordProblem(shapes, 'chapters/c1', { title: 'A', order: 1.5 }), 'order is 1.5; it takes a whole number.');
  assert.equal(recordProblem(shapes, 'chapters/c1', { title: 'A', order: null }), 'order is missing (a whole number).');
  assert.equal(
    recordProblem(shapes, 'books/b1/notes/n1', { text: 1, stars: '5', pinned: 'yes', where: [], marks: [1, 'x'], parts: {}, other: true }),
    'text is 1; it takes a string; stars is "5"; it takes a number; pinned is "yes"; it takes true or false; where is []; it takes an object; marks is [1,"x"]; it takes a list of numbers; and 1 more.',
  );
  assert.equal(recordProblem(shapes, 'books/b1/notes/n1', { text: 'fine', other: true }), undefined, 'an open shape takes other fields');
});

test('a write is not refused for what it left as it found it', () => {
  const { shapes } = compileRecordShapes(db);
  // The page made this record with a status of its own and no order; the agent changes the title.
  const before = { title: 'Arrival', status: 'wip' };
  assert.equal(recordProblem(shapes, 'chapters/c1', { ...before, title: 'The arrival' }, before), undefined);
  // What the agent's write changes is checked.
  assert.equal(recordProblem(shapes, 'chapters/c1', { ...before, status: 'finished' }, before), 'status is "finished"; it takes one of "draft", "done".');
  assert.equal(recordProblem(shapes, 'chapters/c1', { ...before, order: 'two' }, before), 'order is "two"; it takes a whole number.');
  // A new record has nothing before it.
  assert.equal(recordProblem(shapes, 'chapters/c9', before), 'order is missing (a whole number); status is "wip"; it takes one of "draft", "done".');
});

test('a declaration that cannot be read says where, and checks what it can', () => {
  const read = compileRecordShapes({
    records: {
      chapters: { fields: { title: 'text', order: 'integer', status: [] }, required: ['title'] },
      'a/b': {},
      notes: 'open',
      scenes: { fields: [] },
      people: { required: 'name' },
      places: { closed: 'yes', fields: { name: 'string' } },
    },
  });
  assert.deepEqual(read.problems, [
    'db.records["chapters"].fields.title: one of string, number, integer, boolean, object, array, string[], number[], or the list of the values it takes.',
    'db.records["chapters"].fields.status: one of string, number, integer, boolean, object, array, string[], number[], or the list of the values it takes.',
    'db.records["a/b"]: a collection\'s path, such as "chapters" or "books/{id}/notes".',
    'db.records["notes"]: an object with fields, required or closed.',
    'db.records["scenes"].fields: an object of at most 100 fields, each with its kind or the values it takes.',
    'db.records["people"].required: a list of field names.',
    'db.records["places"].closed: true or false.',
  ]);
  assert.deepEqual(read.shapes.map((shape) => shape.collection), ['chapters', 'places']);
  assert.equal(recordProblem(read.shapes, 'chapters/c1', { order: 'x' }), 'title is missing; order is "x"; it takes a whole number.');
  assert.deepEqual(compileRecordShapes({ records: [] }).problems, ['db.records is an object: a shape for each collection, by its path.']);
});
