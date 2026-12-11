// Builds the single-file app: index.src.html + dsp.js -> index.html
import { readFileSync, writeFileSync } from 'node:fs';
const src = readFileSync('index.src.html', 'utf8');
const dsp = readFileSync('dsp.js', 'utf8');
if (!src.includes('/*DSP_INLINE*/')) throw new Error('placeholder /*DSP_INLINE*/ missing in index.src.html');
writeFileSync('index.html', src.replace('/*DSP_INLINE*/', () => dsp));
console.log('index.html built');
