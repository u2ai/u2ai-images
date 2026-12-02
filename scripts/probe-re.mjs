import { readFile } from 'node:fs/promises';

const src = await readFile('src/openai/client.js', 'utf8');
const i = src.indexOf('function promptEditorApplies');
const body = src.slice(i, i + 400);
const model = 'bytedance-seed/seedream-5-5';
const re = /(?:^|\/)seedream[-_.]5[-_.]5(?:$|[-_.])/i;
console.log('regex direct:', re.test(model));

// The very same expression, taken from the file.
const line = body.split('\n').find((item) => item.includes('return /'));
console.log('line in file:', line.trim());
const expr = line.trim().replace(/^return\s*/, '').replace(/;\s*$/, '');
const re2 = eval(expr);
console.log('regex from file:', re2.test(model));
