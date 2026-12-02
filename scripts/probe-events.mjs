import { readFile } from 'node:fs/promises';
import { createClient } from '../src/openai/client.js';
import { loadConfig } from '../src/config.js';

const config = await loadConfig({ cwd: process.cwd() });
const events = [];
const client = await createClient({
    config,
    onEvent: (event) => events.push(event),
});
try {
    const bytes = await readFile(process.argv[2]);
    await client.images.edit({
        model: 'bytedance-seed/seedream-5-5',
        purpose: 'edit',
        prompt: 'Нужно дорисовать эту доску по углам (за исключением слева-сверху)',
        background: 'transparent',
        files: [{ filename: 'src.png', mime: 'image/png', bytes }],
    });
} catch (error) {
    console.log('error:', error?.message ?? error);
} finally {
    client.close();
}
console.log('events:');
for (const event of events) {
    console.log(' -', event.type, JSON.stringify(event).slice(0, 160));
}
