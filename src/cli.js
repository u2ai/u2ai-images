/**
 * @file src/cli.js
 * @module cli
 * @purpose Parse argv, dispatch one command, and map failures to process exit codes.
 * @depends node:util, node:module, node:url, config, cli/compatibility, cli/renderer, help
 * @exports parseArgv, main, configOverrides
 * @ai.tags cli, dispatch
 * @ai.hint keep
 */
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { loadConfig } from './config.js';
import { checkNodeVersion, exitCodeFor } from './cli/compatibility.js';
import { createRenderer, createPlainRenderer, detectMode } from './cli/renderer.js';
import { COMMANDS, HELP, commandNames, helpFor } from './help.js';
import { keyForBackend } from './openai/backend-key.js';
import { isApimartHost } from './openai/apimart.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

/**
 * Parse the arguments of `ai-image`.
 *
 * The command is the first positional; everything after it belongs to the command. The flags
 * are the same for every command, so one parser serves them all — a command that does not know
 * a flag simply does not read it.
 * @param {string[]} argv
 * @returns {object} the normalized options
 */
export function parseArgv(argv) {
    const parsed = parseArgs({
        options: {
            config: { type: 'string', short: 'c' },
            out: { type: 'string', short: 'o' },
            'out-dir': { type: 'string' },
            model: { type: 'string', short: 'm' },
            'image-model': { type: 'string' },
            'base-url': { type: 'string' },
            'api-key': { type: 'string' },
            'key-env': { type: 'string' },
            effort: { type: 'string' },
            summary: { type: 'string' },
            quality: { type: 'string' },
            complexity: { type: 'string' },
            purpose: { type: 'string' },
            size: { type: 'string' },
            resolution: { type: 'string' },
            format: { type: 'string' },
            background: { type: 'string' },
            seed: { type: 'string' },
            compression: { type: 'string' },
            frames: { type: 'string' },
            'frame-duration': { type: 'string' },
            mask: { type: 'string' },
            count: { type: 'string', short: 'n' },
            reference: { type: 'string', multiple: true },
            image: { type: 'string' },
            engine: { type: 'string' },
            'alpha-mode': { type: 'string' },
            subject: { type: 'string' },
            prompt: { type: 'string' },
            attempts: { type: 'string' },
            x: { type: 'string' },
            y: { type: 'string' },
            width: { type: 'string' },
            height: { type: 'string' },
            trim: { type: 'boolean', default: false },
            smart: { type: 'boolean', default: false },
            aspect: { type: 'string' },
            focus: { type: 'string' },
            fuzz: { type: 'string' },
            'transparent-only': { type: 'boolean', default: false },
            rows: { type: 'string' },
            cols: { type: 'string' },
            mode: { type: 'string' },
            color: { type: 'string' },
            layout: { type: 'string' },
            frame: { type: 'string' },
            gap: { type: 'string' },
            fit: { type: 'string' },
            blend: { type: 'string' },
            opacity: { type: 'string' },
            anchor: { type: 'string' },
            extend: { type: 'boolean', default: false },
            labels: { type: 'boolean', default: false },
            'max-side': { type: 'string' },
            factor: { type: 'string' },
            scale: { type: 'string' },
            kind: { type: 'string' },
            tags: { type: 'string' },
            name: { type: 'string' },
            collection: { type: 'string' },
            store: { type: 'string' },
            description: { type: 'string' },
            limit: { type: 'string' },
            'auto-tags': { type: 'boolean', default: false },
            filter: { type: 'string' },
            radius: { type: 'string' },
            amount: { type: 'string' },
            brightness: { type: 'string' },
            saturation: { type: 'string' },
            hue: { type: 'string' },
            json: { type: 'boolean', default: false },
            quiet: { type: 'boolean', default: false },
            headless: { type: 'boolean', default: false },
            ascii: { type: 'boolean', default: false },
            'dry-run': { type: 'boolean', default: false },
            batch: { type: 'boolean', default: false },
            'batch-fetch': { type: 'boolean', default: false },
            direct: { type: 'boolean', default: false },
            subagent: { type: 'boolean', default: false },
            // The форма ответа команды `b64`: url | base64 | bytes.
            as: { type: 'string' },
            lossless: { type: 'boolean', default: false },
            verbose: { type: 'boolean', short: 'v', default: false },
            help: { type: 'boolean', short: 'h', default: false },
            version: { type: 'boolean', default: false },
        },
        strict: false,
        allowPositionals: true,
        args: argv,
    });

    const positionals = parsed.positionals.map((value) => String(value));
    const command = positionals.shift() ?? '';
    const count = Number.parseInt(parsed.values.count ?? '1', 10);

    return {
        command,
        positionals,
        configPath: parsed.values.config ?? null,
        out: parsed.values.out ?? null,
        outDir: parsed.values['out-dir'] ?? null,
        model: parsed.values.model ?? null,
        imageModel: parsed.values['image-model'] ?? null,
        baseURL: parsed.values['base-url'] ?? null,
        apiKey: parsed.values['api-key'] ?? null,
        keyEnv: parsed.values['key-env'] ?? null,
        effort: parsed.values.effort ?? null,
        summary: parsed.values.summary ?? null,
        quality: parsed.values.quality ?? null,
        complexity: parsed.values.complexity ?? null,
        purpose: parsed.values.purpose ?? null,
        size: parsed.values.size ?? null,
        resolution: parsed.values.resolution ?? null,
        format: parsed.values.format ?? null,
        background: parsed.values.background ?? null,
        seed: parsed.values.seed ?? null,
        compression: parsed.values.compression ?? null,
        frames: parsed.values.frames ?? null,
        frameDuration: parsed.values['frame-duration'] ?? null,
        mask: parsed.values.mask ?? null,
        count: Number.isSafeInteger(count) && count > 0 ? count : 1,
        references: parsed.values.reference ?? [],
        image: parsed.values.image ?? null,
        engine: parsed.values.engine ?? null,
        alphaMode: parsed.values['alpha-mode'] ?? null,
        subject: parsed.values.subject ?? null,
        prompt: parsed.values.prompt ?? null,
        attempts: parsed.values.attempts ?? null,
        x: parsed.values.x ?? null,
        y: parsed.values.y ?? null,
        width: parsed.values.width ?? null,
        height: parsed.values.height ?? null,
        trim: parsed.values.trim === true,
        smart: parsed.values.smart === true,
        aspect: parsed.values.aspect ?? null,
        focus: parsed.values.focus ?? null,
        fuzz: parsed.values.fuzz ?? null,
        transparentOnly: parsed.values['transparent-only'] === true,
        rows: parsed.values.rows ?? null,
        cols: parsed.values.cols ?? null,
        mode: parsed.values.mode ?? null,
        // The форма ответа команды `b64`: url | base64 | bytes.
        as: parsed.values.as ?? null,
        lossless: parsed.values.lossless === true,
        color: parsed.values.color ?? null,
        layout: parsed.values.layout ?? null,
        frame: parsed.values.frame ?? null,
        gap: parsed.values.gap ?? null,
        fit: parsed.values.fit ?? null,
        blend: parsed.values.blend ?? null,
        opacity: parsed.values.opacity ?? null,
        anchor: parsed.values.anchor ?? null,
        extend: parsed.values.extend === true,
        labels: parsed.values.labels === true,
        maxSide: parsed.values['max-side'] ?? null,
        factor: parsed.values.factor ?? null,
        scale: parsed.values.scale ?? null,
        kind: parsed.values.kind ?? null,
        tags: parsed.values.tags ?? null,
        name: parsed.values.name ?? null,
        collection: parsed.values.collection ?? null,
        store: parsed.values.store ?? null,
        description: parsed.values.description ?? null,
        limit: parsed.values.limit ?? null,
        autoTags: parsed.values['auto-tags'] === true,
        filter: parsed.values.filter ?? null,
        radius: parsed.values.radius ?? null,
        amount: parsed.values.amount ?? null,
        brightness: parsed.values.brightness ?? null,
        saturation: parsed.values.saturation ?? null,
        hue: parsed.values.hue ?? null,
        args: positionals,
        flags: {
            json: parsed.values.json === true,
            quiet: parsed.values.quiet === true,
            headless: parsed.values.headless === true,
            ascii: parsed.values.ascii === true,
            verbose: parsed.values.verbose === true,
            help: parsed.values.help === true,
            version: parsed.values.version === true,
        },
        json: parsed.values.json === true,
        dryRun: parsed.values['dry-run'] === true,
        batch: parsed.values.batch === true,
        batchFetch: parsed.values['batch-fetch'] === true,
        // The mode of the text work: 'auto' (the smart mode — through the sub-agent),
        // 'direct' (the own client of the package) or 'subagent' (the sub-agent only).
        // It is NOT the `--mode` flag: `mode` above belongs to the command (compare, fit,
        // assets use, …).
        textMode: parsed.values.direct === true
            ? 'direct'
            : (parsed.values.subagent === true ? 'subagent' : 'auto'),
        verbose: parsed.values.verbose === true,
        help: parsed.values.help === true,
        version: parsed.values.version === true,
    };
}

