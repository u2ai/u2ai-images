import fs from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { createClient } from '../src/openai/client.js';
import { loadConfig } from '../src/config.js';
import { editPrompt, pictureForEditor } from '../src/roles/prompt-editor.js';

const KEY = process.env.APIMART_API_KEY;
const base = 'https://api.apimart.ai/v1';
const file = process.argv[2];
const bytes = await readFile(file);
const dataUri = `data:image/png;base64,${bytes.toString('base64')}`;

const config = await loadConfig({ cwd: process.cwd() });
const client = await createClient({ config });
const brief = await editPrompt({
    client,
    config,
    prompt: 'Нужно дорисовать эту доску по углам (за исключением слева-сверху)',
    image: pictureForEditor({ filename: 'src.png', mime: 'image/png', bytes }),
});
client.close();
console.log('BRIEF:', brief.prompt);
console.log('');

async function run(label, size, resolution) {
    const body = {
        model: 'seedream-5-5',
        prompt: brief.prompt,
        image_urls: [dataUri],
        background: 'transparent',
        output_format: 'png',
        n: 1,
    };
    if (size) body.size = size;
    if (resolution) body.resolution = resolution;
    const res = await fetch(`${base}/images/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const text = await res.text();
    let taskId = null;
    try { taskId = JSON.parse(text)?.data?.[0]?.task_id ?? null; } catch { /* not JSON */ }
    if (!taskId) { console.log(`${label}: submit failed: ${text.slice(0, 200)}`); return; }
    for (let attempt = 1; attempt <= 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const poll = await fetch(`${base}/tasks/${taskId}`, { headers: { Authorization: `Bearer ${KEY}` } });
        const pollText = await poll.text();
        let parsed = null;
        try { parsed = JSON.parse(pollText); } catch { /* not JSON */ }
        const status = parsed?.data?.status ?? '?';
        if (status === 'completed' || status === 'failed') {
            const url = parsed?.data?.result?.images?.[0]?.url?.[0] ?? null;
            console.log(`${label}: status=${status} sizes=${JSON.stringify(parsed?.data?.result?.images?.map((i) => i.sizes))}`);
            if (url) {
                const pic = await fetch(url);
                const buf = Buffer.from(await pic.arrayBuffer());
                const out = `C:/Users/U2RE/AppData/Local/Temp/opencode/cmp-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
                await fs.writeFile(out, buf);
                console.log(`  saved: ${out}`);
            }
            return;
        }
    }
}

await run('exact-976x960', '976x960', null);
await run('tier-1K', '1K', null);
await run('shape-1:1-res-1K', '1:1', '1K');
