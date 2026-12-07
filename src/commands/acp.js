/**
 * @file src/commands/acp.js
 * @module commands/acp
 * @purpose `ai-image acp`: the picture agent of the house, speaking the Agent Client
 *          Protocol over stdio.
 *
 *   The editor starts this command as a child process and talks to it over stdin and
 *   stdout. The rule of the protocol is strict: **nothing goes to stdout except the ACP
 *   messages** — so the log of the service goes to stderr.
 *
 *   The agent of the command is the images system itself: its tools, the roles of the
 *   pictures as contracts, and the sub-agent that speaks them. The profile carries the
 *   difference; the protocol is the file set of the house, vendored byte for byte.
 *
 * @depends acp/server, acp/session, acp/stdio, acp/profile-images
 * @usedBy cli
 * @exports run
 * @ai.tags acp, cli, images
 * @ai.hint keep
 */

import { createAcpServer } from '@u2ai/shared/acp-server';
import { createSessionStore } from '@u2ai/shared/acp-session';
import { createAcpHouse } from '@u2ai/shared/acp-house';
import { startAcpStdio } from '@u2ai/shared/acp-stdio';
import { createImagesProfile } from '../acp/profile-images.js';

/**
 * Run the command.
 *
 * @param {{ options: object, renderer: object, config: object, cwd?: string, env?: object }} ctx
 * @returns {Promise<number>} the exit code
 */
export async function run(ctx) {
    const { config } = ctx;
    const cwd = ctx.cwd ?? process.cwd();
    const env = ctx.env ?? process.env;

    const profile = createImagesProfile({
        config,
        cwd,
        env,
        model: config?.model ?? null,
        effort: config?.reasoning?.effort ?? null,
    });

    const house = createAcpHouse({ root: cwd });

    const sessions = createSessionStore({
        root: cwd,
        cwd,
        // The сессия знает свой закон дома: состояние, история и подпись контракта.
        state: async (session, { status }) => {
            await house.writeState(session, { status });
        },
        history: async (session, entry) => {
            await house.writeHistory(session, entry);
        },
        // The сессия поднимается с диска: состояние и история приходят из закона
        // проекта.
        restore: async (session) => await house.readState(session),
        readHistory: async (session) => await house.readHistory(session),
        modes: async () => profile.modes(),
    });

    const server = createAcpServer({
        profile,
        config,
        root: cwd,
        sessions,
        name: 'ai-image',
    });

    // Транспорт: сообщения протокола — в stdout, всё остальное — в stderr.
    server.setTransport((message) => process.stdout.write(`${JSON.stringify(message)}\n`));

    const handle = startAcpStdio({ server, input: process.stdin, output: process.stdout });

    /** The end of the wait: the client closed the stream or a signal came. */
    let finish = null;
    const stop = () => {
        handle.close();
        process.stdin.off('end', stop);
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        finish?.();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    // Клиент закрыл поток — агент останавливается.
    process.stdin.once('end', stop);

    // Ждём, пока поток закроется или придёт сигнал. Ничего не пишется в stdout:
    // stdout принадлежит протоколу.
    await new Promise((resolve) => {
        finish = resolve;
        process.stdin.once('close', () => finish?.());
        process.stdin.once('end', () => finish?.());
    });
    return 0;
}
