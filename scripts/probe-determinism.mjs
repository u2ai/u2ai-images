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
    + 'по материалу, цвету, освещению и перспективе, без видимых швов.';

async function run(label) {
    const res = await fetch(`${base}/images/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: 'seedream-5-5',
            prompt: PROMPT,
            image_urls: [dataUri],
            size: '976x960',
            background: 'transparent',
            output_format: 'png',
            n: 1,
        }),
    });
    const text = await res.text();
    const taskId = JSON.parse(text)?.data?.[0]?.task_id ?? null;
    if (!taskId) { console.log(`${label}: submit failed`); return; }
    for (let attempt = 1; attempt <= 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const poll = await fetch(`${base}/tasks/${taskId}`, { headers: { Authorization: `Bearer ${KEY}` } });
        const pollText = await poll.text();
        let parsed = null;
        try { parsed = JSON.parse(pollText); } catch { parsed = {}; }
        const status = parsed?.data?.status ?? '?';
        if (status === 'completed' || status === 'failed') {
            const url = parsed?.data?.result?.images?.[0]?.url?.[0] ?? null;
            if (!url) { console.log(`${label}: no url`); return; }
            const pic = await fetch(url);
            const buf = Buffer.from(await pic.arrayBuffer());
            const out = `C:/Users/U2RE/AppData/Local/Temp/opencode/det-${label}.png`;
            await fs.writeFile(out, buf);
            console.log(`${label}: saved ${out}`);
            return;
        }
    }
}

await run('run1');
await run('run2');
await run('run3');
