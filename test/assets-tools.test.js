/**
 * @file test/assets-tools.test.js
 * @purpose Tests of the tools of the library: the search, the add and the use.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, assets/tools, agent/tools
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

import { assetTools, assetUsePayload } from '@u2ai/shared/assets-tools';
import { createImageTools } from '../src/agent/tools.js';

/** The bytes of a small PNG: the header carries the frame. */
const PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00, 0x40,
]);

/**
 * A library in a temporary directory, and a file to put into it.
 * @returns {Promise<{ home: string, file: string, dir: string }>}
 */
async function tempLibrary() {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-assets-tools-'));
    const home = path.join(dir, 'library');
    const file = path.join(dir, 'Logo Blue.png');
    await writeFile(file, PNG);
    return { home, file, dir };
}

test('the tools find an asset, put one in and take one out', async () => {
    const { home, file, dir } = await tempLibrary();
    try {
        const tools = assetTools({ cwd: dir, config: { assets: { home } } });
        const added = await tools.asset_add({ file, tags: 'logo,sign' });
        assert.equal(added.name, 'logo-blue');
        assert.deepEqual(added.tags, ['logo', 'sign']);

        const found = await tools.asset_search({ query: 'sign' });
        assert.equal(found.count, 1);
        assert.equal(found.assets[0].name, 'logo-blue');
        assert.ok(found.assets[0].path);
        // The provenance of the asset travels with it: the library is shared by projects.
        assert.equal(found.assets[0].source, file);
        assert.ok(found.assets[0].createdAt);

        const used = await tools.asset_use({ name: 'logo-blue' });
        assert.equal(used.mode, 'path');
        assert.equal(used.width, 64);

        const asUrl = await tools.asset_use({ name: 'logo-blue', mode: 'url' });
        assert.match(asUrl.url, /^data:image\/png;base64,/);
        const asBase64 = await tools.asset_use({ name: 'logo-blue', mode: 'base64' });
        assert.equal(asBase64.base64, PNG.toString('base64'));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the tool of a name that is not there says so', async () => {
    const { home, dir } = await tempLibrary();
    try {
        const tools = assetTools({ cwd: dir, config: { assets: { home } } });
        await assert.rejects(tools.asset_use({ name: 'nothing' }), /not in the library/);
        await assert.rejects(tools.asset_use({}), /Give the name/);
        const empty = await tools.asset_search({ query: '' });
        assert.equal(empty.count, undefined);
        assert.match(empty.reason, /Give the words/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the tools of the agent carry the tools of the library', async () => {
    const { home, file, dir } = await tempLibrary();
    try {
        const tools = createImageTools({
            client: null,
            config: { assets: { home }, tools: {} },
            cwd: dir,
        });
        const added = await tools.asset_add({ file, tags: 'logo' });
        assert.equal(added.name, 'logo-blue');
        const found = await tools.asset_search({ query: 'logo' });
        assert.equal(found.count, 1);
        // The catalogue of the tools of the turn carries them too.
        const names = tools.toolNames();
        assert.ok(names.includes('asset_search'));
        assert.ok(names.includes('asset_add'));
        assert.ok(names.includes('asset_use'));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the answer of the asset names the way the bytes are given', () => {
    const asset = { name: 'a', kind: 'image', tags: [], width: 1, height: 1, bytes: 3, format: 'png' };
    const bytes = Buffer.from('abc');
    assert.equal(assetUsePayload({ asset, path: '/p', bytes, mode: 'path' }).mode, 'path');
    assert.match(assetUsePayload({ asset, path: '/p', bytes, mode: 'url' }).url, /^data:/);
    assert.equal(assetUsePayload({ asset, path: '/p', bytes, mode: 'base64' }).base64, 'YWJj');
    assert.deepEqual(assetUsePayload({ asset, path: '/p', bytes, mode: 'bytes' }).bytes, bytes);
    assert.throws(
        () => assetUsePayload({ asset, path: '/p', bytes, mode: 'nonsense' }),
        /mode of the asset/,
    );
});
