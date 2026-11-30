import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Node, ids } from '../support/ui-dom.mjs';
import { artUrl } from '../../web/amp.mjs';
import { trackKey } from '../../web/sources/track.mjs';
import { ARTIST_SECTIONS, parseAppleLink } from '../../web/views/links.mjs';

// Execute the real view with the same minimal DOM used by the QQ/NCM view tests.
const source = readFileSync(new URL('../../web/views/artist.mjs', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const artistUrl = 'https://music.apple.com/us/artist/test/123';
const album = (id) => ({ id: String(id), type: 'albums', attributes: { name: `Album ${id}`, artistName: 'Test' } });
const shelfView = (data, next) => ({ attributes: { title: 'Featured releases' }, data, next });

async function artistPage(t, views, pages = {}) {
  const document = { body: new Node('body'), createElement: (tag) => {
    const node = new Node(tag);
    node.classList.add = (name) => node.classList.toggle(name, true);
    return node;
  } };
  const root = ids('name', 'logo', 'apple-link', 'apple-link-text', 'play-all', 'shuffle', 'hero', 'hero-art',
    'portrait', 'portrait-glow', 'latest-wrap', 'top-songs-title', 'top-songs', 'top-songs-wrap', 'featured',
    'shelves', 'about', 'about-title', 'bio', 'bio-text', 'bio-more', 'facts', 'alert');
  root.querySelector('#name').classList.remove = (name) => root.querySelector('#name').classList.toggle(name, false);
  const actions = document.createElement('div'); actions.className = 'artist-actions'; root.append(actions);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const calls = [];
  const mount = runInNewContext(`${source}\nmount`, {
    document, artUrl, trackKey,
    window: { AmHook: { formatTime: String }, AmDecrypt: { collectGarbage() {} },
      AmI18n: { t: (key) => key, lang: 'en', locale: 'en-US', catalogLang: async () => 'en-US' } },
    createActions: () => ({ headerMenu: () => document.createElement('button'),
      moreButton: () => document.createElement('button'), wrapCard: (node) => node }),
    targetOf: () => ({}), setPlayButton() {}, motionSources: () => [],
    matchMedia: () => ({ matches: false, addEventListener() {} }), requestAnimationFrame: (fn) => fn(),
    DOMParser: class { parseFromString(text) { return { body: { textContent: text } }; } },
    amp: async (path) => {
      calls.push(path);
      if (path === '/v1/catalog/us/artists/123') return { data: [{ id: '123', type: 'artists', attributes: { name: 'Test', url: artistUrl }, views }] };
      assert.ok(Object.hasOwn(pages, path), `unexpected pagination request: ${path}`);
      return pages[path];
    },
  });
  mount({ root, url: new URL(`https://test/${artistUrl}`), signal: controller.signal,
    player: { current: null, onChange() {}, transport: () => ({ paused: true }) },
    navigate() { assert.fail('shelf expansion must stay on the artist page'); }, onLangChange() {},
    toast(message) { assert.fail(message); } });
  await new Promise(setImmediate);
  assert.equal(root.querySelector('#alert').hidden, true, root.querySelector('#alert').textContent);
  return { root, calls };
}

test('featured-release follows next in place without an unsupported see-all link', async (t) => {
  const next = '/v1/catalog/us/artists/123/view/featured-release?offset=1';
  const last = '/v1/catalog/us/artists/123/view/featured-release?offset=2';
  const { root, calls } = await artistPage(t, { 'featured-release': shelfView([album(1)], next) }, {
    [next]: { data: [album(2), { id: 'bad', type: 'albums' }, { id: 'station', type: 'stations', attributes: {} }], next: last },
    [last]: { data: [album(3)] },
  });
  assert.equal(ARTIST_SECTIONS.includes('featured-release'), false);
  assert.equal(root.querySelectorAll('.shelf-heading-link').length, 0);
  assert.equal(calls.length, 1, 'pagination starts only after clicking');
  const all = root.querySelector('.shelf-all');
  assert.ok(all, 'featured-release with next must offer in-place expansion');
  await all.click();
  assert.deepEqual(calls.slice(1), [next, last]);
  assert.deepEqual(root.querySelectorAll('.shelf-item').map((item) => item.href), [1, 2, 3].map((id) => `/https://music.apple.com/us/album/_/${id}`));
  assert.ok(root.querySelector('.shelf').className.split(' ').includes('expanded'));
  assert.equal(all.hidden, true);
  assert.equal(all.disabled, false);
});

test('featured-release without next never generates see-all, including more than 25 items', async (t) => {
  for (const count of [1, 26]) {
    const { root } = await artistPage(t, { 'featured-release': shelfView(Array.from({ length: count }, (_, i) => album(i + 1))) });
    assert.equal(root.querySelectorAll('.shelf-heading-link').length, 0);
    assert.equal(root.querySelectorAll('.shelf-all').length, 0);
    assert.equal(root.querySelectorAll('.shelf-item').length, count);
  }
});

test('supported artist sections retain see-all links for next or more than 25 items', async (t) => {
  // top-music-videos is a routing alias rather than a shelf on the artist page.
  const sections = ARTIST_SECTIONS.filter((key) => key !== 'top-music-videos');
  for (const count of [1, 26]) {
    const views = Object.fromEntries(sections.map((key) => [key, shelfView(Array.from({ length: count }, (_, i) =>
      key === 'top-songs' ? { ...album(i + 1), type: 'songs' } : album(i + 1)), count === 1 ? '/next' : undefined)]));
    const { root, calls } = await artistPage(t, views);
    const links = root.querySelectorAll('.shelf-heading-link');
    assert.equal(links.length, sections.length);
    for (const key of sections) {
      const href = `/${artistUrl}/see-all?section=${key}`;
      assert.ok(links.some((link) => link.href === href), `${key} keeps its see-all link`);
      assert.equal(parseAppleLink(href.slice(1)), href.slice(1));
    }
    assert.equal(root.querySelectorAll('.shelf-all').length, 0);
    assert.equal(calls.length, 1, 'supported sections do not fetch next on the artist page');
  }
});
