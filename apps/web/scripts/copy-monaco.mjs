// Copies the Monaco editor runtime into public/monaco so it is served from our own origin
// (no CDN request at runtime). Run before dev, build and start; the output is gitignored.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const source = join(root, 'node_modules', 'monaco-editor', 'min', 'vs');
const target = join(root, 'public', 'monaco', 'vs');

if (existsSync(join(target, 'loader.js'))) process.exit(0);
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(source, target, { recursive: true });
console.log(`monaco copied to ${target}`);
