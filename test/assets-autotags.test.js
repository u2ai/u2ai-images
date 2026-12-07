/**
 * @file test/assets-autotags.test.js
 * @purpose Tests of the tags of a new asset, named by the model that looks at it.
 *
 * The model is a stand-in here: the test gives it an answer and checks what the library
 * does with it. The rule that matters is the one of the flag: a paid request that nobody
 * asked for is a surprise, so the tags of the model are added only when the flag says so.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, assets/autotags, assets/tags
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

import { TAGGER_INSTRUCTIONS, autoTagsFor, tagAsset } from '@u2ai/shared/assets-autotags';

/** The bytes of a small PNG: the header carries the frame. */
const PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00, 0x40,
]);

/**
 * A client that answers with the text it is given.
 * @param {string} text
 * @returns {object}
 */
function fakeClient(text) {
    return {
        responses: {
            async create() {
                return { output_text: text };
            },
            text(answer) {
                return answer.output_text;
            },
        },
    };
}

/**
 * A file to name, in a temporary directory.
 * @returns {Promise<{ file: string, dir: string }>}
 */
async function tempPicture() {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-assets-autotags-'));
    const file = path.join(dir, 'fox.png');
    await writeFile(file, PNG);
    return { file, dir };
}

test('the model names the tags of a picture', async () => {
    const { file, dir } = await tempPicture();
    try {
        const named = await tagAsset({
            client: fakeClient(JSON.stringify({ tags: ['Fox', 'animal'], description: 'A fox in the snow.' })),
            config: { model: 'a-model' },
            file,
        });
        assert.deepEqual(named.tags, ['fox', 'animal']);
        assert.equal(named.description, 'A fox in the snow.');
        assert.deepEqual(named.errors, []);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a model that answers with nonsense leaves the asset without tags', async () => {
    const { file, dir } = await tempPicture();
    try {
        const named = await tagAsset({
            client: fakeClient('I cannot see the picture.'),
            config: { model: 'a-model' },
            file,
        });
        assert.deepEqual(named.tags, []);
        assert.ok(named.errors.length);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the tags of the model are added only when the flag says so', async () => {
    const { file, dir } = await tempPicture();
    try {
        const answer = JSON.stringify({ tags: ['fox'], description: 'A fox.' });
        const off = await autoTagsFor({
            client: fakeClient(answer),
            config: { assets: { autoTags: false }, model: 'a-model' },
            file,
            tags: ['mine'],
        });
        assert.deepEqual(off.tags, ['mine']);
        assert.equal(off.description, '');

        const on = await autoTagsFor({
            client: fakeClient(answer),
            config: { assets: { autoTags: true }, model: 'a-model' },
            file,
            tags: ['mine'],
        });
        // The tags of the person come first: the person knows what the asset is for.
        assert.deepEqual(on.tags, ['mine', 'fox']);
        assert.equal(on.description, 'A fox.');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a model that fails does not break the run', async () => {
    const { file, dir } = await tempPicture();
    try {
        const broken = {
            responses: {
                async create() {
                    throw new Error('the host is down');
                },
            },
        };
        const named = await autoTagsFor({
            client: broken,
            config: { assets: { autoTags: true }, model: 'a-model' },
            file,
            tags: ['mine'],
        });
        assert.deepEqual(named.tags, ['mine']);
        assert.ok(named.errors.length);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the instructions of the namer ask for plain words', () => {
    assert.match(TAGGER_INSTRUCTIONS, /at most five short words/);
    assert.match(TAGGER_INSTRUCTIONS, /one sentence/i);
});
