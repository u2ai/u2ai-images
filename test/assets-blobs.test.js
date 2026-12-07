/**
 * @file test/assets-blobs.test.js
 * @purpose Tests of the bytes of the library: the hash, the store, the deduplication and the
 *          removal.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, assets/blobs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';

import {
    blobExists,
    blobPath,
    blobSize,
    hashBytes,
    readBlob,
    removeBlob,
    storeBlob,
} from '@u2ai/shared/assets-blobs';

/**
 * A home of the library in a temporary directory.
 * @returns {Promise<string>}
 */
async function tempHome() {
    return await mkdtemp(path.join(os.tmpdir(), 'ai-assets-blobs-'));
}

test('the hash of the bytes is the name of the blob', () => {
    const hash = hashBytes(Buffer.from('hello'));
    assert.equal(hash.length, 64);
    assert.equal(hash, hashBytes(Buffer.from('hello')));
    assert.notEqual(hash, hashBytes(Buffer.from('hellp')));
    assert.equal(blobPath('/home', hash), path.join('/home', 'blobs', hash.slice(0, 2), hash));
    assert.throws(() => blobPath('/home', 'not a hash'), /64 hex/);
});

test('the bytes are put into the library and read back', async () => {
    const home = await tempHome();
    try {
        const bytes = Buffer.from('the bytes of an asset');
        const stored = await storeBlob(home, bytes);
        assert.equal(stored.sha256, hashBytes(bytes));
        assert.equal(stored.written, true);
        assert.equal(stored.bytes, bytes.length);
        assert.equal(await blobExists(home, stored.sha256), true);
        assert.equal(await blobSize(home, stored.sha256), bytes.length);
        assert.deepEqual(await readBlob(home, stored.sha256), bytes);
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test('two files with the same bytes are one blob', async () => {
    const home = await tempHome();
    try {
        const bytes = Buffer.from('the same bytes');
        const first = await storeBlob(home, bytes);
        const second = await storeBlob(home, bytes);
        assert.equal(second.written, false);
        assert.equal(second.sha256, first.sha256);
        assert.equal(second.path, first.path);
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test('the blob is removed and the missing one is named', async () => {
    const home = await tempHome();
    try {
        const stored = await storeBlob(home, Buffer.from('to be removed'));
        assert.equal(await removeBlob(home, stored.sha256), true);
        assert.equal(await blobExists(home, stored.sha256), false);
        assert.equal(await removeBlob(home, stored.sha256), false);
        assert.equal(await blobSize(home, stored.sha256), 0);
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test('the blob is written whole: no half of a file is left', async () => {
    const home = await tempHome();
    try {
        const stored = await storeBlob(home, Buffer.from('whole'));
        const target = blobPath(home, stored.sha256);
        const info = await stat(target);
        assert.equal(info.size, 5);
        assert.deepEqual(await readFile(target), Buffer.from('whole'));
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});
