/**
 * @file test/assets-store.test.js
 * @purpose Tests of the library of the assets: the add, the list, the search, the soft delete
 *          and the purge.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, assets/store, assets/tags
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';

import { assetKindOf, assetNameOf, assetTagList, openAssetsStore } from '@u2ai/shared/assets-store';
import { mergeTags, normalizeTag, normalizeTags, tagsText } from '@u2ai/shared/assets-tags';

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
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-assets-store-'));
    const home = path.join(dir, 'library');
    const file = path.join(dir, 'Logo Blue.png');
    await writeFile(file, PNG);
    return { home, file, dir };
}

test('the name and the kind of an asset come from its file', () => {
    assert.equal(assetKindOf('a/logo.png'), 'image');
    assert.equal(assetKindOf('a/logo.svg'), 'svg');
    assert.equal(assetKindOf('a/clip.mp4'), 'video');
    assert.equal(assetKindOf('a/scene.glb'), 'model3d');
    assert.equal(assetKindOf('a/font.woff2'), 'font');
    assert.equal(assetNameOf('a/Logo Blue.png'), 'logo-blue');
    assert.equal(assetNameOf('a/'), 'asset');
    assert.deepEqual(assetTagList('logo, brand ,logo'), ['logo', 'brand']);
});

test('the tags are one word each and without repeats', () => {
    assert.equal(normalizeTag('  Dark Theme '), 'dark-theme');
    assert.deepEqual(normalizeTags(['Logo', 'logo', 'sign']), ['logo', 'sign']);
    assert.deepEqual(mergeTags(['logo'], ['sign', 'logo']), ['logo', 'sign']);
    assert.equal(tagsText(['logo', 'sign']), 'logo,sign');
});

test('a file goes into the library and comes back by its name', async () => {
    const { home, file, dir } = await tempLibrary();
    const library = await openAssetsStore({ home });
    try {
        const asset = await library.add({ file, tags: ['logo'], collection: 'branding' });
        assert.equal(asset.name, 'logo-blue');
        assert.deepEqual(asset.tags, ['logo']);
        assert.equal(asset.store, 'blob');
        assert.equal(asset.width, 64);
        assert.equal(asset.height, 64);
        assert.equal(asset.bytes, PNG.length);

        const found = library.get('logo-blue');
        assert.equal(found.id, asset.id);
        assert.deepEqual(library.list(), [found]);
        assert.equal(library.search('logo').length, 1);
        // The collection is a part of the text of the asset, so it is found too.
        assert.equal(library.search('branding').length, 1);
    } finally {
        library.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test('a file of somebody else stays where it is', async () => {
    const { home, file, dir } = await tempLibrary();
    const library = await openAssetsStore({ home });
    try {
        const asset = await library.add({ file, store: 'external' });
        assert.equal(asset.store, 'external');
        assert.equal(asset.path, file);
        // The file is still there, and the library never copied it.
        assert.ok((await stat(file)).isFile());
        const bytes = await library.read(asset);
        assert.deepEqual(bytes, PNG);
    } finally {
        library.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test('the removal of an asset leaves the file on the disk', async () => {
    const { home, file, dir } = await tempLibrary();
    const library = await openAssetsStore({ home });
    try {
        const asset = await library.add({ file });
        const removed = library.remove(asset.id);
        assert.equal(removed.deleted, true);
        assert.equal(library.list().length, 0);
        assert.equal(library.get('logo-blue'), null);
        // The bytes of the blob are still there: the path in the code of a project does not break.
        const blob = library.path(asset);
        assert.ok((await stat(blob)).isFile());
        // And the asset comes back.
        const back = library.restore('logo-blue');
        assert.equal(back.deleted, false);
        assert.equal(library.list().length, 1);
    } finally {
        library.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test('the purge removes the file, and the shared bytes stay', async () => {
    const { home, file, dir } = await tempLibrary();
    const library = await openAssetsStore({ home });
    try {
        const first = await library.add({ file, name: 'first' });
        const second = await library.add({ file, name: 'second' });
        // The same bytes: one blob, two assets.
        assert.equal(first.sha256, second.sha256);
        // The first one goes: the bytes stay, because the second one points at them.
        const refused = await library.purge(first.id);
        assert.equal(refused.removed, true);
        assert.equal(refused.blob, false);
        assert.match(refused.reason, /bytes stay/);
        assert.ok((await stat(library.path(first))).isFile());
        // The second one goes: now the bytes belong to nobody, and they go with it.
        const done = await library.purge(second.id);
        assert.equal(done.removed, true);
        assert.equal(done.blob, true);
        const missing = await stat(library.path(second)).catch(() => null);
        assert.equal(missing, null);
    } finally {
        library.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test('the tags of an asset are changed, and the search follows them', async () => {
    const { home, file, dir } = await tempLibrary();
    const library = await openAssetsStore({ home });
    try {
        const asset = await library.add({ file, tags: ['alphaone'] });
        library.update(asset.id, { tags: ['betatwo', 'gammathree'] });
        assert.deepEqual(library.get(asset.id).tags, ['betatwo', 'gammathree']);
        assert.equal(library.search('betatwo').length, 1);
        assert.equal(library.search('alphaone').length, 0);
    } finally {
        library.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test('the file of the library is read back byte by byte', async () => {
    const { home, file, dir } = await tempLibrary();
    const library = await openAssetsStore({ home });
    try {
        const asset = await library.add({ file });
        const bytes = await library.read(asset);
        assert.deepEqual(bytes, PNG);
        const onDisk = await readFile(library.path(asset));
        assert.deepEqual(onDisk, PNG);
    } finally {
        library.close();
        await rm(dir, { recursive: true, force: true });
    }
});
