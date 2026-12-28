import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { stringifySnapshots } from '../../../rrweb/test/utils';
import { createServer, ViteDevServer } from 'vite';
import * as puppeteer from 'puppeteer';
import type { Browser, Page } from 'puppeteer';
import type { eventWithTime } from '@amplitude/rrweb-types';

export async function launchPuppeteer(
  options?: Parameters<(typeof puppeteer)['launch']>[0],
) {
  return await puppeteer.launch({
    headless: process.env.PUPPETEER_HEADLESS ? true : false,
    defaultViewport: {
      width: 1920,
      height: 1080,
    },
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
    ...options,
  });
}

export function assertSnapshot(snapshots: eventWithTime[]) {
  expect(snapshots).toBeDefined();
  expect(stringifySnapshots(snapshots)).toMatchSnapshot();
}

describe('rrweb-plugin-console-record', () => {
  let server: ViteDevServer;
  let serverUrl: string;
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    server = await createServer({
      preview: { port: 3000 },
      mode: 'test',
      // hmr calls `console.debug('[vite] connected')` and messes up our snapshots
      // so we disable it
      server: { hmr: false },
    });
    await server.listen();
    serverUrl = server.resolvedUrls!.local[0];
    browser = await launchPuppeteer();
    page = await browser.newPage();
  });

  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  it.each(['js', 'cjs', 'umd.cjs', 'umd.min.cjs'])(
    'keeps the standalone %s bundle small',
    (extension) => {
      const code = readFileSync(
        `dist/rrweb-plugin-console-record.${extension}`,
      );
      // The plugin alone is under 5 KB gzip. Importing core also pulls in
      // replay and its bundled CSS processors, taking it well past 40 KB.
      expect(gzipSync(code).length).toBeLessThan(10_000);
    },
  );

  it('repairs Array.from and restores console methods without loading rrweb', async () => {
    await page.goto('about:blank');
    await page.evaluate(() => {
      // Simulate a legacy library that ignores the mapping function.
      const from = Array.from;
      Array.from = <T>(items: ArrayLike<T> | Iterable<T>) => from(items);
    });
    await page.addScriptTag({
      path: 'dist/rrweb-plugin-console-record.umd.min.cjs',
    });
    const result = await page.evaluate(() => {
      const { getRecordConsolePlugin } = (
        window as typeof window & {
          rrwebPluginConsoleRecord: typeof import('../src/index');
        }
      ).rrwebPluginConsoleRecord;
      const plugin = getRecordConsolePlugin({ level: ['log', 'error'] });
      const original = console.log;
      const events: unknown[] = [];
      const stop = plugin.observer!(
        (event) => events.push(event),
        window,
        plugin.options,
      );
      const descriptor = Object.getOwnPropertyDescriptor(
        console.log,
        '__rrweb_original__',
      );
      const button = document.createElement('button');
      button.textContent = 'private';
      console.log(button);
      stop();
      console.log('after stop');
      window.dispatchEvent(new ErrorEvent('error', { message: 'after stop' }));
      return {
        mapped: Array.from([1], (n) => n * 2),
        frames: document.querySelectorAll('iframe').length,
        original: descriptor?.value === original && !descriptor.enumerable,
        restored: console.log === original,
        events,
      };
    });
    expect(result).toEqual({
      mapped: [2],
      frames: 0,
      original: true,
      restored: true,
      events: [
        { level: 'log', payload: ['"BUTTON"'], trace: expect.any(Array) },
      ],
    });
  });

  it('should handle recursive console messages', async () => {
    await page.goto(`${serverUrl}test/html/log.html`);

    await page.evaluate(() => {
      // Some frameworks like Vue.js use proxies to implement reactivity.
      // This can cause infinite loops when logging objects.
      let recursiveTarget = { foo: 'bar', proxied: 'i-am', proxy: null };
      let count = 0;

      const handler = {
        get(target: any, prop: any, ...args: any[]) {
          if (prop === 'proxied') {
            if (count > 9) {
              return;
            }
            count++; // We don't want out test to get into an infinite loop...
            console.warn(
              'proxied was accessed so triggering a console.warn',
              target,
            );
          }
          return Reflect.get(target, prop, ...args);
        },
      };

      const proxy = new Proxy(recursiveTarget, handler);
      recursiveTarget.proxy = proxy;

      console.log('Proxied object:', proxy);
    });

    // await waitForRAF(page);

    const snapshots = (await page.evaluate(
      'window.snapshots',
    )) as eventWithTime[];
    // The snapshots should containe 1 console log, not multiple.
    await assertSnapshot(snapshots);
  });

  it('should record console messages', async () => {
    await page.goto(`${serverUrl}test/html/log.html`);

    await page.evaluate(() => {
      // truthy assert does not log
      console.assert(0 === 0, 'should not log assert');
      // falsy assert does log
      console.assert(false, 'should log assert');
      console.count('count');
      console.countReset('count');
      console.debug('debug');
      console.dir('dir');
      console.dirxml('dirxml');
      console.group();
      console.groupCollapsed();
      console.info('info');
      console.log('log');
      console.table('table');
      console.time();
      console.timeEnd();
      console.timeLog();
      console.trace('trace');
      console.warn('warn');
      console.clear();
      console.log(new TypeError('a message'));
      const iframe = document.createElement('iframe');
      document.body.appendChild(iframe);
    });

    await page.frames()[1].evaluate(() => {
      console.log('from iframe');
    });

    const snapshots = (await page.evaluate(
      'window.snapshots',
    )) as eventWithTime[];
    await assertSnapshot(snapshots);
  });
});
