/**
 * @file test/subagent.test.js
 * @module test/subagent
 * @purpose The images hand their work to a sub-agent: the spec, the namespace and the answer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseFromModel } from '@u2ai/shared/model-format';
import { createImageSpawner, imageRoleNames, imageSubagentNote } from '../src/agent/subagent.js';
import { createImageExecutor } from '../src/agent/executor.js';
import { IMAGES_NAMESPACE, IMAGE_ROLES } from '../src/roles/contracts.js';
import { startFakeApi } from './helpers/fake-api.js';

/** The toolset of the pictures: one tool that answers an object. */
function toolsOf(answer = { files: ['.ai/assets/fox.png'], model: 'm', route: 'images' }) {
    return {
        async execute(name) {
            if (name === 'generate_image') return answer;
            throw new Error(`The tool ${name} is not known.`);
        },
        toolNames() {
            return ['generate_image'];
        },
    };
}

test('the roles of the images are the roles a sub-agent may inherit', () => {
    assert.ok(imageRoleNames.length > 0);
    for (const name of imageRoleNames) {
        assert.ok(IMAGE_ROLES[name]);
    }
});

test('the note of the hand-over says what the sub-agent is', () => {
    const note = imageSubagentNote(imageRoleNames);
    assert.match(note, /sub-agent/);
    assert.equal(imageSubagentNote([]), '');
});

test('the executor answers with the data of the object of the tool in the format of the model', async () => {
    const executor = createImageExecutor({ tools: toolsOf() });
    const answer = await executor.execute('generate_image', { prompt: 'a fox' });
    assert.equal(typeof answer, 'string');
    const parsed = parseFromModel(answer);
    assert.equal(parsed.ok, true, parsed.error ?? '');
    const data = parsed.value;
    assert.deepEqual(data.files, ['.ai/assets/fox.png']);
    assert.equal(data.model, 'm');
});

test('the executor names a tool that is not there', async () => {
    const executor = createImageExecutor({ tools: null });
    await assert.rejects(() => executor.execute('generate_image', {}), /not available/);
});

test('the specs of the tools of the images are the whole catalogue', () => {
    const executor = createImageExecutor({ tools: toolsOf(), config: null });
    const specs = executor.specs({});
    assert.ok(specs.length > 0);
    const names = specs.map((spec) => spec.name);
    assert.ok(names.includes('generate_image'));
    assert.ok(names.includes('crop_image'));
});

test('the sub-agent of the images gets the contract of the role and the tools of the system', async () => {
    // The API answers with the call of the schema: the answer of the role is the object
    // of the contract of the planner.
    const api = await startFakeApi([
        {
            type: 'function_call',
            name: 'strategy',
            arguments: { purpose: 'generate', size: null, resolution: null, format: 'png', background: 'auto', alphaMode: 'auto', crop: null, pad: null, vectorize: false, reuse: null, rationale: 'a plain generation' },
        },
    ]);
    try {
        const spawn = createImageSpawner({
            cwd: process.cwd(),
            tools: toolsOf(),
            model: 'openai/gpt-6.2-sol',
            baseURL: api.url,
            apiKey: 'test-key',
        });
        const answer = await spawn({ role: 'planner', goal: 'Plan the run.', reason: 'the task' });

        // The answer of the role is the object of its schema.
        assert.equal(answer.ok, true);
        assert.equal(answer.data?.purpose, 'generate');
        assert.deepEqual(answer.problems, []);

        // The request of the thread carries the tools of the images **with their schemas**,
        // and the contract of the role travels as the tool of the answer.
        const request = api.requests[0] ?? {};
        const tools = request.tools ?? [];
        const generate = tools.find((tool) => tool.name === 'generate_image');
        assert.ok(generate, 'the tool of the pictures is not in the request');
        assert.ok(generate.description.length > 10);
        assert.ok(generate.parameters?.properties?.prompt, 'the schema of the arguments is missing');
        // The contract of the role is the tool of the answer: the model calls it with the
        // object of the schema.
        const strategy = tools.find((tool) => tool.name === 'strategy');
        assert.ok(strategy, 'the contract of the role is not in the request');
        assert.equal(strategy.strict, true);
        assert.ok(strategy.parameters?.properties?.purpose);

        // The instructions of the contract are spoken by the model.
        assert.match(String(request.instructions ?? ''), /planner of a picture run/);
    } finally {
        api.stop();
    }
});

test('the answer of the role that does not fit the contract is named', async () => {
    const api = await startFakeApi([
        { type: 'function_call', name: 'strategy', arguments: { purpose: 'generate' } },
    ]);
    try {
        const spawn = createImageSpawner({
            cwd: process.cwd(),
            tools: toolsOf(),
            model: 'openai/gpt-6.2-sol',
            baseURL: api.url,
            apiKey: 'test-key',
        });
        const answer = await spawn({ role: 'planner', goal: 'Plan the run.' });
        assert.equal(answer.data, null);
        assert.ok(answer.problems.length > 0);
    } finally {
        api.stop();
    }
});

test('a role the house does not know is refused before the thread starts', async () => {
    const spawn = createImageSpawner({ cwd: process.cwd(), tools: toolsOf() });
    await assert.rejects(() => spawn({ role: 'nope', goal: 'Do it.' }), /неизвестная роль/);
    await assert.rejects(() => spawn({ role: 'planner', goal: '' }), /задача пуста/);
});
