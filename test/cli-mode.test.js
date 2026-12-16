/**
 * @file test/cli-mode.test.js
 * @module test/cli-mode
 * @purpose The mode of the text work: the smart mode goes through the sub-agent, and the
 *          direct mode goes through the own client of the package.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseArgv } from '../src/cli.js';
import { modeOf, describeMode, TEXT_MODES } from '../src/agent/text-mode.js';
import { withTextBridge } from '../src/agent/text-bridge.js';
import { startFakeApi } from './helpers/fake-api.js';

test('the flags of the mode are read', () => {
    assert.equal(parseArgv(['process', 'a fox']).textMode, 'auto');
    assert.equal(parseArgv(['process', 'a fox', '--direct']).textMode, 'direct');
    assert.equal(parseArgv(['process', 'a fox', '--subagent']).textMode, 'subagent');
    // The `--mode` flag of a command is not the mode of the text work.
    assert.equal(parseArgv(['assets', 'use', 'logo', '--mode', 'url']).mode, 'url');
    assert.equal(parseArgv(['assets', 'use', 'logo', '--mode', 'url']).textMode, 'auto');
});

test('the mode of the run is the decision of the flags and of the config', () => {
    assert.equal(modeOf({ mode: 'direct' }), 'direct');
    assert.equal(modeOf({ mode: 'subagent' }), 'subagent');
    assert.equal(modeOf({}), 'auto');
    assert.equal(modeOf({ config: { subagent: { mode: 'direct' } } }), 'direct');
    // The config may switch the sub-agent off entirely.
    assert.equal(modeOf({ config: { subagent: { enabled: false } } }), 'direct');
    assert.deepEqual(Object.keys(TEXT_MODES).sort(), ['auto', 'direct', 'subagent']);
});

test('the description of the mode says which way the text work went', () => {
    assert.match(describeMode('direct'), /own client/);
    assert.match(describeMode('subagent'), /sub-agent/);
});

/** The client of the pictures: it answers with the text it is given. */
function clientOf(text = '{"purpose":"generate"}') {
    return {
        responses: {
            async create(request) {
                return { status: 'completed', output_text: text, output: [] };
            },
            text(answer) {
                return String(answer?.output_text ?? '');
            },
        },
        images: {},
    };
}

test('the bridge leaves a request without a contract alone', async () => {
    let asked = 0;
    const client = {
        responses: {
            async create() {
                asked += 1;
                return { status: 'completed', output_text: 'the answer of the package' };
            },
            text(answer) {
                return String(answer?.output_text ?? '');
            },
        },
    };
    const bridged = withTextBridge({ client, mode: 'auto' });
    const answer = await bridged.client.responses.create({ model: 'm', input: 'a question' });
    assert.equal(asked, 1);
    assert.equal(answer.output_text, 'the answer of the package');
});

test('the direct mode never asks the sub-agent', async () => {
    let asked = 0;
    const client = {
        responses: {
            async create() {
                asked += 1;
                return { status: 'completed', output_text: 'the answer of the package' };
            },
            text(answer) {
                return String(answer?.output_text ?? '');
            },
        },
    };
    const bridged = withTextBridge({ client, mode: 'direct' });
    await bridged.client.responses.create({
        model: 'm',
        input: 'a question',
        contract: { role: 'planner', schema: { type: 'object' }, schemaName: 'strategy' },
    });
    assert.equal(asked, 1);
    assert.equal(bridged.mode, 'direct');
});

test('the bridge asks the sub-agent when the contract is named', async () => {
    // The sub-agent of the house answers the role: the answer comes back as the object of
    // the schema, and the house reads it the way it reads every answer.
    const api = await startFakeApi([
        {
            type: 'function_call',
            name: 'strategy',
            arguments: { purpose: 'generate', size: null },
        },
    ]);
    try {
        const client = {
            responses: {
                async create(request) {
                    // The own client of the package is not asked when the sub-agent answers.
                    if (!request.contract) throw new Error('the own client was asked');
                    return { status: 'completed', output_text: '' };
                },
                text(answer) {
                    return String(answer?.output_text ?? '');
                },
            },
        };
        const bridged = withTextBridge({
            client,
            config: { model: 'openai/gpt-6.2-sol', baseURL: api.url, apiKey: 'test-key' },
            mode: 'auto',
        });
        const answer = await bridged.client.responses.create({
            model: 'openai/gpt-6.2-sol',
            input: [{ type: 'input_text', text: 'Plan the run.' }],
            contract: {
                role: 'planner',
                schema: {
                    type: 'object',
                    properties: { purpose: { type: 'string' }, size: { type: ['string', 'null'] } },
                    required: ['purpose', 'size'],
                    additionalProperties: false,
                },
                schemaName: 'strategy',
            },
        });
        assert.equal(bridged.mode, 'subagent');
        const data = JSON.parse(answer.output_text);
        assert.equal(data.purpose, 'generate');
        assert.deepEqual(bridged.notes, []);
    } finally {
        api.stop();
    }
});
