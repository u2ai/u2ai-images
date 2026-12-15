/**
 * @file test/worker.test.js
 * @module test/worker
 * @purpose Tests of the internal worker: its operator channel, its protocol and its child process.
 * @depends node:test, node:assert, node:fs/promises, cli/protocol, cli/worker, tui/app, tui/worker-client
 * @ai.tags test, worker, ipc
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWorkerFrame, WORKER_FRAME, isWorkerFrame, WORKER_PROTOCOL_VERSION } from '@u2ai/shared/cli-protocol';
import { createTuiApp } from '@u2ai/shared/tui-app';
import { createWorkerInput } from '../src/cli/worker.js';
import { createWorkerClient, WORKER_PATH } from '../src/tui/worker-client.js';

/**
 * A terminal for the test: it remembers what was written and keeps the handlers of the keys.
 * @returns {{ term: object, handlers: Map<string, Function>, writes: string[] }}
 */
function fakeTerminal() {
    const handlers = new Map();
    const writes = [];
    const record = (text) => {
        const line = String(text);
        writes.push(line);
        return line;
    };
    const term = Object.assign(record, {
        width: 100,
        height: 30,
        fullscreen() {},
        grabInput() {},
        clear() {},
        moveTo() {},
        eraseLineAfter() {},
        hideCursor() {},
        on(name, handler) { handlers.set(name, handler); },
        off(name) { handlers.delete(name); },
        bold: record,
        dim: record,
    });
    return { term, handlers, writes };
}

test('a protocol frame carries its version and only a known kind', () => {
    const frame = createWorkerFrame(WORKER_FRAME.ready, { pid: 42 });
    assert.equal(frame.v, WORKER_PROTOCOL_VERSION);
    assert.equal(frame.type, 'ready');
    assert.equal(frame.pid, 42);
    assert.equal(isWorkerFrame(frame), true);
    assert.equal(isWorkerFrame({ v: 99, type: 'ready' }), false);
    assert.throws(() => createWorkerFrame('unknown'), /Unknown protocol frame/);
});

test('the worker operator channel keeps steering, questions, skips and quit apart', async () => {
    const frames = [];
    const input = createWorkerInput({ send: (frame) => frames.push(frame) });

    input.receive(createWorkerFrame(WORKER_FRAME.input, { text: 'draw a logo' }));
    assert.deepEqual(input.takeSteering(), ['draw a logo']);

    input.setLocation({ stage: 'generate', role: 'processor', model: 'test/model', effort: 'high' });
    assert.equal(frames.at(-1).type, 'status');
    assert.equal(frames.at(-1).location.role, 'processor');
    assert.equal(frames.at(-1).location.model, 'test/model');

    const answer = input.askUser('Which picture?');
    const question = frames.at(-1);
    assert.equal(question.type, 'question');
    assert.equal(question.kind, 'ask_user');
    assert.equal(input.receive(createWorkerFrame(WORKER_FRAME.answer, { id: question.id, text: 'logo.png' })), true);
    assert.equal(await answer, 'logo.png');

    input.receive(createWorkerFrame(WORKER_FRAME.command, { name: 'skip', target: 'generate' }));
    assert.equal(input.takePendingSkips({ namedOnly: true })[0].target, 'generate');

    input.receive(createWorkerFrame(WORKER_FRAME.command, { name: 'quit' }));
    assert.equal(input.shouldQuit(), true);
    input.close();
});

test('the worker is a child process with a ready frame, live output and a result', async () => {
    const frames = [];
    const logs = [];
    const client = createWorkerClient({
        args: ['purpose'],
        onFrame: (frame) => frames.push(frame),
        onLog: (line) => logs.push(line),
    });
    const exit = await client.finished;

    assert.equal(exit.code, 0);
    assert.equal(frames[0].type, 'ready');
    assert.equal(frames.at(-1).type, 'result');
    assert.equal(frames.at(-1).code, 0);
    assert.ok(logs.some((item) => item.stream === 'stdout'));
});

test('the shell of the package watches its own worker and speaks its own name', async () => {
    // The shell of the house is shared, and the worker it starts belongs to the package.
    // The entry of the shell has to name the worker: the default of the shell is the
    // worker of the shared package, and that file does not exist. And it names itself.
    const entry = await readFile(new URL('../src/tui/cli.js', import.meta.url), 'utf8');
    assert.match(entry, /worker:\s*WORKER_PATH/, 'the shell does not name its own worker');
    assert.match(entry, /name:\s*'ai-image'/, 'the shell does not name itself');

    // And the real shell runs the real worker of the package to its end.
    const { term, handlers, writes } = fakeTerminal();
    const app = createTuiApp({ term, args: ['purpose'], command: 'purpose', worker: WORKER_PATH, name: 'ai-image' });
    const result = await app.run();

    assert.equal(result.code, 0);
    assert.ok(writes.some((line) => line.includes('ai-image · purpose')), 'the header does not name the package');
    assert.ok(!writes.some((line) => line.includes('ai-webdev')), 'the header names another package');
    assert.ok(result.outputs.some((item) => item.line.length > 0));
    assert.equal(handlers.size, 0);
});
