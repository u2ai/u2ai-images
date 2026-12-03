/**
 * @file test/text-model-moved.test.js
 * @module test/text-model-moved
 * @purpose The images system has no text models of its own: every text request goes through
 *          the sub-agent, and every request of a role carries the contract of that role.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

/** The files of the source of the package. */
async function sourcesOf(dir = SRC) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...await sourcesOf(full));
            continue;
        }
        if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

test('every text request of the package carries the contract of its role', async () => {
    // The one place that talks to the API of the text is the bridge: it is the executor of
    // the sub-agent. Every other place names the role it speaks.
    const allowed = new Set(['src/agent/text-bridge.js', 'src/agent/worker.js']);
    const offenders = [];
    for (const file of await sourcesOf()) {
        const relative = path.relative(ROOT, file).split(path.sep).join('/');
        if (allowed.has(relative)) continue;
        const text = await readFile(file, 'utf8');
        if (!text.includes('responses.create')) continue;
        // The request of a role names the contract of that role.
        if (!text.includes('contract:')) {
            offenders.push(relative);
        }
    }
    assert.deepEqual(offenders, [], 'a text request without a contract of a role');
});

test('the bridge asks the sub-agent and falls back to the own client', async () => {
    const text = await readFile(path.join(SRC, 'agent', 'text-bridge.js'), 'utf8');
    assert.match(text, /runSubAgent|spawn/);
    // The way back: the own client of the package is still there.
    assert.match(text, /own\(wire, options\)/);
});
