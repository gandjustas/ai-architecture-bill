import { readFileSync, writeFileSync } from 'node:fs';
const step = process.argv[2];
const log = readFileSync(`${step}/build0.log`, 'utf8');
const by = {};
for (const m of log.matchAll(/^(src\/[^(]+)\(\d+,\d+\): error TS2307: Cannot find module '([^']+)'/gm)) (by[m[1]] ??= new Set()).add(m[2]);
const fixes = ["package.json: @types/express ^4.19.0 does not exist on npm (npm install fails) -> ^4.17.21"];
for (const [f, mods] of Object.entries(by)) {
  let s = readFileSync(`${step}/src/${f}`, 'utf8'); const d = [];
  for (const m of mods) { const n = m.replace(/^\.\.\//, ''); const nn = n.startsWith('.') ? n : './' + n; s = s.split(`'${m}'`).join(`'${nn}'`); d.push(`'${m}' -> '${nn}'`); }
  writeFileSync(`${step}/src/${f}`, s);
  fixes.push(`${f}: wrong relative import path (TS2307, MODULE_NOT_FOUND at start): ${d.join(', ')}`);
}
writeFileSync(`${step}/fixes.json`, JSON.stringify(fixes, null, 1));
console.log(step, fixes.length);
