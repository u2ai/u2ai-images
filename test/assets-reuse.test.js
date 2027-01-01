/**
 * @file test/assets-reuse.test.js
 * @purpose Tests of the reuse: when the library of the house answers the task, the run takes
 *          the asset and nobody is paid for a picture that exists already.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, roles/planner, roles/processor,
 *          assets/store
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

import { findInLibrary, libraryWords, planStrategy } from '../src/roles/planner.js';
import { reuseFromLibrary } from '../src/roles/processor.js';
import { openAssetsStore } from '@u2ai/shared/assets-store';

/** The bytes of a small PNG: the header carries the frame. */
const PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00, 0x40,
]);

/**
 * A library with one asset, and a project.
 * @param {string} name the name of the asset
 * @param {string[]} tags the tags of the asset
 * @returns {Promise<{ root: string, home: string, dir: string }>}
 */
async function tempLibrary(name = 'fox-badge', tags = ['fox', 'animal']) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-assets-reuse-'));
    const root = path.join(dir, 'project');
    const home = path.join(dir, 'library');
    const file = path.join(dir, 'fox.png');
    await writeFile(file, PNG);
    const library = await openAssetsStore({ home });
    try {
        await library.add({ file, name, tags });
    } finally {
        library.close();
    }
    return { root, home, dir };
}

/**
 * A client that counts how many times it was asked.
 * @returns {{ client: object, calls: () => number }}
 */
function countingClient() {
    let calls = 0;
    return {
        calls: () => calls,
        client: {
            responses: {
                async create() {
                    calls += 1;
                    return { output_text: '{}' };
                },
                text(answer) {
                    return answer.output_text;
                },
            },
        },
    };
}

test('the words of a task are the nouns of it', () => {
    const words = libraryWords('a fox badge in the snow');
    assert.ok(words.includes('fox'));
    assert.ok(words.includes('badge'));
    // The words that name no picture are not asked for.
    assert.ok(!words.includes('picture'));
    assert.deepEqual(libraryWords(''), []);
});

test('the library answers the task and the model is not asked', async () => {
    const { root, home, dir } = await tempLibrary();
    try {
        const { client, calls } = countingClient();
        const planned = await planStrategy({
            client,
            config: { assets: { home }, model: 'a-model' },
            task: 'a fox badge for the landing page',
            cwd: root,
        });
        assert.equal(planned.source, 'library');
        assert.equal(planned.strategy.reuse.name, 'fox-badge');
        assert.ok(planned.strategy.reuse.path);
        assert.equal(calls(), 0, 'the model was not paid for a picture that exists already');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a task that the library does not answer goes to the model', async () => {
    const { root, home, dir } = await tempLibrary();
    try {
        const { client, calls } = countingClient();
        const planned = await planStrategy({
            client,
            config: { assets: { home }, model: 'a-model' },
            task: 'a lighthouse in a storm',
            cwd: root,
        });
        assert.equal(planned.source, 'model');
        assert.equal(calls(), 1);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the asset of the library is copied into the project', async () => {
    const { root, home, dir } = await tempLibrary();
    try {
        const { mkdir, readFile } = await import('node:fs/promises');
        const found = await findInLibrary({
            config: { assets: { home } },
            task: 'a fox badge',
            cwd: root,
        });
        assert.ok(found, 'the asset is found');

        const reused = await reuseFromLibrary({
            config: { assets: { home } },
            plan: { reuse: found },
            cwd: root,
        });
        assert.ok(reused, 'the asset is taken');
        assert.equal(reused.files.length, 1);
        assert.match(reused.summary, /fox-badge/);
        // The file of the project is a copy: the removal of the asset from the library does
        // not break the project.
        const bytes = await readFile(path.join(root, reused.files[0]));
        assert.deepEqual(bytes, PNG);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a task with an attached source does not take an asset of the library', async () => {
    const { root, home, dir } = await tempLibrary();
    try {
        const { client, calls } = countingClient();
        const found = await findInLibrary({
            config: { assets: { home } },
            task: 'a fox badge',
            cwd: root,
            sources: ['landing.png'],
        });
        assert.equal(found, null, 'the source is the input, not an old asset');
        const planned = await planStrategy({
            client,
            config: { assets: { home }, model: 'a-model' },
            task: 'a fox badge for the landing page',
            sources: ['landing.png'],
            cwd: root,
        });
        assert.equal(planned.source, 'model');
        assert.equal(planned.strategy.reuse, null);
        assert.equal(calls(), 1, 'the model decides how to process the source');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a task with a visual reference does not take an asset of the library', async () => {
    const { root, home, dir } = await tempLibrary();
    try {
        const { client, calls } = countingClient();
        const planned = await planStrategy({
            client,
            config: { assets: { home }, model: 'a-model' },
            task: 'a fox badge for the landing page',
            references: ['landing.png'],
            cwd: root,
        });
        assert.equal(planned.source, 'model');
        assert.equal(planned.strategy.reuse, null);
        assert.equal(calls(), 1);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the reuse of the library is refused when the task has an attached picture', async () => {
    const { root, home, dir } = await tempLibrary();
    try {
        const found = await findInLibrary({
            config: { assets: { home } },
            task: 'a fox badge',
            cwd: root,
        });
        assert.ok(found);
        const reused = await reuseFromLibrary({
            config: { assets: { home } },
            plan: { reuse: found },
            sources: ['landing.png'],
            cwd: root,
        });
        assert.equal(reused, null);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a library that is switched off is not asked', async () => {
    const { root, home, dir } = await tempLibrary();
    try {
        const found = await findInLibrary({
            config: { assets: { enabled: false, home } },
            task: 'a fox badge',
            cwd: root,
        });
        assert.equal(found, null);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
