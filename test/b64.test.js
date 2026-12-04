/**
 * @file test/b64.test.js
 * @module test/b64
 * @purpose `ai-image b64`: the bytes of a picture as a data URL — the way a model can see it.
 *
 *   The command gives the bytes in a form that any tool can carry: a data URL. The house
 *   recognizes such a URL in the text and gives the payload to the model as an image — so a
 *   model that reads it **sees** the picture.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';

import { pictureDataUrl, readPictureBytes, B64_MODES } from '../src/commands/b64.js';

/** The bytes of a picture of one pixel. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * A project with one picture.
 * @returns {Promise<{ root: string, cleanup: Function }>}
 */
async function projectWithPicture() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ai-image-b64-'));
    await writeFile(path.join(root, 'logo.png'), Buffer.from(PNG, 'base64'));
    return { root, cleanup: async () => { await rm(root, { recursive: true, force: true }); } };
}

test('the modes of the command are the three forms of the answer', () => {
    assert.deepEqual([...B64_MODES], ['url', 'base64', 'bytes']);
});

test('the command gives the data URL of the picture', async () => {
    const { root, cleanup } = await projectWithPicture();
    try {
        const picture = await pictureDataUrl(path.join(root, 'logo.png'));
        assert.match(picture.url, /^data:image\/png;base64,/);
        assert.equal(picture.mime, 'image/png');
        assert.equal(picture.size, Buffer.from(PNG, 'base64').length);
        assert.equal(picture.base64, PNG);
    } finally {
        await cleanup();
    }
});

test('the type of the picture is taken from the bytes, not from the name', async () => {
    const { root, cleanup } = await projectWithPicture();
    try {
        // The имя файла говорит «png», а байты — jpeg. The bytes win.
        const jpeg = Buffer.concat([
            Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
            Buffer.alloc(16),
        ]);
        await writeFile(path.join(root, 'lying.png'), jpeg);
        const picture = await pictureDataUrl(path.join(root, 'lying.png'));
        assert.equal(picture.mime, 'image/jpeg');
    } finally {
        await cleanup();
    }
});

test('the bytes of a picture are read whole', async () => {
    const { root, cleanup } = await projectWithPicture();
    try {
        const picture = await readPictureBytes(path.join(root, 'logo.png'));
        assert.equal(picture.bytes.length, Buffer.from(PNG, 'base64').length);
    } finally {
        await cleanup();
    }
});

test('a picture that is not there is a usage error, not a crash', async () => {
    await assert.rejects(() => pictureDataUrl(path.join(os.tmpdir(), 'no-such-picture.png')));
});
