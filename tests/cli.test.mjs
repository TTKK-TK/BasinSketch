import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {parseASCII} from '../web/grid.mjs';
import {run,runChunks} from '../tools/basin.mjs';

const fixture=fileURLToPath(new URL('../examples/demo.asc',import.meta.url));
test('CLI and ASCII layers retain coordinates, elevation units and downstream order',async()=>{
  const base=parseASCII(await readFile(fixture,'utf8'));
  const report=JSON.parse(await run([fixture,'--format','json','--cell','27,55']));
  assert.equal(report.cols,base.cols);assert.equal(report.cell.depthM,73.51);
  const grid=parseASCII(await run([fixture,'--format','filled']));
  assert.equal(grid.elevation[55*base.cols+27]/100,218.78);
  const lines=(await run([fixture,'--format','path','--cell','27,55'])).trim().split(/\r?\n/);
  assert.equal(lines.length-1,report.cell.pathLength);
  assert.equal(Number(lines[1].split(',')[1]),55);
  assert.ok((await run([fixture,'--format','accumulation'])).includes('NODATA_value -9999'));
});
test('CLI reports invalid format, location and missing paths',async()=>{
  await assert.rejects(run([fixture,'--cell','99999,0']),/outside/);
  await assert.rejects(run([fixture,'--format','path']),/requires/);
  await assert.rejects(run([fixture,'--format','unknown']),/Unknown/);
  assert.match(await run(['--help']),/Usage/);
});

test('CLI stream threshold matches reference counts and controls WKT/CSV contents',async()=>{
  const argumentsFor=format=>[fixture,'--format',format,'--stream-min','60'];
  const net=JSON.parse(await run(argumentsFor('network-json')));
  assert.deepEqual([net.activeCells,net.edgeCount,net.sourceCount,net.junctionCount,net.outletCount,net.segmentCount,net.maxOrder],
    [486,481,25,20,5,45,4]);
  assert.equal(net.minCells,60);
  const csv=(await run(argumentsFor('network-csv'))).trim().split('\r\n');
  assert.equal(csv.length,net.segmentCount+1);
  assert.ok(csv[0].endsWith(',wkt'));
  assert.ok(csv.slice(1).every(line=>line.includes(',"LINESTRING (')&&line.endsWith(')"')));
  const wkt=await run(argumentsFor('network-wkt'));
  assert.ok(wkt.startsWith('MULTILINESTRING (('));
  assert.equal(wkt.trim().split('),(').length,net.segmentCount);
  const parts=[];
  for await(const chunk of runChunks(argumentsFor('network-csv')))parts.push(chunk);
  assert.equal(parts.join(''),csv.join('\r\n')+'\r\n');
  assert.equal(await run([fixture,'--format','network-wkt','--stream-min','999999']),'MULTILINESTRING EMPTY\n');
});

test('longitudinal CSV includes exact distances and endpoint, while legacy path keeps its original header',async()=>{
  const profile=(await run([fixture,'--format','profile','--cell','27,55'])).trim().split('\r\n');
  assert.equal(profile[0],'step,cell,row,col,x,y,distance_grid_units,elevation_cm,filled_cm,fill_depth_cm,upstream_cells');
  assert.equal(profile.length,49);
  const first=profile[1].split(',').map(Number),last=profile.at(-1).split(',').map(Number);
  assert.deepEqual(first.slice(2,4),[55,27]);
  assert.equal(first[6],0);assert.equal(first[9],7351);
  assert.deepEqual(last.slice(1,4),[8528,77,58]);
  assert.ok(Math.abs(last[6]-1506.370849898476)<1e-8);
  assert.equal(last[10],6501);
  assert.ok((await run([fixture,'--format','path','--cell','27,55'])).startsWith('step,row,col,x,y,elevation_m,filled_m,upstream_cells'));
  await assert.rejects(run([fixture,'--format','profile']),/requires --cell/);
});

test('network-only flags, integer thresholds and no-data cells report actionable errors',async()=>{
  for(const cutoff of ['0','-1','1.5','1e2','9007199254740992']) {
    await assert.rejects(run([fixture,'--format','network-csv','--stream-min='+cutoff]),/positive integer/);
  }
  await assert.rejects(run([fixture,'--format','network-csv','--cell','2,2']),/omit --cell/);
  await assert.rejects(run([fixture,'--format','summary','--stream-min','5']),/only available/);
  await assert.rejects(run([fixture,'--format','profile','--cell','x,12']),/col,row/);
});

test('real process supports stdin, machine-readable stdout and nonzero exit on invalid input',async()=>{
  const script=fileURLToPath(new URL('../tools/basin.mjs',import.meta.url));
  const input='ncols 2\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 1\nNODATA_value -9999\n1 -9999\n';
  const child=spawnSync(process.execPath,[script,'-','--format','network-json'],{encoding:'utf8',input});
  assert.equal(child.status,0,child.stderr);
  assert.equal(child.stderr,'');
  assert.equal(JSON.parse(child.stdout).isolatedCount,1);
  const invalid=spawnSync(process.execPath,[script,'-','--format','profile','--cell','1,0'],{encoding:'utf8',input});
  assert.equal(invalid.status,2);assert.equal(invalid.stdout,'');assert.match(invalid.stderr,/no elevation/);
});
