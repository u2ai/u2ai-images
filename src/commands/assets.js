/**
 * @file src/commands/assets.js
 * @module commands/assets
 * @purpose `ai-image assets`: the library of the assets of the house — add a file, look for one,
 *          name it, remove it.
 *
 *   The library is shared: every system of the house may put a file into it and take one out
 *   of it. So the command is the door to it, and the door is the same for everybody.
 *
 *   The actions:
 *
 *   - `add <file>` — put a file into the library. The bytes are copied into it, and the
 *     index takes the name, the tags and the collection. `--store external` keeps the file
 *     where it is and only points at it.
 *   - `list` — what is in the library.
 *   - `search <text>` — what matches the words.
 *   - `show <name>` — one asset, with its tags and its path.
 *   - `tag <name> <tags>` — change the tags of an asset.
 *   - `rm <name>` — take an asset out of the library. The file stays where it is.
 *   - `restore <name>` — bring a removed asset back.
 *   - `purge <name>` — remove the file for good.
 *   - `path` — where the library lives.
 *
 * @depends assets/store, assets/tags, assets/paths, commands/common
 * @exports run
 * @ai.tags cli, assets, library
 * @ai.hint keep
 */

import path from 'node:path';
import { openAssetsStore } from '@u2ai/shared/assets-store';
import { mergeTags, tagListText } from '@u2ai/shared/assets-tags';
import { assetUsePayload } from '@u2ai/shared/assets-tools';
import { autoTagsFor } from '@u2ai/shared/assets-autotags';
import { defaultAssetsHome, assetsBlobsDir, assetsDbFile } from '@u2ai/shared/assets-paths';
import { publishAssets } from '../core/publish.js';
import { createCommandClient, reportResult, usageError } from './common.js';

/**
 * One line about an asset: the name, the kind, the frame and the tags.
 * @param {object} asset
 * @returns {string}
 */
function cardLine(asset) {
    const tags = asset.tags?.length ? ` [${asset.tags.join(', ')}]` : '';
    const frame = asset.width && asset.height ? `${asset.width}x${asset.height}` : '—';
    return `${asset.name}\t${asset.kind}\t${frame}\t${asset.bytes} B${tags}`;
}

/**
 * The answer of the library, as the model of the house wants it: a short list of the assets
 * with the path of the file of each.
 * @param {object[]} assets
 * @returns {string}
 */
function listText(assets) {
    if (!assets.length) return 'The library is empty.';
    return assets
        .map((asset) => `- ${asset.name} (${asset.kind}): ${asset.tags?.join(', ') || 'no tags'} — ${asset.path}`)
        .join('');
}

/**
 * Run the command.
 * @param {{ options: object, renderer: object, config: object, cwd: string, env?: object }} ctx
 * @returns {Promise<number>} the exit code
 */
