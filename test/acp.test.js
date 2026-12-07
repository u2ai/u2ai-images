/**
 * @file test/acp.test.js
 * @module test/acp
 * @purpose The Agent Client Protocol of the images: the vendored protocol and the profile
 *          of the images.
 *
 *   Two things are held here:
 *
 *   - the vendored files of the protocol are **byte for byte** the files of the server:
 *     the protocol of the house is one, and a copy that has drifted is a second protocol;
 *   - the profile of the images carries its own tools, its own modes, and the text of the
 *     turn goes through the **sub-agent** — the images system has no text models of its
 *     own.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createImagesProfile, IMAGES_MODES } from '../src/acp/profile-images.js';
import { ACP_PROTOCOL_VERSION } from '@u2ai/shared/acp-protocol';
import { IMAGE_ROLE_NAMES } from '../src/roles/contracts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const shared = path.resolve(root, '..', 'u2ai-shared', 'src', 'acp');

/** The files of the protocol that the house shares. */
const VENDORED = [
    'protocol.js',
    'stdio.js',
    'server.js',
    'profile.js',
    'session.js',
    'turn.js',
    'paths.js',
    'terminal.js',
    'permissions.js',
    'tools.js',
    'proxy.js',
];

/**
 * The hash of a file.
 * @param {string} file
 * @returns {Promise<string>}
 */
async function hashOf(file) {
    const bytes = await readFile(file);
    return createHash('sha256').update(bytes).digest('hex');
}

test('the protocol of the house is one, and it lives in the shared package', async () => {
    // The files of the protocol are there, in the shared package.
    for (const name of VENDORED) {
        const there = await stat(path.join(shared, name)).then((info) => info.isFile()).catch(() => false);
        assert.ok(there, `the shared package has ${name}`);
    }
    // **The copy in the package is gone.** A copy that has drifted is a second protocol,
    // and the whole point of the shared package is that there is one.
    for (const name of VENDORED) {
        const mine = await stat(path.join(root, 'src', 'acp', name))
            .then(() => true)
            .catch(() => false);
        assert.equal(mine, false, `the images still keep their own copy of ${name}`);
    }
});

test('the protocol of the images speaks the first version', () => {
    assert.equal(ACP_PROTOCOL_VERSION, 1);
});

test('the profile of the images names itself', () => {
    const profile = createImagesProfile({ config: null, cwd: root });
    assert.equal(profile.name, 'ai-image');
    assert.equal(profile.title, 'Universal-AI images');
});

test('the profile of the images offers the modes of the house', async () => {
    const profile = createImagesProfile({ config: null, cwd: root });
    const modes = await profile.modes();
    assert.equal(modes.length, IMAGES_MODES.length);
    assert.deepEqual(modes.map((mode) => mode.id), ['ask', 'plan', 'image', 'auto']);
});

test('the catalogue of the images holds its own tools', async () => {
    const profile = createImagesProfile({ config: null, cwd: root });
    const tools = await profile.tools();
    assert.ok(tools.length > 10, `the images must publish their tools, got ${tools.length}`);
    assert.ok(tools.some((tool) => tool.name === 'generate_image'));
});

test('the text of the turn goes through the sub-agent, not through the own client', async () => {
    const asked = [];
    const profile = createImagesProfile({
        config: null,
        cwd: root,
        spawn: async (args) => {
            asked.push(args);
            return { report: 'the answer of the role', stopped: 'completed' };
        },
    });
    const answer = await profile.ask({
        prompt: 'make a picture of a cat',
        session: { mode: 'plan' },
    });
    assert.equal(asked.length, 1);
    // The role is a contract of the images: the sub-agent speaks it.
    assert.equal(asked[0].role, 'planner');
    assert.ok(IMAGE_ROLE_NAMES.includes(asked[0].role));
    assert.equal(answer.text, 'the answer of the role');
    assert.equal(answer.stopReason, 'end_turn');
});

test('a sub-agent that failed is told as a refusal', async () => {
    const profile = createImagesProfile({
        config: null,
        cwd: root,
        spawn: async () => ({ report: '', stopped: 'failed' }),
    });
    const answer = await profile.ask({ prompt: 'make a picture', session: { mode: 'image' } });
    assert.equal(answer.stopReason, 'refusal');
});

test('the picture of the prompt goes to the sub-agent as a picture', async () => {
    const asked = [];
    const profile = createImagesProfile({
        config: null,
        cwd: root,
        spawn: async (args) => {
            asked.push(args);
            return { report: 'done', stopped: 'completed' };
        },
    });
    await profile.ask({
        prompt: 'what is on the picture?',
        // The блок редактора — в форме протокола.
        parts: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }],
        session: { mode: 'ask' },
    });
    assert.equal(asked.length, 1);
    // The картинка едет как картинка, а не как текст.
    const parts = asked[0].parts ?? [];
    assert.equal(parts.length, 1);
    assert.equal(parts[0].type, 'input_image');
    assert.match(parts[0].image_url, /^data:image\/png;base64,/);
});

test('the words of the prompt go to the sub-agent as notes', async () => {
    const asked = [];
    const profile = createImagesProfile({
        config: null,
        cwd: root,
        spawn: async (args) => {
            asked.push(args);
            return { report: 'done', stopped: 'completed' };
        },
    });
    await profile.ask({
        prompt: 'look at it',
        parts: [
            { type: 'text', text: 'the logo of the project' },
            { type: 'image', mimeType: 'image/png', data: 'AAAA' },
        ],
        session: { mode: 'ask' },
    });
    // The задание — в goal, слова блока — в заметках.
    assert.match(asked[0].goal, /look at it/);
    assert.match(asked[0].notes, /the logo of the project/);
    // The картинка — частью, а не словом.
    assert.ok(!(asked[0].notes ?? '').includes('data:image'));
});

test('an empty ask is answered without a call of the sub-agent', async () => {
    let called = 0;
    const profile = createImagesProfile({
        config: null,
        cwd: root,
        spawn: async () => {
            called += 1;
            return { report: '' };
        },
    });
    const answer = await profile.ask({ prompt: '   ', session: { mode: 'ask' } });
    assert.equal(called, 0);
    assert.equal(answer.text, '');
});

test('a call of a tool of the profile goes to the executor of the system', async () => {
    const calls = [];
    const profile = createImagesProfile({
        config: null,
        cwd: root,
        tools: {
            execute: async (name, args) => {
                calls.push([name, args]);
                return 'the picture';
            },
        },
    });
    const answer = await profile.call({ name: 'generate_image', arguments: { prompt: 'a cat' } });
    assert.equal(answer.ok, true);
    assert.equal(answer.output, 'the picture');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'generate_image');
});

test('a tool that failed is told as a failure', async () => {
    const profile = createImagesProfile({
        config: null,
        cwd: root,
        tools: {
            execute: async () => { throw new Error('the model is not there'); },
        },
    });
    const answer = await profile.call({ name: 'generate_image', arguments: { prompt: 'a cat' } });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /not there/);
});