/**
 * Load the module that runs one command.
 * @param {string} name
 * @returns {Promise<Function>}
 */
async function loadCommand(name) {
    return await import(`./commands/${name}.js`);
}

/**
 * The number of a flag: null when the flag is absent, the number when it is one. A broken value
 * stays broken (NaN) — the validation of the configuration is the one that names it.
 * @param {string|null|undefined} value
 * @returns {number|null}
 */
function flagNumber(value) {
    if (value === null || value === undefined) return null;
    const text = String(value).trim();
    if (!text) return null;
    return Number(text);
}

/**
 * The configuration fields the flags of the command override.
 *
 * Only the flags that were actually given are passed on: an empty flag must
 * not overwrite the value of the configuration with `null`.
 * @param {object} options
 * @returns {object}
 */
export function configOverrides(options) {
    const overrides = {};
    const image = {};
    const reasoning = {};
    if (options.model) overrides.model = options.model;
    if (options.imageModel) overrides.imageModel = options.imageModel;
    if (options.effort) reasoning.effort = options.effort;
    if (options.summary) reasoning.summary = options.summary;
    if (Object.keys(reasoning).length) overrides.reasoning = reasoning;
    if (options.size) image.size = options.size;
    if (options.resolution) image.resolution = options.resolution;
    if (options.format) image.format = options.format;
    if (options.background) image.background = options.background;
    // `--complexity` is the old name of `--quality`: the flag writes the canonical field.
    if (options.quality) image.quality = options.quality;
    else if (options.complexity) image.quality = options.complexity;
    if (options.seed !== null && options.seed !== undefined) image.seed = flagNumber(options.seed);
    if (options.compression !== null && options.compression !== undefined) {
        image.outputCompression = flagNumber(options.compression);
    }
    if (options.frames !== null && options.frames !== undefined) image.frameCount = flagNumber(options.frames);
    if (options.frameDuration !== null && options.frameDuration !== undefined) {
        image.frameDurationMs = flagNumber(options.frameDuration);
    }
    if (options.mask) image.mask = options.mask;
    if (options.attempts !== null && options.attempts !== undefined) {
        image.attempts = flagNumber(options.attempts);
    }
    if (options.purpose) image.purpose = options.purpose;
    if (options.engine) image.rasterEngine = options.engine;
    if (options.alphaMode) image.alphaMode = options.alphaMode;
    if (options.outDir) image.outputDir = options.outDir;
    if (Object.keys(image).length) overrides.image = image;
    // The batch route is two-phase: `--batch` submits the requests and stops, `--batch-fetch`
    // takes the answers and goes on.
    if (options.batch) overrides.batch = { enabled: true, mode: 'submit' };
    if (options.batchFetch) overrides.batch = { enabled: true, mode: 'fetch' };
    return overrides;
}

