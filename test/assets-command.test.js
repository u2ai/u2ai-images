/**
 * @file test/assets-command.test.js
 * @purpose Tests of the command of the library: the add, the list, the search, the tags, the
 *          removal and the restore.
 *
 * @depends node:test, node:fs/promises, node:os, node:path, commands/assets, config/defaults
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';

import { run as runAssets } from '../src/commands/assets.js';
import { cloneDefaults } from '../src/config/defaults.js';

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
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-assets-command-'));
    const home = path.join(dir, 'library');
    const file = path.join(dir, 'Logo Blue.png');
    await writeFile(file, PNG);
    return { home, file, dir };
}

/**
 * A renderer that keeps what it was told.
 * @returns {{ renderer: object, lines: string[], json: object[] }}
 */
function fakeRenderer() {
    const lines = [];
    const json = [];
    return {
        lines,
        json,
        renderer: {
            line(kind, text) {
                lines.push(`${kind}: ${text}`);
            },
            write(text) {
                lines.push(text);
            },
            json(payload) {
                json.push(payload);
            },
            event() {},
        },
    };
}

/**
 * The options of the command, as the parser would build them.
 * @param {object} extra
 * @returns {object}
 */
function options(extra = {}) {
    return {
        command: 'assets',
        positionals: [],
        configPath: null,
        out: null,
        outDir: null,
        model: null,
        imageModel: null,
        purpose: null,
        size: null,
        resolution: null,
        format: null,
        background: null,
        count: 1,
        references: [],
        image: null,
        engine: null,
        alphaMode: null,
        x: null,
        y: null,
        width: null,
        height: null,
        trim: false,
        fuzz: null,
        transparentOnly: false,
        rows: null,
        cols: null,
        mode: null,
        color: null,
        layout: null,
        frame: null,
        gap: null,
        labels: false,
        maxSide: null,
        factor: null,
        kind: null,
        tags: null,
        name: null,
        collection: null,
        store: null,
        description: null,
        limit: null,
        json: false,
        dryRun: false,
        verbose: false,
        help: false,
        version: false,
        ...extra,
    };
}

/**
 * The config of the run, with the library in a temporary directory.
 * @param {string} home
 * @returns {object}
 */
function configOf(home) {
    const config = cloneDefaults();
    config.assets.home = home;
    return config;
}

test('the command puts a file into the library and lists it', async () => {
    const { home, file, dir } = await tempLibrary();
    try {
        const { renderer, json } = fakeRenderer();
        const code = await runAssets({
            options: options({ positionals: ['add', file], tags: 'logo,sign', json: true }),
            renderer,
            config: configOf(home),
            cwd: dir,
        });
        assert.equal(code, 0);
        assert.equal(json.length, 1);
        assert.equal(json[0].asset.name, 'logo-blue');
        assert.deepEqual(json[0].asset.tags, ['logo', 'sign']);

        const { renderer: second, json: listed } = fakeRenderer();
        const listCode = await runAssets({
            options: options({ positionals: ['list'], json: true }),
            renderer: second,
            config: configOf(home),
            cwd: dir,
        });
        assert.equal(listCode, 0);
        assert.equal(listed[0].assets.length, 1);
        assert.equal(listed[0].assets[0].name, 'logo-blue');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the command finds an asset by its words', async () => {
    const { home, file, dir } = await tempLibrary();
    try {
        await runAssets({
            options: options({ positionals: ['add', file], tags: 'logo' }),
            renderer: fakeRenderer().renderer,
            config: configOf(home),
            cwd: dir,
        });
        const { renderer, json } = fakeRenderer();
        const code = await runAssets({
            options: options({ positionals: ['search', 'logo'], json: true }),
            renderer,
            config: configOf(home),
            cwd: dir,
        });
        assert.equal(code, 0);
        assert.equal(json[0].assets.length, 1);
        assert.equal(json[0].assets[0].name, 'logo-blue');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the command takes an asset out and brings it back', async () => {
    const { home, file, dir } = await tempLibrary();
    try {
        await runAssets({
            options: options({ positionals: ['add', file] }),
            renderer: fakeRenderer().renderer,
            config: configOf(home),
            cwd: dir,
        });
        const removed = fakeRenderer();
        const removeCode = await runAssets({
            options: options({ positionals: ['rm', 'logo-blue'] }),
            renderer: removed.renderer,
            config: configOf(home),
            cwd: dir,
        });
        assert.equal(removeCode, 0);
        assert.match(removed.lines.join('\n'), /file stays/);

        const listed = fakeRenderer();
        await runAssets({
            options: options({ positionals: ['list'] }),
            renderer: listed.renderer,
            config: configOf(home),
            cwd: dir,
        });
        assert.match(listed.lines.join('\n'), /empty/);

        const back = fakeRenderer();
        const restoreCode = await runAssets({
            options: options({ positionals: ['restore', 'logo-blue'] }),
            renderer: back.renderer,
            config: configOf(home),
            cwd: dir,
        });
        assert.equal(restoreCode, 0);
        assert.match(back.lines.join('\n'), /back in the library/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the command changes the tags of an asset', async () => {
    const { home, file, dir } = await tempLibrary();
    try {
        await runAssets({
            options: options({ positionals: ['add', file], tags: 'alphaone' }),
            renderer: fakeRenderer().renderer,
            config: configOf(home),
            cwd: dir,
        });
        const { renderer, json } = fakeRenderer();
        const code = await runAssets({
            options: options({ positionals: ['tag', 'logo-blue'], tags: 'betatwo', json: true }),
            renderer,
            config: configOf(home),
            cwd: dir,
        });
        assert.equal(code, 0);
        assert.deepEqual(json[0].asset.tags, ['alphaone', 'betatwo']);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the command names the home of the library', async () => {
    const { home, dir } = await tempLibrary();
    try {
        const { renderer, lines } = fakeRenderer();
        const code = await runAssets({
            options: options({ positionals: ['path'] }),
            renderer,
            config: configOf(home),
            cwd: dir,
        });
        assert.equal(code, 0);
        assert.ok(lines.join('\n').includes(home));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the command asks for the file and for the name', async () => {
    const { home, dir } = await tempLibrary();
    try {
        await assert.rejects(
            runAssets({
                options: options({ positionals: ['add'] }),
                renderer: fakeRenderer().renderer,
                config: configOf(home),
                cwd: dir,
            }),
            /Give the file/,
        );
        await assert.rejects(
            runAssets({
                options: options({ positionals: ['show'] }),
                renderer: fakeRenderer().renderer,
                config: configOf(home),
                cwd: dir,
            }),
            /Give the name/,
        );
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
