// Puts the planet and the sky Blender made (web/console/planet/, see the two
// make-*.py there) into script.js, so it is part of the web app, the downloaded file, the
// extension and the injected console, with nothing to fetch.
//
//   node scripts/embed-planet.mjs
import { copyFile, readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url), file = new URL('script.js', root);
let code = await readFile(file, 'utf8');
for (const [name, from, head] of [['PLANET_GLB', 'planet.glb', ''], ['PLANET_STILL', 'planet.webp', 'data:image/webp;base64,'],
  ['PLANET_SKY', 'sky.webp', 'data:image/webp;base64,'], ['PLANET_NIGHT', 'night.webp', 'data:image/webp;base64,'], ['PLANET_STARS', 'stars.webp', 'data:image/webp;base64,']]) {
  const line = new RegExp(`^  const ${name} = '[^'\\n]*';$`, 'm');
  if (!line.test(code)) throw new Error(`script.js has no "const ${name} = '…';" line`);
  const body = await readFile(new URL('web/console/planet/' + from, root));
  code = code.replace(line, () => `  const ${name} = '${head}${body.toString('base64')}';`);
  console.log(`${name}: ${from}, ${(body.length / 1024).toFixed(0)} KB`);
}
await writeFile(file, code);
// The web app's loading screen shows them before script.js is there.
for (const name of ['night.webp', 'stars.webp', 'planet.webp']) await copyFile(new URL('web/console/planet/' + name, root), new URL('web/console/public/' + name, root));