/**
 * Apply the host that the operator named to the loaded configuration.
 *
 * `--base-url` says which host serves the request, so the pools of the run are replaced by
 * that one host and to nowhere else. The key of the host is found here, where the
 * configuration of the house is already known: the flag itself, the variable the operator
 * names, the entry of the configuration with the same address, or the variable the address
 * suggests.
 *
 * The configuration is not rewritten on the disk: the change lives in this run only.
 * @param {{ config: object, options: object, env?: object }} ctx
 * @returns {object} the configuration of the run
 */
export function applyBackendOverride({ config, options, env = process.env }) {
    const asked = String(options.baseURL ?? '').trim();
    if (!asked) {
        // The key alone, without a host: the primary host of the configuration keeps the run.
        const key = String(options.apiKey ?? '').trim();
        return key ? { ...config, apiKey: key } : config;
    }
    const baseURL = asked.replace(/\/+$/, '');
    const key = keyForBackend({
        baseURL,
        apiKey: options.apiKey,
        keyEnv: options.keyEnv,
        config,
        env,
    });
    const entry = { baseURL, ...(key ? { apiKey: key } : {}) };
    // The host of another protocol keeps its own way of answering: the picture route is its
    // own, and the text route of the house stays where it was. A provider that speaks only
    // the language of pictures cannot answer the brief of the editor.
    const foreign = isApimartHost(baseURL);
    return {
        ...config,
        baseURL,
        ...(key ? { apiKey: key } : {}),
        backends: foreign ? config.backends : [entry],
        imagesBackends: [entry],
        backendUrls: foreign ? config.backendUrls : [baseURL],
    };
}

