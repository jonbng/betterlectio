// Writes lib/radar-keys.json from lib/radar-keys.ts for admin to vendor.
// Usage: bun run tools/write-radar-keys.ts   (lib/radar-keys.test.ts fails when it is stale)
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { radarKeysJson } from '../lib/radar-keys';

const out = join(import.meta.dir, '..', 'lib', 'radar-keys.json');
writeFileSync(out, radarKeysJson());
console.log(`wrote ${out}`);