export async function run(ctx) {
    const { options, renderer, config, cwd } = ctx;
    const env = ctx.env ?? process.env;
    const action = String(options.positionals[0] ?? 'list').trim().toLowerCase();
    const home = config?.assets?.home ?? defaultAssetsHome(env);

    if (action === 'path') {
        renderer.line('info', `Library: ${home}`);
        renderer.line('info', `Index:   ${assetsDbFile(home)}`);
        renderer.line('info', `Blobs:   ${assetsBlobsDir(home)}`);
        return 0;
    }

    const library = await openAssetsStore({ home });
    try {
        if (action === 'add') {
            const file = options.positionals[1];
            if (!file) throw usageError('Give the file: `ai-image assets add picture.png --tags logo,sign`.');
            // The tags of the model are added to the tags of the person, and only when the
            // flag says so: a paid request that nobody asked for is a surprise.
            const wanted = options.autoTags ?? config?.assets?.autoTags ?? false;
            let named = { tags: mergeTags([], options.tags ?? []), description: '' };
            if (wanted) {
                const client = await createCommandClient({ config, env, renderer, options, cwd });
                try {
                    named = await autoTagsFor({
                        client,
                        config,
                        file: path.resolve(cwd, file),
                        tags: options.tags ?? [],
                        cwd,
                    });
                } finally {
                    client.close();
                }
            }
            const asset = await library.add({
                file,
                name: options.name ?? null,
                kind: options.kind ?? null,
                store: options.store ?? config?.assets?.store ?? 'blob',
                tags: named.tags,
                collection: options.collection ?? null,
                description: named.description || options.description || '',
                cwd,
            });
            return reportResult({ options, renderer }, {
                command: 'assets',
                action,
                asset,
                text: `${asset.name} is in the library: ${asset.path}`,
            });
        }

        if (action === 'list') {
            const assets = library.list({
                kind: options.kind ?? null,
                collection: options.collection ?? null,
                limit: Number(options.limit ?? 200),
            });
            if (options.json) {
                renderer.json({ type: 'result', status: 'ok', command: 'assets', action, assets });
                return 0;
            }
            if (!assets.length) {
                renderer.line('info', 'The library is empty.');
                renderer.line('info', 'Put a file into it: ai-image assets add picture.png --tags logo,sign');
                return 0;
            }
            for (const asset of assets) renderer.line('info', `${cardLine(asset)}`);
            renderer.line('info', `Total: ${assets.length}`);
            return 0;
        }

        if (action === 'search') {
            const query = options.positionals.slice(1).join(' ').trim();
            if (!query) throw usageError('Give the words: `ai-image assets search "sign"`.');
            const assets = library.search(query, { kind: options.kind ?? null, limit: Number(options.limit ?? 20) });
            if (options.json) {
                renderer.json({ type: 'result', status: 'ok', command: 'assets', action, query, assets });
                return 0;
            }
            if (!assets.length) {
                renderer.line('info', `Nothing is found: ${query}`);
                return 1;
            }
            for (const asset of assets) renderer.line('info', `${cardLine(asset)}`);
            renderer.line('info', `Found: ${assets.length}`);
            return 0;
        }

        if (action === 'show') {
            const name = options.positionals[1];
            if (!name) throw usageError('Give the name: `ai-image assets show logo`.');
            const asset = library.get(name);
            if (!asset) {
                renderer.line('fail', `The asset is not in the library: ${name}`);
                return 1;
            }
            if (options.json) {
                renderer.json({ type: 'result', status: 'ok', command: 'assets', action, asset });
                return 0;
            }
            renderer.line('info', `${asset.name} — ${asset.kind}`);
            renderer.line('info', `Path: ${asset.path}`);
            renderer.line('info', `Tags: ${asset.tags.join(', ') || '—'}`);
            renderer.line('info', `Collection: ${asset.collection || '—'}`);
            if (asset.description) renderer.line('info', `Description: ${asset.description}`);
            return 0;
        }

        if (action === 'use') {
            const name = options.positionals[1];
            if (!name) throw usageError('Give the name: `ai-image assets use logo --mode path`.');
            const asset = library.get(name);
            if (!asset) {
                renderer.line('fail', `The asset is not in the library: ${name}`);
                return 1;
            }
            const bytes = await library.read(asset);
            const payload = assetUsePayload({
                asset,
                path: library.path(asset),
                bytes,
                mode: options.mode ?? 'path',
            });
            // The contract of the project says where the asset came from.
            await publishAssets({
                cwd,
                assets: [{ name: asset.name, path: payload.path, store: asset.store }],
            }).catch(() => null);
            if (options.json) {
                renderer.json({ type: 'result', status: 'ok', command: 'assets', action, ...payload });
                return 0;
            }
            if (payload.mode === 'path') renderer.line('info', `${payload.path}`);
            else if (payload.mode === 'url') renderer.line('info', `${payload.url}`);
            else if (payload.mode === 'base64') renderer.line('info', `${payload.base64}`);
            else renderer.line('info', `${payload.bytes} bytes of ${payload.format}`);
            return 0;
        }

        if (action === 'tag') {
            const name = options.positionals[1];
            if (!name) throw usageError('Give the name: `ai-image assets tag logo sign,dark`.');
            const asset = library.get(name);
            if (!asset) {
                renderer.line('fail', `The asset is not in the library: ${name}`);
                return 1;
            }
            const asked = options.tags ?? options.positionals.slice(2).join(',');
            const tags = mergeTags(asset.tags, asked);
            const updated = library.update(asset.id, { tags });
            return reportResult({ options, renderer }, {
                command: 'assets',
                action,
                asset: updated,
                text: `${updated.name}: ${updated.tags.join(', ') || '—'}`,
            });
        }

        if (action === 'rm' || action === 'remove') {
            const name = options.positionals[1];
            if (!name) throw usageError('Give the name: `ai-image assets rm logo`.');
            const asset = library.get(name, { includeDeleted: true });
            if (!asset) {
                renderer.line('fail', `The asset is not in the library: ${name}`);
                return 1;
            }
            const removed = library.remove(asset.id);
            return reportResult({ options, renderer }, {
                command: 'assets',
                action,
                asset: removed,
                text: `${removed.name} is out of the library. The file stays: ${removed.path}`,
            });
        }

        if (action === 'restore') {
            const name = options.positionals[1];
            if (!name) throw usageError('Give the name: `ai-image assets restore logo`.');
            const asset = library.restore(name);
            if (!asset) {
                renderer.line('fail', `The asset is not in the library: ${name}`);
                return 1;
            }
            return reportResult({ options, renderer }, {
                command: 'assets',
                action,
                asset,
                text: `${asset.name} is back in the library.`,
            });
        }

        if (action === 'purge') {
            const name = options.positionals[1];
            if (!name) throw usageError('Give the name: `ai-image assets purge logo`.');
            const result = await library.purge(name);
            if (!result.removed) {
                renderer.line('fail', `The asset is not in the library: ${name}`);
                return 1;
            }
            return reportResult({ options, renderer }, {
                command: 'assets',
                action,
                text: result.reason,
            });
        }

        if (action === 'tags') {
            const tags = library.db.tagList();
            if (options.json) {
                renderer.json({ type: 'result', status: 'ok', command: 'assets', action, tags });
                return 0;
            }
            renderer.line('info', `${tagListText(tags)}`);
            return 0;
        }

        throw usageError('Available: add | list | search | show | tag | rm | restore | purge | tags | path');
    } finally {
        library.close();
    }
}
