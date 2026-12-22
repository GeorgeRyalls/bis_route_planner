// Copies the static page files (html, css) from web/ into dist/web/.
// The compiled page code is already in dist/web/js/ (written by tsc).
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'dist', 'web');
mkdirSync(target, { recursive: true });
cpSync(join(root, 'web'), target, { recursive: true });
console.log('copied web/ to dist/web/');
