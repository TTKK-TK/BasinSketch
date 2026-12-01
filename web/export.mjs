import {downstream,NODATA} from './kernel.mjs';

export function cellCenter(grid,index){
  if(!Number.isInteger(index)||index<0||index>=grid.cols*grid.rows)throw RangeError('Cell outside raster.');
  const col=index%grid.cols,row=Math.floor(index/grid.cols);
  return {col,row,x:grid.xllCorner+(col+.5)*grid.cellSize,y:grid.yllCorner+(grid.rows-row-.5)*grid.cellSize};
}
export function flowCSV(grid,analysis,index){
  const lines=['step,row,col,x,y,elevation_m,filled_m,upstream_cells'];
  for(const [i,cell] of downstream(index,analysis.receiver).entries()){
    const {row,col,x,y}=cellCenter(grid,cell);
    lines.push([i,row,col,x,y,grid.elevation[cell]/100,analysis.filled[cell]/100,analysis.accumulation[cell]].join(','));
  }
  return lines.join('\r\n')+'\r\n';
}
/** Counts and IDs have unit one, so they must not be passed through the elevation writer. */
export function integerASCII(grid,values,divisor=1){
  if(values.length!==grid.cols*grid.rows)throw RangeError('Layer does not match grid size.');
  const lines=['ncols '+grid.cols,'nrows '+grid.rows,'xllcorner '+grid.xllCorner,'yllcorner '+grid.yllCorner,'cellsize '+grid.cellSize,'NODATA_value -9999'];
  for(let r=0;r<grid.rows;r++){
    const row=[];for(let c=0;c<grid.cols;c++){const i=r*grid.cols+c;row.push(grid.elevation[i]===NODATA?'-9999':String(values[i]/divisor));}
    lines.push(row.join(' '));
  }return lines.join('\n')+'\n';
}