/**
 * Main entry point: parse the arguments, run the command, map the failure to an exit code.
 *
 * The renderer and the operator channel may come from the worker: the graphical shell
 * runs the same command in its own process and listens to the events over the protocol.
 * @param {string[]} argv
 * @param {{ renderer?: object|null, input?: object|null }} [options]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv = process.argv.slice(2), { renderer: given = null, input = null } = {}) {
    const wantsHelp = argv.includes('--help') || argv.includes('-h');
    if (argv.includes('--version')) {
        console.log(pkg.version);
        return 0;
    }

    const runtime = checkNodeVersion();
    if (!runtime.ok) {
        console.error(`Node.js ${runtime.required} is required, this is ${runtime.version}.`);
        return 1;
    }

    const options = parseArgv(argv);
    if (wantsHelp || options.help) {
        // `ai-image <command> --help` and `ai-image help <command>` show the help of that
        // command; without a command (or of `help`) the whole table.
        const target = options.command && options.command !== 'help'
            ? options.command
            : (options.command === 'help' ? options.positionals[0] ?? null : null);
        if (target) {
            const text = helpFor(target);
            if (!text) {
                console.error(`Unknown command "${target}". Run \`ai-image --help\` for the list.`);
                return 2;
            }
            console.log(text);
            return 0;
        }
        console.log(HELP);
        return 0;
    }
    if (!options.command) {
        console.error('No command. Run `ai-image --help` for the list.');
        return 2;
    }
    if (options.command === 'help') {
        const target = options.positionals[0] ?? null;
        const text = target ? helpFor(target) : HELP;
        if (!text) {
            console.error(`Unknown command "${target}". Run \`ai-image --help\` for the list.`);
            return 2;
        }
        console.log(text);
        return 0;
    }
    if (!commandNames().includes(options.command)) {
        console.error(`Unknown command "${options.command}". Run \`ai-image --help\` for the list.`);
        return 2;
    }

    const renderer = given ?? (detectMode() === 'tty'
        ? createRenderer({ verbose: options.verbose })
        : createPlainRenderer({ verbose: options.verbose }));

    let command;
    try {
        command = await loadCommand(options.command);
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            console.error(`The command "${options.command}" is not available in this build yet.`);
            return 2;
        }
        throw error;
    }

    // The config command loads the configuration itself: it has to work when
    // the configuration on the disk is broken, or there would be no way to fix it.
    let config = null;
    if (options.command !== 'config') {
        try {
            config = await loadConfig({
                configPath: options.configPath,
                overrides: configOverrides(options),
                cwd: process.cwd(),
            });
            config = applyBackendOverride({ config, options, env: process.env });
        } catch (error) {
            const message = error?.message ?? String(error);
            if (options.json) {
                renderer.json({ type: 'result', status: 'failed', error: { message } });
            } else {
                renderer.line('fail', message);
            }
            return 2;
        }
    }

    try {
        return await command.run({
            options,
            renderer,
            cwd: process.cwd(),
            command: options.command,
            config,
            env: process.env,
            stdin: process.stdin,
        });
    } catch (error) {
        if (error?.name === 'AbortError') {
            console.error('Aborted.');
            return 130;
        }
        // The batch is out: the answers are not here yet, and the run waits for them.
        if (error?.code === 'BATCH_SUBMITTED') {
            const id = error?.details?.batchId ?? '';
            console.error(`The batch ${id ? `${id} ` : ''}was submitted — the answers are not here yet. `
                + 'Run the same command with --batch-fetch.');
            return 2;
        }
        // The batch is not done yet: the run has to be repeated later.
        if (error?.code === 'BATCH_NOT_READY') {
            console.error(error?.message ?? 'The batch is not ready yet.');
            return 3;
        }
        const message = error?.message ?? String(error);
        if (options.json) {
            renderer.json({ type: 'result', status: 'failed', error: { message } });
        } else {
            renderer.line('fail', message);
        }
        return exitCodeFor(error);
    }
}
