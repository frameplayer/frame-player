// What runs first in a plugin's worker, as text (`sandbox.ts` imports this file `?raw`): it takes
// away everything a worker of the engine is born with that reaches outside it, checks that it is
// gone, and only then lets the plugin's code run, with `fp` as the one thing it can reach.
//
// This file is the worker's whole script. The plugin's code is never part of it: it arrives in the
// first message and is evaluated after the globals are stripped, so no text a plugin's author wrote
// is parsed, hoisted or run before that. Plain JavaScript, no imports, nothing from the page: a
// worker has neither.
//
// What is kept is a list (`ALLOW`): the language's own objects and a few that touch nothing
// (text encoding, URL parsing, timers, random numbers). Everything else a worker's global or its
// prototypes carry is deleted: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`,
// `BroadcastChannel`, `indexedDB`, `importScripts`, `navigator`, the engine's own module table
// (`__sk_std`) and whatever a later version of the engine adds, since a name not on the list goes.
// A name that cannot be deleted stops the worker, unless it is known to be harmless (`KNOWN`).
(() => {
  'use strict';
  const g = globalThis;

  // Taken before anything is removed, and before any code of a plugin's exists here.
  const post = g.postMessage.bind(g);
  const listen = g.addEventListener.bind(g);
  const closeSelf = g.close.bind(g);
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const ownKeys = Reflect.ownKeys;
  const deleteProperty = Reflect.deleteProperty;
  const descriptorOf = Object.getOwnPropertyDescriptor;
  const defineProperty = Object.defineProperty;
  const prototypeOf = Object.getPrototypeOf;
  const objectProto = Object.prototype;

  const send = (message) => post(stringify(message));

  const ALLOW = new Set([
    'Object', 'Function', 'Array', 'Number', 'parseFloat', 'parseInt', 'Infinity', 'NaN', 'undefined', 'Boolean',
    'String', 'Symbol', 'Date', 'Promise', 'RegExp', 'Error', 'AggregateError', 'EvalError', 'RangeError',
    'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'globalThis', 'JSON', 'Math', 'Intl', 'ArrayBuffer',
    'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float16Array', 'Float32Array',
    'Float64Array', 'Uint8ClampedArray', 'BigUint64Array', 'BigInt64Array', 'DataView', 'Map', 'BigInt', 'Set',
    'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Proxy', 'Reflect', 'decodeURI', 'decodeURIComponent',
    'encodeURI', 'encodeURIComponent', 'escape', 'unescape', 'eval', 'isFinite', 'isNaN', 'Iterator',
    'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'atob', 'btoa', 'structuredClone', 'queueMicrotask',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'AbortSignal', 'Event',
    'EventTarget', 'crypto',
  ]);
  // On a prototype of the global: an event target's own three, and the constructor link.
  const ALLOW_INHERITED = new Set(['constructor', 'addEventListener', 'removeEventListener', 'dispatchEvent']);
  // What the engine does not let go of, looked at and found to reach nothing: the worker's own
  // address (a `blob:` URL), read-only.
  const KNOWN = new Set(['location']);

  const left = [];
  for (let o = g; o && o !== objectProto; o = prototypeOf(o)) {
    const allow = o === g ? ALLOW : ALLOW_INHERITED;
    for (const key of ownKeys(o)) {
      if (typeof key !== 'string' || allow.has(key)) continue;
      try {
        deleteProperty(o, key);
      } catch {
        // Looked at below.
      }
      if (!descriptorOf(o, key)) continue;
      try {
        defineProperty(o, key, { value: undefined, writable: false, configurable: false, enumerable: false });
      } catch {
        // Looked at below.
      }
      const now = descriptorOf(o, key);
      if (now && (now.get || now.set || now.value !== undefined) && !KNOWN.has(key)) left.push(key);
    }
  }
  if (left.length) {
    send({ t: 'failed', stage: 'sandbox', error: left.sort().join(' ') });
    closeSelf();
    return;
  }

  // ---- From here on the worker has no way out but `send`. ----

  const MAX_TEXT = 4000;
  const clip = (value) => {
    let text;
    try {
      text = typeof value === 'string' ? value : value instanceof Error ? `${value.name}: ${value.message}` : stringify(value);
    } catch {
      text = String(value);
    }
    text = String(text);
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
  };
  const failure = (e) => (e instanceof Error ? e.message || e.name : clip(e));
  const log = (level) => (...parts) => send({ t: 'log', level, text: parts.map(clip).join(' ') });
  defineProperty(g, 'console', {
    value: Object.freeze({ log: log('info'), info: log('info'), debug: log('info'), warn: log('warn'), error: log('error') }),
    writable: false,
    configurable: false,
  });

  // Calls into the player: answered by a `result` message.
  let calls = 0;
  const waiting = new Map();
  const ask = (method, args) =>
    new Promise((resolve, reject) => {
      const n = ++calls;
      waiting.set(n, { resolve, reject });
      send({ t: 'call', n, method, args: args === undefined ? null : args });
    });

  let handlers = null;
  let locale = 'en';
  let texts = {};

  const translate = (key, params) => {
    const text = (texts[locale] && texts[locale][key]) ?? (texts.en && texts.en[key]) ?? key;
    if (!params) return text;
    return text.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
  };

  const answerOf = (raw) => ({
    ok: raw.status >= 200 && raw.status < 300,
    status: raw.status,
    url: raw.url,
    headers: raw.headers,
    text: raw.body,
    json: () => parse(raw.body),
  });

  const makeApi = (init) =>
    Object.freeze({
      api: init.api,
      id: init.id,
      app: Object.freeze({ name: init.appName, version: init.appVersion }),
      get locale() {
        return locale;
      },
      t: translate,
      register(definition) {
        if (handlers) throw new Error('fp.register was called twice');
        if (!definition || typeof definition !== 'object') throw new Error('fp.register takes an object');
        handlers = definition;
      },
      net: Object.freeze({
        fetch: (url, options) => ask('net.fetch', { ...(options || {}), url: String(url) }).then(answerOf),
        requestOrigin: (url) => ask('net.requestOrigin', { url: String(url) }),
        origins: () => ask('net.origins'),
        allowed: (url) => ask('net.allowed', { url: String(url) }),
      }),
      storage: Object.freeze({
        get: (key) => ask('storage.get', { key: String(key) }),
        set: (key, value) => ask('storage.set', { key: String(key), value }),
        remove: (key) => ask('storage.remove', { key: String(key) }),
      }),
      secrets: Object.freeze({
        get: (key) => ask('secrets.get', { key: String(key) }),
        set: (key, value) => ask('secrets.set', { key: String(key), value: String(value) }),
        remove: (key) => ask('secrets.remove', { key: String(key) }),
      }),
      player: Object.freeze({
        open: (source) => ask('player.open', source),
        capabilities: () => ask('player.capabilities'),
      }),
      catalog: Object.freeze({
        open: (title) => ask('catalog.open', title),
      }),
      ui: Object.freeze({
        refresh: () => ask('ui.refresh'),
        navigate: (route) => ask('ui.navigate', { route: String(route) }),
        back: () => ask('ui.back'),
        toast: (text) => ask('ui.toast', { text: String(text) }),
      }),
      log: log('info'),
    });

  // What the player may ask of a plugin, by the name of the handler it registered.
  const REQUESTS = new Set(['view', 'action', 'search', 'settings', 'open']);

  const onRequest = async (message) => {
    let reply;
    try {
      const handler = REQUESTS.has(message.method) ? handlers && handlers[message.method] : null;
      if (typeof handler !== 'function') throw new Error(`the plugin has no ${message.method}`);
      const value = await handler.call(handlers, message.args);
      reply = { t: 'reply', n: message.n, ok: true, value: value === undefined ? null : value };
      // Stringified here, so that a value that cannot cross is this request's failure.
      post(stringify(reply));
    } catch (e) {
      send({ t: 'reply', n: message.n, ok: false, error: failure(e) });
    }
  };

  const onEvent = (message) => {
    if (message.name === 'locale') locale = String(message.data);
    const handler = handlers && handlers[message.name === 'locale' ? 'localeChanged' : message.name];
    // An event that carries a number is answered when the plugin has dealt with it, however that went.
    const done = () => {
      if (typeof message.n === 'number') send({ t: 'reply', n: message.n, ok: true, value: null });
    };
    const failed = (e) => {
      log('error')(`${message.name}: ${failure(e)}`);
      done();
    };
    if (typeof handler !== 'function') return done();
    try {
      Promise.resolve(handler.call(handlers, message.data)).then(done, failed);
    } catch (e) {
      failed(e);
    }
  };

  let started = false;
  listen('message', (event) => {
    let message;
    try {
      message = parse(String(event.data));
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.t === 'init') {
      if (started) return;
      started = true;
      locale = String(message.locale || 'en');
      texts = message.texts && typeof message.texts === 'object' ? message.texts : {};
      defineProperty(g, 'fp', { value: makeApi(message), writable: false, configurable: false });
      try {
        // Indirect: the code runs in the global scope, as a script of its own would.
        (0, g.eval)(String(message.code));
        if (!handlers) throw new Error('the plugin did not call fp.register');
      } catch (e) {
        send({ t: 'failed', stage: 'load', error: failure(e) });
        return;
      }
      const done = () => send({ t: 'ready', handles: Object.keys(handlers).filter((k) => typeof handlers[k] === 'function') });
      // `start` may sign in again or read the plugin's store before the first view is asked for.
      if (typeof handlers.start === 'function') {
        Promise.resolve()
          .then(() => handlers.start())
          .then(done, (e) => send({ t: 'failed', stage: 'start', error: failure(e) }));
      } else {
        done();
      }
    } else if (message.t === 'request') {
      void onRequest(message);
    } else if (message.t === 'event') {
      onEvent(message);
    } else if (message.t === 'result') {
      const asked = waiting.get(message.n);
      if (!asked) return;
      waiting.delete(message.n);
      if (message.ok) asked.resolve(message.value);
      else asked.reject(new Error(String(message.error)));
    }
  });

  // The globals are stripped and the listener stands: the page sends the plugin's code now.
  send({ t: 'boot' });
})();
