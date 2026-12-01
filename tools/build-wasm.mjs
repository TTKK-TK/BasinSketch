import { spawnSync } from 'node:child_process';
import { chmod, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const zig=process.env.ZIG_BIN||'zig';
const args=['cc','-target','wasm32-freestanding','-std=c17','-Oz','-ffreestanding',
  '-fno-builtin','-nostdlib','-Wl,--no-entry','-Wl,--export=basin_compute','-Wl,--export=basin_arena_bytes',
  '-Wl,--export=__heap_base','-Wl,--export-memory','-Wl,--max-memory=67108864','-Wl,--strip-all',
  'core/basin.c','-o','web/basin.wasm'];
const built=spawnSync(zig,args,{cwd:root,stdio:'inherit',windowsHide:true});
if(built.error)throw built.error;if(built.status!==0)process.exit(built.status??1);
// This file is a fetched WebAssembly module, not a host executable. POSIX
// linkers may create it as 0755, unlike the same build on Windows.
const output = new URL('../web/basin.wasm',import.meta.url);
await chmod(output, 0o644);
const bytes=await readFile(output);
const mod=await WebAssembly.compile(bytes);
if(WebAssembly.Module.imports(mod).length)throw Error('The freestanding core unexpectedly imports a runtime.');
console.log('BasinSketch:',bytes.length,'bytes; zero runtime imports');
