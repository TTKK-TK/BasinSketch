import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createKernel,downstream,NODATA,summarize} from '../web/kernel.mjs';
import {TerrainEditor} from '../web/edit.mjs';
import {makeMesh} from '../web/relief.mjs';

const bytes=await readFile(new URL('../web/basin.wasm',import.meta.url));
function bowl(){return {cols:3,rows:3,cellSize:2,elevation:new Int32Array([10,10,10,10,-3,10,10,10,10])};}
test('freestanding browser artifact agrees on a hand-checkable basin and returns independent snapshots',async()=>{
  assert.deepEqual(WebAssembly.Module.imports(await WebAssembly.compile(bytes)),[]);
  const analyze=await createKernel(bytes), grid=bowl(), a=analyze(grid);assert.equal(a.depth[4],13);
  assert.equal(a.filled[4],10);const path=downstream(4,a.receiver);assert.deepEqual(path,[4,a.labels[4]]);
  assert.equal(summarize(grid,a).fillVolumeMetresTimesGridUnitsSquared,.52);
  grid.elevation[4]=15;analyze(grid);assert.equal(a.depth[4],13);
});
test('sparse brushes are reversible and preserve NoData',()=>{
  const g=bowl(),editor=new TerrainEditor(g);g.elevation[3]=NODATA;const original=g.elevation.slice();
  assert.equal(editor.paint(4,1,2),true);assert.equal(g.elevation[4],197);assert.equal(g.elevation[3],NODATA);
  const edited=g.elevation.slice();assert.equal(editor.undo(),true);assert.deepEqual(g.elevation,original);
  assert.equal(editor.redo(),true);assert.deepEqual(g.elevation,edited);assert.equal(editor.paint(3,0,1),false);
});
test('relief triangulates true cells and omits faces touching a missing value',()=>{
  const g=bowl();assert.equal(makeMesh(g).faces.length,8);
  g.elevation[4]=NODATA;assert.equal(makeMesh(g).faces.length,0);
});
