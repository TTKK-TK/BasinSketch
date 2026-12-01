import assert from 'node:assert/strict';
import test from 'node:test';
import { TerrainEditor } from '../web/edit.mjs';
import { NODATA } from '../web/kernel.mjs';

function editor(cols, rows, values = Array(cols * rows).fill(0)) {
  return new TerrainEditor({ cols, rows, elevation: Int32Array.from(values) });
}

test('a corner brush clips to the grid and preserves holes', () => {
  const pen = editor(3, 2, [0, NODATA, 0, 0, 0, 0]);
  assert.equal(pen.paint(0, 1, 1), true);
  assert.deepEqual([...pen.grid.elevation], [100, NODATA, 0, 35, 0, 0]);
  assert.equal(pen.paint(1, 2, 1), false);
  assert.equal(pen.undo(), true);
  assert.deepEqual([...pen.grid.elevation], [0, NODATA, 0, 0, 0, 0]);
  assert.equal(pen.redo(), true);
  assert.deepEqual([...pen.grid.elevation], [100, NODATA, 0, 35, 0, 0]);
});

test('raising and lowering use symmetric half-centimetre rounding', () => {
  const pen = editor(3, 1);
  assert.equal(pen.paint(1, 0, 0.005), true);
  assert.deepEqual([...pen.grid.elevation], [0, 1, 0]);
  assert.equal(pen.paint(1, 0, -0.005), true);
  assert.deepEqual([...pen.grid.elevation], [0, 0, 0]);
});

test('clipping, no-ops and an alternative edit preserve undo semantics', () => {
  const pen = editor(2, 1, [999999999, -1000000000]);
  assert.equal(pen.paint(0, 0, 100), true);
  assert.equal(pen.paint(0, 0, 100), false);
  assert.equal(pen.paint(1, 0, -100), false);
  assert.deepEqual([...pen.grid.elevation], [1000000000, -1000000000]);
  assert.equal(pen.undo(), true);
  assert.equal(pen.undo(), false);
  assert.equal(pen.paint(0, 0, 0), false);
  assert.equal(pen.redo(), true);
  assert.equal(pen.undo(), true);
  assert.equal(pen.paint(1, 0, 2), true);
  assert.equal(pen.redo(), false);
  assert.deepEqual([...pen.grid.elevation], [999999999, -999999800]);
});

test('invalid brush sizes reject before mutation and history has a fixed bound', () => {
  const pen = editor(1, 1);
  for (const [radius, strength] of [
    [25, 1],
    [-1, 1],
    [1.5, 1],
    [0, Infinity],
    [0, 10001],
  ]) {
    assert.throws(() => pen.paint(0, radius, strength), RangeError);
  }
  for (const index of [-1, 0.1, 1]) assert.equal(pen.paint(index, 0, 1), false);
  assert.equal(pen.undo(), false);
  for (let i = 0; i < 130; i++) pen.paint(0, 0, 0.01);
  let undos = 0;
  while (pen.undo()) undos++;
  assert.equal(undos, 128);
  assert.equal(pen.grid.elevation[0], 2);
  while (pen.redo()) {
    /* Walk to the most recent action. */
  }
  assert.equal(pen.grid.elevation[0], 130);
});
