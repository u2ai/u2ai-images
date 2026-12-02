import { readFile } from 'node:fs/promises';
import { createClient } from '../src/openai/client.js';
import { loadConfig } from '../src/config.js';
import { editPrompt, pictureForEditor, formatPicturePrompt } from '../src/roles/prompt-editor.js';

const config = await loadConfig({ cwd: process.cwd() });
const client = await createClient({ config });
try {
    const bytes = await readFile(process.argv[2]);
    const brief = await editPrompt({
        client,
        config,
        prompt: 'Нужно дорисовать эту доску по углам (за исключением слева-сверху)',
        image: pictureForEditor({ filename: 'src.png', mime: 'image/png', bytes }),
    });
    console.log('edited:', brief.edited);
    console.log('model:', brief.model);
    console.log('scope:', brief.scope);
    console.log('preserve:', JSON.stringify(brief.preserve, null, 2));
    console.log('notes:', brief.notes);
    console.log('\n--- PROMPT ---\n' + brief.prompt);
    console.log('\n--- WITH KEEP ---\n' + formatPicturePrompt({ task: brief.prompt, preserve: brief.preserve }));
} finally {
    client.close();
}
