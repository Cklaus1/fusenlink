/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://www.linkedin.com/messaging/"}
 */

/**
 * LinkedIn's Messaging (2026-11) renders inside a same-origin frame
 * (/preload/?_bprMode=vanilla) while the content script runs in the top
 * frame. Selectors look into LinkedIn's own frames; elements from a frame
 * are clicked, typed into and recognised as DOM nodes even though they fail
 * `instanceof` against the top window's classes. Blank (ad) frames and
 * other origins are not searched.
 */
import { SelectorResolver } from '../src/content/selector-resolver.js';
import { frameDocuments, isDomNode, isDomElement } from '../src/shared/dom.js';
import * as DomOps from '../src/content/dom-ops.js';
import { resolveValue } from '../src/shared/expression.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';

function addFrame(src, html) {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.body.innerHTML = html;
  // jsdom can't keep a frame's content once a real src is set (it navigates
  // the frame), so this frame reports the src LinkedIn's frame has.
  const getAttribute = frame.getAttribute.bind(frame);
  frame.getAttribute = name => (name === 'src' ? src : getAttribute(name));
  return doc;
}

beforeEach(() => { document.body.innerHTML = '<main><h1>Shell</h1></main>'; });

test('only LinkedIn frames are searched: not blank (ad) frames or other sites', () => {
  const li = addFrame('/preload/?_bprMode=vanilla', '<p>app</p>'); // relative, as on LinkedIn
  addFrame(null, '<p>ad</p>');                                     // blank ad frame
  addFrame('https://ads.example.com/x', '<p>ad</p>');
  expect(frameDocuments()).toEqual([li]);
});

test('registry selectors find the Messaging list inside the frame', () => {
  addFrame('/preload/', `
    <ul><li class="msg-conversation-listitem"><h3 class="msg-conversation-listitem__participant-names">Ann Lee</h3></li></ul>
    <button class="artdeco-pill artdeco-pill--choice">Unread</button>`);
  const r = new SelectorResolver(registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'));
  expect(r.findAll('conversationItem')).toHaveLength(1);
  // (Selectors with a visible filter work there in Chrome, as probed live;
  // jsdom has no layout inside frames.)
  expect(r.findOne('conversationName')?.textContent).toBe('Ann Lee');
  r.dispose?.();
});

test('a frame element is clicked (isConnected, not document.contains)', () => {
  const doc = addFrame('/preload/', '<button id="b">Go</button>');
  const btn = doc.getElementById('b');
  const onClick = jest.fn();
  btn.addEventListener('click', onClick);
  expect(document.contains(btn)).toBe(false);
  expect(DomOps.click(btn)).toBe(true);
  expect(onClick).toHaveBeenCalled();
});

test('frame elements count as DOM nodes and pass through expressions untouched', () => {
  const doc = addFrame('/preload/', '<li id="c">x</li>');
  const el = doc.getElementById('c');
  expect(isDomNode(el)).toBe(true);
  expect(isDomElement(el)).toBe(true);
  expect(isDomNode({ nodeType: 'x' })).toBe(false);
  expect(resolveValue({ scope: '$conv' }, { conv: el }).scope).toBe(el);
});

test('dismissDropdown also closes menus inside the frame', () => {
  const doc = addFrame('/preload/', '<div id="menu"></div>');
  const esc = jest.fn();
  doc.addEventListener('keydown', e => { if (e.key === 'Escape') esc(); });
  DomOps.dismissDropdown();
  expect(esc).toHaveBeenCalled();
});
