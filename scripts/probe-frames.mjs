import fs from 'node:fs/promises';
import { readFile } from 'node:fs/promises';

const KEY = process.env.APIMART_API_KEY;
const base = 'https://api.apimart.ai/v1';
const file = process.argv[2];
const bytes = await readFile(file);
const dataUri = `data:image/png;base64,${bytes.toString('base64')}`;

const PROMPT = 'Дорисуй доску до верхнего правого, нижнего левого и нижнего правого углов кадра; '
    + 'верхний левый угол не заполняй. Сохрани без изменений существующую форму и положение доски, '
    + 'её перспективу, фактуру и цвет древесины, цифры 5 и 6, тёмные полосы и остальную разметку, '
    + 'а также фон и его прозрачность в верхнем левом углу. Продолжение должно совпадать с доской '
    + 'по материалу, цвету, освещению и перспективе, без видимых швов.\n\n'
    + 'Editing contract:\n'
    + '1. Task first — do exactly what the task asks, and nothing else. Where the task asks for '
    + 'more of the subject, draw it there — including into the empty space of the frame that the '
    + 'task names. The empty space of the frame is not something to keep: it is something the '
    + 'task may fill.\n'
    + '2. Seam — the new work continues the old one: the same material, the same grain, the same '
    + 'color and lighting, the same perspective and the same angle. The boundary between the '
    + 'old part and the new one must not be visible.\n'
    + '3. Subject — the subject keeps its proportions and fills the frame of the answer the way it '
    + 'fills the frame of the source. Do not shrink the subject, do not zoom it out, do not '
    + 'crop it and do not leave a margin of empty space around it.\n'
    + '4. Untouched — everything the task does not name stays exactly as it is: the objects, the '
    + 'fragments, the details, the edges, the colors, the textures, the markings, the position, '
    + 'the perspective and the transparency of the background around the subject.';

async function run(label, size) {
    const res = await fetch(`${base}/images/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: 'seedream-5-5',
            prompt: PROMPT,
            image_urls: [dataUri],
            size,
            background: 'transparent',
            output_format: 'png',
            n: 1,
        }),
    });
    const text = await res.text();
    const taskId = JSON.parse(text)?.data?.[0]?.task_id ?? null;
    if (!taskId) { console.log(`${label}: submit failed: ${text.slice(0, 200)}`); return; }
    for (let attempt = 1; attempt <= 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const poll = await fetch(`${base}/tasks/${taskId}`, { headers: { Authorization: `Bearer ${KEY}` } });
        const pollText = await poll.text();
        let parsed = null;
        try { parsed = JSON.parse(pollText); } catch { parsed = {}; }
        const status = parsed?.data?.status ?? '?';
        if (status === 'completed' || status === 'failed') {
            const url = parsed?.data?.result?.images?.[0]?.url?.[0] ?? null;
            console.log(`${label}: status=${status}`);
            if (url) {
                const pic = await fetch(url);
                const buf = Buffer.from(await pic.arrayBuffer());
                const out = `C:/Users/U2RE/AppData/Local/Temp/opencode/sz-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
                await fs.writeFile(out, buf);
                console.log(`  saved: ${out}`);
            }
            return;
        }
    }
}

// The frames of the same shape, from the smallest to the biggest.
await run('976x960', '976x960');
await run('1024x1000', '1024x1000');
await run('1280x1250', '1280x1250');
await run('1536x1500', '1536x1500');
