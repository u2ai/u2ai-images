/**
 * @file test/assets-contract.test.js
 * @purpose Tests of the contract of the project about the assets of the library: where the
 *          asset came from, and where the file of it lies.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, core/publish, shared/house
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';

import { publishAssets } from '../src/core/publish.js';
import { HOUSE_SYSTEMS, readManifest } from '../src/shared/house.js';

/**
 * An empty project in a temporary directory.
 * @returns {Promise<{ root: string, cleanup: () => Promise<void> }>}
 */
async function project() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ai-assets-contract-'));
    return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('the contract of the project says where the asset came from', async () => {
    const { root, cleanup } = await project();
    try {
        await publishAssets({
            cwd: root,
            assets: [{ name: 'branding-tag', path: '/home/user/.ai-assets/blobs/ab/abcdef', store: 'blob' }],
        });
        const manifest = await readManifest(root);
        const section = manifest.systems[HOUSE_SYSTEMS.images];
        assert.ok(section, 'the images system signed the contract');
        assert.equal(section.assets.length, 1);
        assert.equal(section.assets[0].name, 'branding-tag');
        assert.equal(section.assets[0].store, 'blob');
        assert.deepEqual(section.artifacts.assets, ['/home/user/.ai-assets/blobs/ab/abcdef']);
    } finally {
        await cleanup();
    }
});

test('a file of somebody else is signed as it is', async () => {
    const { root, cleanup } = await project();
    try {
        await publishAssets({
            cwd: root,
            assets: [{ name: 'photo', path: 'C:/pictures/photo.png', store: 'external' }],
        });
        const manifest = await readManifest(root);
        const section = manifest.systems[HOUSE_SYSTEMS.images];
        assert.equal(section.assets[0].store, 'external');
        assert.equal(section.assets[0].path, 'C:/pictures/photo.png');
    } finally {
        await cleanup();
    }
});

test('a contract is not written for nothing', async () => {
    const { root, cleanup } = await project();
    try {
        const answer = await publishAssets({ cwd: root, assets: [] });
        assert.equal(answer, null);
        const manifest = await readManifest(root);
        assert.equal(manifest.systems[HOUSE_SYSTEMS.images], undefined);
    } finally {
        await cleanup();
    }
});
