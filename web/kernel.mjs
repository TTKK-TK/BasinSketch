/** Both the CLI and the browser call this exact C17 WebAssembly binary. */
export const NODATA=-2147483648;
export async function createKernel(bytes) {
  if (!bytes) {
    const response=await fetch(new URL('./basin.wasm',import.meta.url));
    if(!response.ok)throw Error('无法载入地形计算模块。');
    bytes=await response.arrayBuffer();
  }
  const loaded=await WebAssembly.instantiate(bytes,{});
  const {memory,basin_compute,basin_arena_bytes,__heap_base}=(loaded.instance||loaded).exports;
  const address=Math.ceil(Number(__heap_base.value)/4)*4;
  return function analyze({cols,rows,elevation}){
    if(!Number.isInteger(cols)||!Number.isInteger(rows)||cols<1||rows<1||cols>2048||rows>2048)throw RangeError('Invalid raster dimensions.');
    const n=cols*rows,needed=basin_arena_bytes(cols,rows);
    if(!needed||!(elevation instanceof Int32Array)||elevation.length!==n)throw RangeError('Expected an Int32 elevation grid of up to 1,048,576 cells.');
    const growth=address+needed-memory.buffer.byteLength;
    if(growth>0)memory.grow(Math.ceil(growth/65536));
    new Int32Array(memory.buffer,address,n).set(elevation);
    const result=basin_compute(cols,rows,address,needed);
    if(result)throw Error('Terrain model rejected this raster (code '+result+').');
    const names=['filled','depth','receiver','accumulation','labels'],output={};
    for(const [i,key] of names.entries())output[key]=new Int32Array(memory.buffer,address+(i+1)*4*n,n).slice();
    return output;
  };
}

export function summarize(grid,a){
  let valid=0,depressions=0,outlets=0,largest=0,deepest=0,sumDepthCM=0;
  for(let i=0;i<grid.elevation.length;i++){
    if(grid.elevation[i]===NODATA)continue;
    valid++;const d=a.depth[i];if(d>0){depressions++;sumDepthCM+=d;if(d>deepest)deepest=d;}
    if(a.receiver[i]===-1){outlets++;largest=Math.max(largest,a.accumulation[i]);}
  }
  return {validCells:valid,filledCells:depressions,outlets,largestBasinCells:largest,
    maxFillMetres:deepest/100,fillVolumeMetresTimesGridUnitsSquared:sumDepthCM/100*grid.cellSize**2};
}

export function downstream(start,receiver){
  if(!Number.isInteger(start)||start<0||start>=receiver.length||receiver[start]===-2)return [];
  const path=[];let i=start;
  while(i>=0){
    if(i>=receiver.length||path.length>=receiver.length)throw Error('Invalid receiver graph.');
    path.push(i);i=receiver[i];
  }
  return path;
}
