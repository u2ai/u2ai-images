/**
 * @file src/openai/backend-key.js
 * @module openai/backend-key
 * @purpose The key of a host that the operator names on the command line.
 *
 *   `--base-url` says which host serves the request, and the key of that host has to be found
 *   somewhere: in the flag itself (`--api-key`), in the named variable of the system
 *   (`--key-env`), in the entry of the configuration that carries the same address, or in the
 *   variable that the address itself suggests (`APIMART_API_KEY` for `api.apimart.ai`).
 *
 *   The order is fixed, and the explicit answers win: a flag is a choice of the operator, and
 *   the configuration is a promise the house made earlier.
 *
 * @depends openai/apimart
 * @usedBy cli
 * @exports keyEnvFor, findBackendKey, keyForBackend
 * @ai.tags openai, backends, config
 * @ai.hint pure
 */

import { isApimartHost } from './apimart.js';

/**
 * The name of the variable of the key for one address.
 *
 * The name is guessed from the host: the parts of the name that are not `api`, `v1` or `com`
 * make the word, and the name of the word in upper case with `_API_KEY` at the end is the
 * variable. `api.apimart.ai` → `APIMART_API_KEY`, `routerai.ru` → `ROUTERAI_API_KEY`.
 * @param {string|null|undefined} baseURL
 * @returns {string|null} the name of the variable, or null when the address names none
 * @exports
 * @ai.hint pure
 */
export function keyEnvFor(baseURL) {
    const text = String(baseURL ?? '').trim();
    if (!text) return null;
    let host = text;
    try {
        host = new URL(text).hostname;
    } catch {
        // A bare address without a scheme: the parts of the path still name the host.
        host = text.replace(/^[a-z]+:\/\//i, '').split('/')[0];
    }
    const words = host
        .toLowerCase()
        .split(/[.\-_:]+/)
        .filter((part) => part && part !== 'api' && part !== 'v1' && part !== 'v2' && part !== 'com'
            && part !== 'www' && part !== 'ru' && part !== 'ai' && !/^\d+$/.test(part));
    if (!words.length) return null;
    const name = words.map((word) => word.toUpperCase()).join('_');
    return `${name}_API_KEY`;
}

/**
 * The key of one host, as the configuration and the environment know it.
 *
 * The entry of the configuration that carries the same address is the promise of the house:
 * it names the key inline or names the variable of the system that carries it.
 * @param {{ baseURL: string, config?: object|null, env?: object }} options
 * @returns {string|null}
 * @exports
 * @ai.hint pure
 */
export function findBackendKey({ baseURL, config = null, env = process.env } = {}) {
    const wanted = String(baseURL ?? '').trim().replace(/\/+$/, '');
    if (!wanted) return null;
    const pools = [...(config?.imagesBackends ?? []), ...(config?.backends ?? [])];
    for (const entry of pools) {
        const address = String(entry?.baseURL ?? '').trim().replace(/\/+$/, '');
        if (!address || address !== wanted) continue;
        // The key of the entry itself.
        const inline = entry?.apiKey;
        if (typeof inline === 'string' && inline.trim()) return inline.trim();
        // The variable of the system that the entry names.
        const name = entry?.env;
        if (typeof name === 'string' && name) {
            const value = env?.[name];
            if (typeof value === 'string' && value.trim()) return value.trim();
        }
    }
    return null;
}

/**
 * The key of the host that the operator named.
 *
 * The order of the search:
 *
 *   1. `--api-key` — the key of the operator, given right here;
 *   2. `--key-env` — the variable of the system the operator names;
 *   3. the entry of the configuration with the same address — the promise of the house;
 *   4. the variable the address suggests — the guess of the house.
 *
 * @param {{ baseURL: string, apiKey?: string|null, keyEnv?: string|null,
 *   config?: object|null, env?: object }} options
 * @returns {string|null} the key, or null when no source names one
 * @exports
 * @ai.hint pure
 */
export function keyForBackend({ baseURL, apiKey = null, keyEnv = null, config = null, env = process.env } = {}) {
    const explicit = String(apiKey ?? '').trim();
    if (explicit) return explicit;
    const named = String(keyEnv ?? '').trim();
    if (named) {
        const value = env?.[named];
        if (typeof value === 'string' && value.trim()) return value.trim();
        return null;
    }
    const promised = findBackendKey({ baseURL, config, env });
    if (promised) return promised;
    const guessed = keyEnvFor(baseURL);
    if (guessed) {
        const value = env?.[guessed];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    // The address of APIMart has a key of its own name in the house.
    if (isApimartHost(baseURL)) {
        const value = env?.APIMART_API_KEY;
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
}
