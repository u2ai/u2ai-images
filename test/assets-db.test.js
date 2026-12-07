/**
 * @file test/assets-db.test.js
 * @purpose Tests of the index of the library of assets: the schema, the search and the
 *          counting of the tags.
 *
 * The index is a SQLite file: the tests open it in the memory, and the file of the tests is
 * not the file of the user.
 *
 * @depends node:test, node:sqlite, assets/db
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { ASSETS_SCHEMA_VERSION, ftsQuery, openAssetsDb, tagsToText } from '@u2ai/shared/assets-db';

test('the index takes an asset and gives it back', () => {
    const db = openAssetsDb({ file: ':memory:', dir: ':memory:' });
    try {
        const row = db.insert({
            name: 'Logo Blue',
            kind: 'image',
            store: 'blob',
            sha256: 'a'.repeat(64),
            bytes: 1234,
            format: 'png',
            width: 64,
            height: 64,
            tags: ['logo', 'brand'],
            description: 'A blue fox badge.',
        });
        assert.ok(row.id > 0);
        assert.equal(row.name, 'logo blue');
        assert.deepEqual(row.tags, ['logo', 'brand']);
        assert.equal(row.deleted, false);
        assert.equal(db.get(row.id).sha256, 'a'.repeat(64));
    } finally {
        db.close();
    }
});

test('the search finds an asset by its name, its tags and its description', () => {
    const db = openAssetsDb({ file: ':memory:', dir: ':memory:' });
    try {
        db.insert({ name: 'fox', tags: ['animal'], description: 'A fox in the snow.' });
        db.insert({ name: 'wheel', tags: ['vehicle'], description: 'A cart wheel.' });
        const byName = db.search('fox');
        assert.equal(byName.length, 1);
        assert.equal(byName[0].name, 'fox');
        const byTag = db.search('animal');
        assert.equal(byTag.length, 1);
        assert.equal(byTag[0].name, 'fox');
        const byText = db.search('cart');
        assert.equal(byText.length, 1);
        assert.equal(byText[0].name, 'wheel');
        assert.equal(db.search('nothing here').length, 0);
    } finally {
        db.close();
    }
});

test('the search of an inflected word finds its base', () => {
    const db = openAssetsDb({ file: ':memory:', dir: ':memory:' });
    try {
        db.insert({ name: 'mark', tags: ['знак'] });
        const found = db.search('знаки');
        assert.ok(found.length >= 1, 'the stem of the word is the same');
    } finally {
        db.close();
    }
});

test('the index counts the tags and forgets the ones that are not in use', () => {
    const db = openAssetsDb({ file: ':memory:', dir: ':memory:' });
    try {
        const first = db.insert({ name: 'a', tags: ['one', 'two'] });
        db.insert({ name: 'b', tags: ['one'] });
        const tags = db.tagList();
        assert.equal(tags.find((item) => item.name === 'one').uses, 2);
        assert.equal(tags.find((item) => item.name === 'two').uses, 1);
        db.update(first.id, { tags: ['one'] });
        const after = db.tagList();
        assert.equal(after.find((item) => item.name === 'two'), undefined);
    } finally {
        db.close();
    }
});

test('the tags of an asset are one text and the words are the stems', () => {
    assert.equal(tagsToText(['Logo', ' brand ']), 'logo,brand');
    assert.equal(tagsToText('a, b'), 'a,b');
    assert.match(ftsQuery('логотип'), /"логотип"/);
    assert.match(ftsQuery('логотип'), /"логоти"/);
    assert.match(ftsQuery('знаки'), /"знак"/);
    assert.equal(ftsQuery('   '), '');
});
