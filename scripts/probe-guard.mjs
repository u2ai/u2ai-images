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

const variants = {
    // The contract of the house today: it protects the transparency of the source.
    'guard-v1-protects-transparency': [
        'Editing contract:',
        '1. Scope — change only what the task names. Every other object, fragment, edge, color, '
        + 'texture, position and opacity in the source stays exactly as it is, including its transparency.',
        '2. Seam — the new work continues the old one: the same material, the same grain, the same '
        + 'color and lighting, the same perspective and the same angle. The boundary between the '
        + 'old part and the new one must not be visible.',
        '3. Subject — the subject keeps its proportions and fills the frame of the answer the way it '
        + 'fills the frame of the source. Do not shrink the subject, do not zoom it out, do not '
        + 'crop it and do not leave a margin of empty space around it.',
        '4. Nothing else — do not erase, fade, remove, repaint, clean up or make transparent any '
        + 'unmentioned detail. Do not add objects, shadows, reflections, text or decorations that '
        + 'were not asked for. If the task names something to remove, remove only that exact item '
        + 'and leave its neighbours intact.',
    ].join('\n'),
    // The contract that lets the task reach the empty space of the frame.
    'guard-v2-task-may-reach-the-empty': [
        'Editing contract:',
        '1. Task first — do exactly what the task says, and nothing else. Where the task asks for '
        + 'more of the subject, draw it there, including into the empty space of the frame.',
        '2. Seam — the new work continues the old one: the same material, the same grain, the same '
        + 'color and lighting, the same perspective and the same angle. The boundary between the '
        + 'old part and the new one must not be visible.',
        '3. Subject — the subject keeps its proportions and fills the frame of the answer the way it '
        + 'fills the frame of the source. Do not shrink the subject, do not zoom it out, do not '
        + 'crop it and do not leave a margin of empty space around it.',
        '4. Untouched — everything the task does not name stays as it is: the objects, the details, '
        + 'the colors, the texture, the position, the perspective, and the transparency of the '
        + 'background around the subject.',
    ].join('\n'),
};

async function run(label, prompt) {
    const res = await fetch(`${base}/images/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: 'seedream-5-5',
            prompt,
            image_urls: [dataUri],
            size: '976x960',
            background: 'transparent',
            output_format: 'png',
            n: 1,
        }),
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
            console.log(`${label}: status=${status}`);
            if (url) {
                const pic = await fetch(url);
                const buf = Buffer.from(await pic.arrayBuffer());
                const out = `C:/Users/U2RE/AppData/Local/Temp/opencode/g2-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
                await fs.writeFile(out, buf);
                console.log(`  saved: ${out}`);
            }
            return;
        }
    }
}

for (const [label, guard] of Object.entries(variants)) {
    await run(label, `${brief.prompt}\n\n${guard}`);
}
