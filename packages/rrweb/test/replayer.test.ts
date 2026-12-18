import {
  EventType,
  IncrementalSource,
  NodeType,
  ReplayerEvents,
} from '@amplitude/rrweb-types';
import type { eventWithTime } from '@amplitude/rrweb-types';
import 'construct-style-sheets-polyfill';
import * as fs from 'fs';
import * as path from 'path';
import type * as puppeteer from 'puppeteer';
import { vi } from 'vitest';
import adoptedStyleSheet from './events/adopted-style-sheet';
import adoptedStyleSheetInSnapshot from './events/adopted-style-sheet-in-snapshot';
import adoptedStyleSheetSharedInSnapshot from './events/adopted-style-sheet-shared-in-snapshot';
import adoptedStyleSheetSharedWithIncrementals from './events/adopted-style-sheet-shared-with-incrementals';
import adoptedStyleSheetNestedSharedInSnapshot from './events/adopted-style-sheet-nested-shared-in-snapshot';
import adoptedStyleSheetModification from './events/adopted-style-sheet-modification';
import adoptedStyleSheetMutationAdd from './events/adopted-style-sheet-mutation-add';
import adoptedStyleSheetUnresolvedHost from './events/adopted-style-sheet-unresolved-host';
import canvasInIframe from './events/canvas-in-iframe';
import documentReplacementEvents from './events/document-replacement';
import iframeEvents from './events/iframe';
import hoverInIframeShadowDom from './events/iframe-shadowdom-hover';
import inputEvents from './events/input';
import orderingEvents from './events/ordering';
import scrollEvents from './events/scroll';
import scrollWithParentStylesEvents from './events/scroll-with-parent-styles';
import selectionEvents from './events/selection';
import shadowDomEvents from './events/shadow-dom';
import styleSheetRuleEvents from './events/style-sheet-rule-events';
import badTextareaEvents from './events/bad-textarea';
import badStyleEvents from './events/bad-style';
import StyleSheetTextMutation from './events/style-sheet-text-mutation';
import unresolvableMutationEvents from './events/unresolvable-mutation';
import heavyUnresolvableMutationEvents, {
  HEAVY_UNRESOLVABLE_BATCHES,
  expectedHeavyUnresolvableDom,
} from './events/unresolvable-mutation-heavy';
import {
  assertDomSnapshot,
  sampleEvents as events,
  launchPuppeteer,
  sampleStyleSheetRemoveEvents as stylesheetRemoveEvents,
  waitForRAF,
} from './utils';
import customElementDefineClass from './events/custom-element-define-class';

interface ISuite {
  code: string;
  browser: puppeteer.Browser;
  page: puppeteer.Page;
}

type IWindow = Window &
  typeof globalThis & { rrweb: typeof import('../src'); events: typeof events };

describe('replayer', function () {
  vi.setConfig({ testTimeout: 10_000 });

  let code: ISuite['code'];
  let browser: ISuite['browser'];
  let page: ISuite['page'];

  beforeAll(async () => {
    browser = await launchPuppeteer();

    const bundlePath = path.resolve(__dirname, '../dist/rrweb.umd.cjs');
    code = fs.readFileSync(bundlePath, 'utf8');
  });

  beforeEach(async () => {
    page = await browser.newPage();
    await page.goto('about:blank');
    await page.evaluate(code);
    await page.evaluate(`var events = ${JSON.stringify(events)}`);

    page.on('console', (msg) => console.log('PAGE LOG:', msg.text()));
  });

  afterEach(async () => {
    await page.close();
  });

  afterAll(async () => {
    await browser.close();
  });

  it('can get meta data', async () => {
    const meta = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.getMetaData();
    `);
    expect(meta).toEqual({
      startTime: events[0].timestamp,
      endTime: events[events.length - 1].timestamp,
      totalTime: events[events.length - 1].timestamp - events[0].timestamp,
    });
  });

  it('will start actions when play', async () => {
    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play();
      replayer['timer']['actions'].length;
    `);
    expect(actionLength).toEqual(events.length);
  });

  it('will clean actions when pause', async () => {
    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play();
      replayer.pause();
      replayer['timer']['actions'].length;
    `);
    expect(actionLength).toEqual(0);
  });

  it('can play at any time offset', async () => {
    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play(1500);
      replayer['timer']['actions'].length;
    `);
    expect(actionLength).toEqual(
      events.filter((e) => e.timestamp - events[0].timestamp >= 1500).length,
    );
  });

  it('can play a second time in the future', async () => {
    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play(500);
      replayer.play(1500);
      replayer['timer']['actions'].length;
    `);
    expect(actionLength).toEqual(
      events.filter((e) => e.timestamp - events[0].timestamp >= 1500).length,
    );
  });

  it('can play a second time to the past', async () => {
    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play(1500);
      replayer.play(500);
      replayer['timer']['actions'].length;
    `);
    expect(actionLength).toEqual(
      events.filter((e) => e.timestamp - events[0].timestamp >= 500).length,
    );
  });

  it('can pause at any time offset', async () => {
    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(2500);
      replayer['timer']['actions'].length;
    `);
    const currentTime = await page.evaluate(`
      replayer.getCurrentTime();
    `);
    const currentState = await page.evaluate(`
      replayer['service']['state']['value'];
    `);
    expect(actionLength).toEqual(0);
    expect(currentTime).toEqual(2500);
    expect(currentState).toEqual('paused');
  });

  it('can fast forward past StyleSheetRule changes on virtual elements', async () => {
    await page.evaluate(`events = ${JSON.stringify(styleSheetRuleEvents)}`);
    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play(1500);
      replayer['timer']['actions'].length;
    `);

    expect(actionLength).toEqual(
      styleSheetRuleEvents.filter(
        (e) => e.timestamp - styleSheetRuleEvents[0].timestamp >= 1500,
      ).length,
    );

    await assertDomSnapshot(page);
  });

  // The replayer only switches to the virtual DOM at the first mutation of a
  // fast forward, so style events before it go to the real DOM and style
  // events after it go through the virtual DOM and the diff. Cover both.
  it.each([
    ['the real DOM', 200],
    ['the virtual DOM', 50],
  ])(
    'keeps fast forwarding past style events that do not resolve, through %s',
    async (_, mutationAt) => {
      const t0 = Date.now();
      const styleEvents = [
        {
          type: EventType.Meta,
          data: { href: 'http://localhost', width: 1000, height: 800 },
          timestamp: t0,
        },
        {
          type: EventType.FullSnapshot,
          data: {
            node: {
              type: NodeType.Document,
              id: 1,
              childNodes: [
                {
                  type: NodeType.Element,
                  tagName: 'html',
                  id: 2,
                  attributes: {},
                  childNodes: [
                    {
                      type: NodeType.Element,
                      tagName: 'head',
                      id: 3,
                      attributes: {},
                      childNodes: [
                        {
                          type: NodeType.Element,
                          tagName: 'style',
                          id: 4,
                          attributes: {
                            id: 'target',
                            _cssText:
                              '.a { color: red; }@media (min-width: 1px) { .b { color: blue; } }',
                          },
                          childNodes: [],
                        },
                      ],
                    },
                    {
                      type: NodeType.Element,
                      tagName: 'body',
                      id: 5,
                      attributes: {},
                      childNodes: [
                        {
                          type: NodeType.Element,
                          tagName: 'div',
                          id: 6,
                          attributes: { class: 'b' },
                          childNodes: [
                            { type: NodeType.Text, id: 7, textContent: 'b' },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            initialOffset: { top: 0, left: 0 },
          },
          timestamp: t0 + 10,
        },
        // Older recorders dropped the position of the @media block, so this
        // declaration points at the @media rule itself, which has no style.
        {
          type: EventType.IncrementalSnapshot,
          data: {
            source: IncrementalSource.StyleDeclaration,
            id: 4,
            index: [1],
            set: { property: 'color', value: 'green', priority: '' },
          },
          timestamp: t0 + 100,
        },
        // A rule event whose id is not a <style>, e.g. from another tab of the
        // same session.
        {
          type: EventType.IncrementalSnapshot,
          data: {
            source: IncrementalSource.StyleSheetRule,
            id: 7,
            adds: [{ rule: '.x { color: red; }', index: 0 }],
          },
          timestamp: t0 + 150,
        },
        {
          type: EventType.IncrementalSnapshot,
          data: {
            source: IncrementalSource.Mutation,
            texts: [],
            attributes: [],
            removes: [],
            adds: [
              {
                parentId: 5,
                nextId: null,
                node: {
                  type: NodeType.Element,
                  tagName: 'div',
                  id: 8,
                  attributes: { id: 'after' },
                  childNodes: [],
                },
              },
            ],
          },
          timestamp: t0 + mutationAt,
        },
        // The full path of `.b` inside the @media block.
        {
          type: EventType.IncrementalSnapshot,
          data: {
            source: IncrementalSource.StyleDeclaration,
            id: 4,
            index: [1, 0],
            set: { property: 'color', value: 'rgb(128, 0, 128)', priority: '' },
          },
          timestamp: t0 + 300,
        },
      ].sort((a, b) => a.timestamp - b.timestamp) as eventWithTime[];
      await page.evaluate(`events = ${JSON.stringify(styleEvents)}`);
      const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events, { showWarning: false });
      replayer.pause(400);
      const doc = replayer.iframe.contentDocument;
      ({
        added: !!doc.getElementById('after'),
        rules: [...doc.getElementById('target').sheet.cssRules].map((r) => r.cssText),
      });
    `);

      expect(result.added).toBe(true);
      expect(result.rules).toEqual([
        '.a { color: red; }',
        '@media (min-width: 1px) {\n  .b { color: rgb(128, 0, 128); }\n}',
      ]);
    },
  );

  it('should apply fast forwarded StyleSheetRules that where added', async () => {
    await page.evaluate(`events = ${JSON.stringify(styleSheetRuleEvents)}`);
    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(1500);
      const rules = [...replayer.iframe.contentDocument.styleSheets].map(
        (sheet) => [...sheet.rules],
      ).flat();
      rules.some((x) => x.selectorText === '.css-added-at-1000-deleted-at-2500');
    `);

    expect(result).toEqual(true);
  });

  it('can handle removing style elements', async () => {
    await page.evaluate(`events = ${JSON.stringify(stylesheetRemoveEvents)}`);
    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play(2500);
      replayer['timer']['actions'].length;
    `);
    expect(actionLength).toEqual(
      stylesheetRemoveEvents.filter(
        (e) => e.timestamp - stylesheetRemoveEvents[0].timestamp >= 2500,
      ).length,
    );

    await assertDomSnapshot(page);
  });

  it('can fast forward selection events', async () => {
    await page.evaluate(`events = ${JSON.stringify(selectionEvents)}`);

    /** check the first selection event */
    let [startOffset, endOffset] = (await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(360);
      var range = replayer.iframe.contentDocument.getSelection().getRangeAt(0);
      [range.startOffset, range.endOffset];
    `)) as [startOffset: number, endOffset: number];

    expect(startOffset).toEqual(5);
    expect(endOffset).toEqual(15);

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);

    /** check the second selection event */
    [startOffset, endOffset] = (await page.evaluate(`      
      replayer.pause(410);
      var range = replayer.iframe.contentDocument.getSelection().getRangeAt(0);
      [range.startOffset, range.endOffset];
    `)) as [startOffset: number, endOffset: number];

    expect(startOffset).toEqual(11);
    expect(endOffset).toEqual(6);
  });

  it('can fast forward past StyleSheetRule deletion on virtual elements', async () => {
    await page.evaluate(`events = ${JSON.stringify(styleSheetRuleEvents)}`);

    const actionLength = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(2600);
      replayer['timer']['actions'].length;
    `);

    await assertDomSnapshot(page);
  });

  it('should delete fast forwarded StyleSheetRules that where removed', async () => {
    await page.evaluate(`events = ${JSON.stringify(styleSheetRuleEvents)}`);
    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(3000);
      const rules = [...replayer.iframe.contentDocument.styleSheets].map(
        (sheet) => [...sheet.rules],
      ).flat();
      rules.some((x) => x.selectorText === '.css-added-at-1000-deleted-at-2500');
    `);

    expect(result).toEqual(false);
  });

  it("should overwrite all StyleSheetRules by replacing style element's textContent while fast-forwarding", async () => {
    await page.evaluate(`events = ${JSON.stringify(styleSheetRuleEvents)}`);
    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(3500);
      const rules = [...replayer.iframe.contentDocument.styleSheets].map(
        (sheet) => [...sheet.rules],
      ).flat();
      rules.some((x) => x.selectorText === '.css-added-at-200-overwritten-at-3000');
    `);

    expect(result).toEqual(false);
  });

  it('should apply fast-forwarded StyleSheetRules that came after stylesheet textContent overwrite', async () => {
    await page.evaluate(`events = ${JSON.stringify(styleSheetRuleEvents)}`);
    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(3500);
      const rules = [...replayer.iframe.contentDocument.styleSheets].map(
        (sheet) => [...sheet.rules],
      ).flat();
      rules.some((x) => x.selectorText === '.css-added-at-3100') &&
        !rules.some(
          (x) => x.selectorText === '.css-added-at-500-overwritten-at-3000',
        );
    `);

    expect(result).toEqual(true);
  });

  it('should overwrite all StyleSheetRules by appending a text node to stylesheet element while fast-forwarding', async () => {
    await page.evaluate(`events = ${JSON.stringify(StyleSheetTextMutation)}`);
    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(1600);
      const rules = [...replayer.iframe.contentDocument.styleSheets].map(
        (sheet) => [...sheet.rules],
      ).flat();
      rules.some((x) => x.selectorText === '.css-added-at-1000-overwritten-at-1500');
    `);
    expect(result).toEqual(false);
  });

  it('should apply fast-forwarded StyleSheetRules that came after appending text node to stylesheet element', async () => {
    await page.evaluate(`events = ${JSON.stringify(StyleSheetTextMutation)}`);
    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(2100);
      const rules = [...replayer.iframe.contentDocument.styleSheets].map(
        (sheet) => [...sheet.rules],
      ).flat();
      rules.some((x) => x.selectorText === '.css-added-at-2000-overwritten-at-2500');
    `);
    expect(result).toEqual(true);
  });

  it('should overwrite all StyleSheetRules by removing text node from stylesheet element while fast-forwarding', async () => {
    await page.evaluate(`events = ${JSON.stringify(StyleSheetTextMutation)}`);
    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(2600);
      const rules = [...replayer.iframe.contentDocument.styleSheets].map(
        (sheet) => [...sheet.rules],
      ).flat();
      rules.some((x) => x.selectorText === '.css-added-at-2000-overwritten-at-2500');
    `);
    expect(result).toEqual(false);
  });

  it('should apply fast-forwarded StyleSheetRules that came after removing text node from stylesheet element', async () => {
    await page.evaluate(`events = ${JSON.stringify(StyleSheetTextMutation)}`);
    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(3100);
      const rules = [...replayer.iframe.contentDocument.styleSheets].map(
        (sheet) => [...sheet.rules],
      ).flat();
      rules.some((x) => x.selectorText === '.css-added-at-3000');
    `);
    expect(result).toEqual(true);
  });

  it('can fast forward scroll events', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(scrollEvents)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events,{showDebug:true});
      replayer.pause(550);
    `);
    // add the "#container" element at 500
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;
    expect(await contentDocument!.$('#container')).not.toBeNull();
    expect(await contentDocument!.$('#block')).not.toBeNull();
    expect(
      await contentDocument!.$eval(
        '#container',
        (element: Element) => element.scrollTop,
      ),
    ).toEqual(0);

    // restart the replayer
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);

    await page.evaluate('replayer.pause(1050);');
    // scroll the "#container" div' at 1000
    expect(
      await contentDocument!.$eval(
        '#container',
        (element: Element) => element.scrollTop,
      ),
    ).toEqual(2500);

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(1550);');
    // scroll the document at 1500
    expect(
      await page.$eval(
        'iframe',
        (element: Element) =>
          (element as HTMLIFrameElement)!.contentWindow!.scrollY,
      ),
    ).toEqual(250);

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(2050);');
    // remove the "#container" element at 2000
    expect(await contentDocument!.$('#container')).toBeNull();
    expect(await contentDocument!.$('#block')).toBeNull();
    expect(
      await page.$eval(
        'iframe',
        (element: Element) =>
          (element as HTMLIFrameElement)!.contentWindow!.scrollY,
      ),
    ).toEqual(0);
  });

  it('can fast forward scroll events w/ a parent node that affects a child nodes height', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(scrollWithParentStylesEvents)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events,{showDebug:true});
      replayer.pause(550);
    `);
    // add the ".container" element at 500
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;
    expect(await contentDocument!.$('.container')).not.toBeNull();
    expect(
      await contentDocument!.$eval(
        '.container',
        (element: Element) => element.scrollTop,
      ),
    ).toEqual(0);

    // restart the replayer
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);

    await page.evaluate('replayer.pause(1050);');
    // scroll the ".container" div' at 1000
    expect(
      await contentDocument!.$eval(
        '.container',
        (element: Element) => element.scrollTop,
      ),
    ).toEqual(800);

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(2050);');
    // remove the ".container" element at 2000
    expect(await contentDocument!.$('.container')).toBeNull();
    expect(
      await page.$eval(
        'iframe',
        (element: Element) =>
          (element as HTMLIFrameElement)!.contentWindow!.scrollY,
      ),
    ).toEqual(0);
  });

  it('can fast forward input events', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(inputEvents)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events,{showDebug:true});
      replayer.pause(1050);
    `);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;
    expect(await contentDocument!.$('select')).not.toBeNull();
    expect(
      await contentDocument!.$eval(
        'select',
        (element: Element) => (element as HTMLSelectElement).value,
      ),
    ).toEqual('valueB'); // the default value

    // restart the replayer
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);

    await page.evaluate('replayer.pause(1550);');
    // the value get changed to 'valueA' at 1500
    expect(
      await contentDocument!.$eval(
        'select',
        (element: Element) => (element as HTMLSelectElement).value,
      ),
    ).toEqual('valueA');

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(2050);');
    // the value get changed to 'valueC' at 2000
    expect(
      await contentDocument!.$eval(
        'select',
        (element: Element) => (element as HTMLSelectElement).value,
      ),
    ).toEqual('valueC');

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(2550);');
    // add a new input element at 2500
    expect(
      await contentDocument!.$eval(
        'input',
        (element: Element) => (element as HTMLSelectElement).value,
      ),
    ).toEqual('');

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(3050);');
    // set the value 'test input' for the input element at 3000
    expect(
      await contentDocument!.$eval(
        'input',
        (element: Element) => (element as HTMLSelectElement).value,
      ),
    ).toEqual('test input');

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(3550);');
    // remove the select element at 3500
    expect(await contentDocument!.$('select')).toBeNull();

    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(4050);');
    // remove the input element at 4000
    expect(await contentDocument!.$('input')).toBeNull();
  });

  it.each(['seek', 'skip inactive', 'direct seek'])(
    'keeps attached and pending nodes in their replay documents during %s',
    async (mode) => {
      // The fixture starts with a body (5) and an iframe with document 7 and body 11.
      const start = iframeEvents[0].timestamp;
      const recording: eventWithTime[] = [
        ...iframeEvents.slice(0, 6),
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 600,
          data: {
            source: IncrementalSource.Mutation,
            adds: [
              ...[100, 101, 102, 103].map((id) => ({
                parentId: id < 102 ? 5 : 11,
                nextId: id % 2 ? -1 : null, // unresolved legacy sibling
                node: {
                  type: NodeType.Element as const,
                  id,
                  rootId: id < 102 ? undefined : 7,
                  tagName: 'replay-sample',
                  childNodes: [],
                  attributes: { onfocus: '', title: 'sample' },
                },
              })),
              {
                // A direct child of the nested document, without a rootId.
                parentId: 7,
                nextId: -1,
                node: {
                  type: NodeType.Comment,
                  id: 104,
                  textContent: 'pending',
                },
              },
            ],
            attributes: [
              { id: 5, attributes: { background: 'data:image/png;base64,' } },
              {
                id: 100,
                attributes: { OnBlur: '', href: 'javascript:', title: null },
              },
            ],
            texts: [],
            removes: [],
          },
        },
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 30_000,
          data: { source: IncrementalSource.Scroll, id: 1, x: 0, y: 0 },
        },
      ];
      const result = await page.evaluate(
        async (recording, mode) => {
          const { Replayer, ReplayerEvents } = (window as IWindow).rrweb;
          let hostConstructions = 0;
          customElements.define(
            'replay-sample',
            class extends HTMLElement {
              constructor() {
                super();
                hostConstructions++;
              }
            },
          );
          const player = new Replayer(recording, {
            useVirtualDom: mode !== 'direct seek',
            skipInactive: mode === 'skip inactive',
          });
          const mirror = player.getMirror();
          if (mode === 'skip inactive') {
            await new Promise<void>((resolve) => {
              player.on(ReplayerEvents.Flush, () => {
                if (mirror.getNode(100)) resolve();
              });
              player.play(450);
            });
          } else {
            player.pause(700);
          }
          const doc = player.iframe.contentDocument!;
          const nested = doc.querySelector('iframe')!.contentDocument;
          const nodes = [100, 101, 102, 103].map(
            (id) => mirror.getNode(id) as Element,
          );
          return {
            hostConstructions,
            background: doc.body.getAttribute('background'),
            pendingCommentInFrame:
              mirror.getNode(104)?.ownerDocument === nested,
            correctDocument: nodes.every(
              (node, i) => node.ownerDocument === (i < 2 ? doc : nested),
            ),
            connected: nodes.map((node) => node.isConnected),
            attributes: nodes.map((node) => node.getAttributeNames()),
          };
        },
        recording,
        mode,
      );
      expect(result).toEqual({
        hostConstructions: 0,
        background: 'data:image/png;base64,',
        pendingCommentInFrame: true,
        correctDocument: true,
        connected: [true, false, true, false],
        attributes: [[], ['title'], ['title'], ['title']],
      });
    },
  );

  it.each(['real', 'virtual'])(
    'resolves pending siblings after their parent returns in %s playback',
    async (mode) => {
      const start = iframeEvents[0].timestamp;
      const mutation = {
        source: IncrementalSource.Mutation as const,
        texts: [],
        attributes: [],
        removes: [],
      };
      const element = (id: number) => ({
        id,
        type: NodeType.Element as const,
        tagName: 'div',
        attributes: {},
        childNodes: [],
      });
      const recording: eventWithTime[] = [
        ...iframeEvents.slice(0, 6),
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 600,
          data: {
            ...mutation,
            adds: [
              { parentId: 12, nextId: -1, node: element(100) },
              {
                parentId: 12,
                previousId: -1,
                nextId: null,
                node: element(101),
              },
              {
                parentId: 100,
                nextId: null,
                node: {
                  type: NodeType.Text,
                  id: 102,
                  textContent: 'child',
                },
              },
            ],
            attributes: [{ id: 101, attributes: { title: 'updated' } }],
          },
        },
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 650,
          data: {
            ...mutation,
            adds: [],
            removes: [{ parentId: 11, id: 12 }],
          },
        },
        iframeEvents[6],
      ];
      const restore = {
        ...mutation,
        adds: [
          { parentId: 11, nextId: null, node: element(12) },
          {
            parentId: 12,
            previousId: 100,
            nextId: 101,
            node: element(103),
          },
        ],
      };
      const result = await page.evaluate(
        (events, restore, isSync) => {
          const { Replayer, ReplayerEvents } = (window as IWindow).rrweb;
          const player = new Replayer(events);
          player.pause(700);
          const mirror = player.getMirror();
          const missingAtFlush = !mirror.getNode(12);
          player['applyMutation'](restore, isSync);
          if (isSync) player['emitter'].emit(ReplayerEvents.Flush);
          const parent = mirror.getNode(12)!;
          return {
            missingAtFlush,
            order: Array.from(parent.childNodes, (node) => mirror.getId(node)),
            child: mirror.getNode(102)?.textContent,
            title: (mirror.getNode(101) as HTMLElement)?.title,
            inFrame: mirror.getNode(100)?.ownerDocument === mirror.getNode(7),
            pending: Object.keys(player['legacy_missingNodeRetryMap']),
          };
        },
        recording,
        restore,
        mode === 'virtual',
      );
      expect(result).toEqual({
        missingAtFlush: true,
        order: [100, 103, 101],
        child: 'child',
        title: 'updated',
        inFrame: true,
        pending: [],
      });
    },
  );

  it.each(['real', 'virtual', 'direct'])(
    'applies deferred stylesheet rules once when a pending subtree attaches during %s playback',
    async (mode) => {
      const start = iframeEvents[0].timestamp;
      const mutation = {
        source: IncrementalSource.Mutation as const,
        texts: [],
        attributes: [],
        removes: [],
      };
      const element = (id: number, tagName: string) => ({
        type: NodeType.Element as const,
        id,
        tagName,
        attributes: {},
        childNodes: [],
      });
      const recording: eventWithTime[] = [
        ...iframeEvents.slice(0, 4),
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 300,
          data: {
            ...mutation,
            adds: [
              { parentId: 5, nextId: -1, node: element(100, 'div') },
              { parentId: 100, nextId: null, node: element(101, 'style') },
              {
                parentId: 101,
                nextId: null,
                node: {
                  type: NodeType.Text,
                  id: 102,
                  textContent: '.original { color: red; }',
                },
              },
            ],
          },
        },
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 350,
          data: {
            source: IncrementalSource.StyleSheetRule,
            id: 101,
            adds: [{ rule: '.recorded { color: blue; }', index: 1 }],
          },
        },
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 450,
          data: {
            source: IncrementalSource.StyleSheetRule,
            id: 101,
            removes: [{ index: 0 }],
          },
        },
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 500,
          data: {
            ...mutation,
            adds: [
              {
                parentId: 5,
                previousId: 100,
                nextId: null,
                node: element(103, 'span'),
              },
            ],
          },
        },
        iframeEvents[6],
      ];
      const result = await page.evaluate(
        async (recording, mode) => {
          const { Replayer, ReplayerEvents } = (window as IWindow).rrweb;
          const player = new Replayer(recording, {
            useVirtualDom: mode !== 'direct',
          });
          const mirror = player.getMirror();
          player.pause(400);
          const style = mirror.getNode(101) as HTMLStyleElement;
          const pending = !style.isConnected && !style.sheet;
          if (mode === 'virtual') player.pause(550);
          else {
            await new Promise<void>((resolve) => {
              player.on(ReplayerEvents.EventCast, () => {
                if (mirror.getNode(103)) resolve();
              });
              player.play(400);
            });
            player.pause();
          }
          return {
            pending,
            connected: style.isConnected,
            rules: Array.from(
              style.sheet?.cssRules ?? [],
              (rule) => rule.cssText,
            ),
          };
        },
        recording,
        mode,
      );
      expect(result).toEqual({
        pending: true,
        connected: true,
        rules: ['.recorded { color: blue; }'],
      });
    },
  );

  it('resets virtual playback and drains styles if the iframe detaches before flush', async () => {
    const recording: eventWithTime[] = [
      ...iframeEvents.slice(0, 5),
      {
        type: EventType.IncrementalSnapshot,
        timestamp: iframeEvents[0].timestamp + 600,
        data: {
          source: IncrementalSource.AdoptedStyleSheet,
          id: 1,
          styleIds: [],
        },
      },
    ];
    const result = await page.evaluate((recording) => {
      const { Replayer, IncrementalSource, EventType } = (window as IWindow)
        .rrweb;
      let queuedBeforeDetach = 0;
      const player = new Replayer(recording, {
        plugins: [
          {
            handler(event, isSync, { replayer }) {
              if (
                isSync &&
                event.type === EventType.IncrementalSnapshot &&
                event.data.source === IncrementalSource.AdoptedStyleSheet
              ) {
                queuedBeforeDetach = replayer['adoptedStyleSheets'].length;
                replayer.iframe.remove();
              }
            },
          },
        ],
      });
      player.pause(700);
      return {
        queuedBeforeDetach,
        detached: !player.iframe.contentDocument,
        usingVirtualDom: player.usingVirtualDom,
        virtualNodes: player.virtualDom.mirror.getIds(),
        remainingStyles: player['adoptedStyleSheets'].length,
      };
    }, recording);
    expect(result).toEqual({
      queuedBeforeDetach: 1,
      detached: true,
      usingVirtualDom: false,
      virtualNodes: [],
      remainingStyles: 0,
    });
  });

  it('can fast-forward mutation events containing nested iframe elements', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(iframeEvents)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events,{showDebug:true});
      replayer.pause(250);
    `);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;
    expect(await contentDocument!.$('iframe')).toBeNull();

    // restart the replayer
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(550);'); // add 'iframe one' at 500
    expect(await contentDocument!.$('iframe')).not.toBeNull();
    let iframeOneDocument = await (await contentDocument!.$(
      'iframe',
    ))!.contentFrame();
    expect(iframeOneDocument).not.toBeNull();
    expect(await iframeOneDocument!.$('noscript')).not.toBeNull();
    // make sure custom style rules are inserted rules
    expect((await iframeOneDocument!.$$('style')).length).toBe(1);
    expect(
      await iframeOneDocument!.$eval(
        'noscript',
        (element) => window.getComputedStyle(element).display,
      ),
    ).toEqual('none');

    // add 'iframe two' and 'iframe three' at 1000
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(1050);');
    // check the inserted style of iframe 'one' again
    iframeOneDocument = await (await contentDocument!.$(
      'iframe',
    ))!.contentFrame();
    expect((await iframeOneDocument!.$$('style')).length).toBe(1);

    expect((await contentDocument!.$$('iframe')).length).toEqual(2);
    let iframeTwoDocument = await (
      await contentDocument!.$$('iframe')
    )[1]!.contentFrame();
    expect(iframeTwoDocument).not.toBeNull();
    expect((await iframeTwoDocument!.$$('iframe')).length).toEqual(2);
    expect((await iframeTwoDocument!.$$('style')).length).toBe(1);
    const iframeThreeDocument = await (
      await iframeTwoDocument!.$$('iframe')
    )[0]!.contentFrame();
    let iframeFourDocument = await (
      await iframeTwoDocument!.$$('iframe')
    )[1]!.contentFrame();
    expect(iframeThreeDocument).not.toBeNull();
    expect((await iframeThreeDocument!.$$('style')).length).toBe(1);
    expect(iframeFourDocument).not.toBeNull();

    // add 'iframe four' at 1500
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(1550);');
    iframeTwoDocument = await (
      await contentDocument!.$$('iframe')
    )[1]!.contentFrame();
    expect((await iframeTwoDocument!.$$('style')).length).toBe(1);
    iframeFourDocument = await (
      await iframeTwoDocument!.$$('iframe')
    )[1]!.contentFrame();
    expect(await iframeFourDocument!.$('iframe')).toBeNull();
    expect((await iframeFourDocument!.$$('style')).length).toBe(1);
    expect(await iframeFourDocument!.title()).toEqual('iframe 4');

    // add 'iframe five' at 2000
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(2050);');
    iframeTwoDocument = await (
      await contentDocument!.$$('iframe')
    )[1]!.contentFrame();
    iframeFourDocument = await (
      await iframeTwoDocument!.$$('iframe')
    )[1]!.contentFrame();
    expect((await iframeFourDocument!.$$('style')).length).toBe(1);
    expect(await iframeFourDocument!.$('iframe')).not.toBeNull();
    const iframeFiveDocument = await (await iframeFourDocument!.$(
      'iframe',
    ))!.contentFrame();
    expect(iframeFiveDocument).not.toBeNull();
    expect((await iframeFiveDocument!.$$('style')).length).toBe(1);
    expect(await iframeFiveDocument!.$('noscript')).not.toBeNull();
    expect(
      await iframeFiveDocument!.$eval(
        'noscript',
        (element) => window.getComputedStyle(element).display,
      ),
    ).toEqual('none');

    // remove the html element of 'iframe four' at 2500
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(2550);');
    iframeTwoDocument = await (
      await contentDocument!.$$('iframe')
    )[1]!.contentFrame();
    iframeFourDocument = await (
      await iframeTwoDocument!.$$('iframe')
    )[1]!.contentFrame();
    // the html element should be removed
    expect(await iframeFourDocument!.$('html')).toBeNull();
    // the doctype should still exist
    expect(
      await iframeTwoDocument!.evaluate(
        (iframe) => (iframe as HTMLIFrameElement)!.contentDocument!.doctype,
        (
          await iframeTwoDocument!.$$('iframe')
        )[1],
      ),
    ).not.toBeNull();
  });

  it('can fast-forward mutation events containing nested shadow doms', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(shadowDomEvents)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events,{showDebug:true});
      replayer.pause(550);
    `);
    // add shadow dom 'one' at 500
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;
    expect(
      await contentDocument!.$eval('div', (element) => element.shadowRoot),
    ).not.toBeNull();
    expect(
      await contentDocument!.evaluate(
        () =>
          document
            .querySelector('body > div')!
            .shadowRoot!.querySelector('span')!.textContent,
      ),
    ).toEqual('shadow dom one');

    // add shadow dom 'two' at 1000
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(1050);');
    expect(
      await contentDocument!.evaluate(
        () =>
          document
            .querySelector('body > div')!
            .shadowRoot!.querySelector('div')!.shadowRoot,
      ),
    ).not.toBeNull();
    expect(
      await contentDocument!.evaluate(
        () =>
          document
            .querySelector('body > div')!
            .shadowRoot!.querySelector('div')!
            .shadowRoot!.querySelector('span')!.textContent,
      ),
    ).toEqual('shadow dom two');
  });

  it('can fast-forward mutation events containing painted canvas in iframe', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(canvasInIframe)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events,{showDebug:true});
      replayer.pause(550);            
    `);
    const replayerIframe = await page.$('iframe');
    const contentDocument = await replayerIframe!.contentFrame()!;
    const iframe = await contentDocument!.$('iframe');
    expect(iframe).not.toBeNull();
    const docInIFrame = await iframe?.contentFrame();
    expect(docInIFrame).not.toBeNull();
    const canvasElements = await docInIFrame!.$$('canvas');
    // The first canvas is a blank one and the second is a painted one.
    expect(canvasElements.length).toEqual(2);

    const dataUrls = await docInIFrame?.$$eval('canvas', (elements) =>
      elements.map((element) => (element as HTMLCanvasElement).toDataURL()),
    );
    expect(dataUrls?.length).toEqual(2);
    // The painted canvas's data should not be empty.
    expect(dataUrls![1]).not.toEqual(dataUrls![0]);
  });

  it('can stream events in live mode', async () => {
    const status = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events, {
        liveMode: true
      });
      replayer.startLive();
      replayer.service.state.value;
    `);
    expect(status).toEqual('live');
  });

  it("shouldn't trigger ReplayerEvents.Finish in live mode", async () => {
    const status = await page.evaluate((FinishState) => {
      return new Promise((resolve) => {
        const win = window as IWindow;
        let triggeredFinish = false;
        const { Replayer } = win.rrweb;
        const replayer = new Replayer([], {
          liveMode: true,
        });
        replayer.on(FinishState, () => {
          triggeredFinish = true;
        });
        replayer.startLive();
        replayer.addEvent(win.events[0]);
        requestAnimationFrame(() => {
          resolve(triggeredFinish);
        });
      });
    }, ReplayerEvents.Finish);

    expect(status).toEqual(false);
  });

  it('replays same timestamp events in correct order', async () => {
    await page.evaluate(`events = ${JSON.stringify(orderingEvents)}`);
    await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play();
    `);
    await page.waitForTimeout(50);

    await assertDomSnapshot(page);
  });

  it('replays same timestamp events in correct order (with addAction)', async () => {
    await page.evaluate(`events = ${JSON.stringify(orderingEvents)}`);
    await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events.slice(0, events.length-2));
      replayer.play();
      replayer.addEvent(events[events.length-2]);
      replayer.addEvent(events[events.length-1]);
    `);
    await page.waitForTimeout(50);

    await assertDomSnapshot(page);
  });

  it('should destroy the replayer after calling destroy()', async () => {
    await page.evaluate(`events = ${JSON.stringify(events)}`);
    await page.evaluate(`
      const { Replayer } = rrweb;
      let replayer = new Replayer(events);
      replayer.play();      
    `);

    const replayerWrapperClassName = 'replayer-wrapper';
    let wrapper = await page.$(`.${replayerWrapperClassName}`);
    expect(wrapper).not.toBeNull();

    await page.evaluate(`replayer.destroy(); replayer = null;`);
    wrapper = await page.$(`.${replayerWrapperClassName}`);
    expect(wrapper).toBeNull();
  });

  it('can replay adopted stylesheet events', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(adoptedStyleSheet)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events,{showDebug:true});
      replayer.play();
    `);
    await page.waitForTimeout(600);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;
    const colorRGBMap = {
      yellow: 'rgb(255, 255, 0)',
      red: 'rgb(255, 0, 0)',
      blue: 'rgb(0, 0, 255)',
      green: 'rgb(0, 128, 0)',
    };
    const checkCorrectness = async () => {
      // check the adopted stylesheet is applied on the outermost document
      expect(
        await contentDocument!.$eval(
          'div',
          (element) => window.getComputedStyle(element).color,
        ),
      ).toEqual(colorRGBMap.yellow);

      // check the adopted stylesheet is applied on the shadow dom #1's root
      expect(
        await contentDocument!.evaluate(
          () =>
            window.getComputedStyle(
              document
                .querySelector('#shadow-host1')!
                .shadowRoot!.querySelector('span')!,
            ).color,
        ),
      ).toEqual(colorRGBMap.red);

      // check the adopted stylesheet is applied on document of the IFrame element
      expect(
        await contentDocument!.$eval(
          'iframe',
          (element) =>
            window.getComputedStyle(
              (element as HTMLIFrameElement).contentDocument!.querySelector(
                'h1',
              )!,
            ).color,
        ),
      ).toEqual(colorRGBMap.blue);

      // check the adopted stylesheet is applied on the shadow dom #2's root
      expect(
        await contentDocument!.evaluate(
          () =>
            window.getComputedStyle(
              document
                .querySelector('#shadow-host2')!
                .shadowRoot!.querySelector('span')!,
            ).color,
        ),
      ).toEqual(colorRGBMap.green);
    };
    await checkCorrectness();

    // To test the correctness of replaying adopted stylesheet events in the fast-forward mode.
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(600);');
    await checkCorrectness();
  });

  it('can replay modification events for adoptedStyleSheet', async () => {
    await page.evaluate(`
    events = ${JSON.stringify(adoptedStyleSheetModification)};
    const { Replayer } = rrweb;
    var replayer = new Replayer(events,{showDebug:true});
    replayer.pause(0);

    async function playTill(offsetTime) {
      replayer.play();
      return new Promise((resolve) => {
        const checkTime = () => {
          if (replayer.getCurrentTime() >= offsetTime) {
            replayer.pause();
            resolve(undefined);
          } else {
            requestAnimationFrame(checkTime);
          }
        };
        checkTime();
      });
    }`);

    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;

    // At 250ms, the adopted stylesheet is still empty.
    const check250ms = async () => {
      expect(
        await contentDocument!.evaluate(
          () =>
            document.adoptedStyleSheets.length === 1 &&
            document.adoptedStyleSheets[0].cssRules.length === 0,
        ),
      ).toBeTruthy();
      expect(
        await contentDocument!.evaluate(
          () =>
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets.length === 1 &&
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules.length === 0,
        ),
      ).toBeTruthy();
    };

    // At 300ms, the adopted stylesheet is replaced with new content.
    const check300ms = async () => {
      expect(
        await contentDocument!.evaluate(
          () =>
            document.adoptedStyleSheets[0].cssRules.length === 1 &&
            document.adoptedStyleSheets[0].cssRules[0].cssText ===
              'div { color: yellow; }',
        ),
      ).toBeTruthy();
      expect(
        await contentDocument!.evaluate(
          () =>
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules.length === 1 &&
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules[0].cssText ===
              'h1 { color: blue; }',
        ),
      ).toBeTruthy();
    };

    // At 400ms, check replaceSync API.
    const check400ms = async () => {
      expect(
        await contentDocument!.evaluate(
          () =>
            document.adoptedStyleSheets[0].cssRules.length === 1 &&
            document.adoptedStyleSheets[0].cssRules[0].cssText ===
              'div { display: inline; }',
        ),
      ).toBeTruthy();
      expect(
        await contentDocument!.evaluate(
          () =>
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules.length === 1 &&
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules[0].cssText ===
              'h1 { font-size: large; }',
        ),
      ).toBeTruthy();
    };

    // At 500ms, check CSSStyleDeclaration API.
    const check500ms = async () => {
      expect(
        await contentDocument!.evaluate(
          () =>
            document.adoptedStyleSheets[0].cssRules.length === 1 &&
            document.adoptedStyleSheets[0].cssRules[0].cssText ===
              'div { color: green; }',
        ),
      ).toBeTruthy();
      expect(
        await contentDocument!.evaluate(
          () =>
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules.length === 2 &&
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules[0].cssText ===
              'h2 { color: red; }' &&
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules[1].cssText ===
              'h1 { font-size: medium !important; }',
        ),
      ).toBeTruthy();
    };

    // At 600ms, check insertRule and deleteRule API.
    const check600ms = async () => {
      expect(
        await contentDocument!.evaluate(
          () =>
            document.adoptedStyleSheets[0].cssRules.length === 2 &&
            document.adoptedStyleSheets[0].cssRules[0].cssText ===
              'div { color: green; }' &&
            document.adoptedStyleSheets[0].cssRules[1].cssText ===
              'body { border: 2px solid blue; }',
        ),
      ).toBeTruthy();
      expect(
        await contentDocument!.evaluate(
          () =>
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules.length === 1 &&
            document.querySelector('iframe')!.contentDocument!
              .adoptedStyleSheets[0].cssRules[0].cssText ===
              'h1 { font-size: medium !important; }',
        ),
      ).toBeTruthy();
    };

    await page.evaluate(`playTill(250)`);
    await check250ms();

    await page.evaluate(`playTill(300)`);
    await check300ms();

    await page.evaluate(`playTill(400)`);
    await check400ms();

    await page.evaluate(`playTill(500)`);
    await check500ms();

    await page.evaluate(`playTill(600)`);
    await check600ms();

    // To test the correctness of replaying adopted stylesheet mutation events in the fast-forward mode.
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(280);');
    await check250ms();

    await page.evaluate('replayer.pause(330);');
    await check300ms();

    await page.evaluate('replayer.pause(430);');
    await check400ms();

    await page.evaluate('replayer.pause(530);');
    await check500ms();

    await page.evaluate('replayer.pause(630);');
    await check600ms();
  });

  it('can replay adoptedStyleSheets embedded inline in the full snapshot', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(adoptedStyleSheetInSnapshot)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events, { showDebug: true });
      replayer.play();
    `);
    await page.waitForTimeout(300);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;

    const checkCorrectness = async () => {
      // Shadow root's adoptedStyleSheet (styleId 1) serialized inline in snapshot
      expect(
        await contentDocument!.evaluate(
          () =>
            window.getComputedStyle(
              document
                .querySelector('#shadow-host')!
                .shadowRoot!.querySelector('span')!,
            ).color,
        ),
      ).toEqual('rgb(255, 0, 0)');

      // Document-level adoptedStyleSheet (styleId 2) serialized inline in snapshot
      expect(
        await contentDocument!.evaluate(
          () => window.getComputedStyle(document.body).backgroundColor,
        ),
      ).toEqual('rgb(0, 128, 0)');
    };
    await checkCorrectness();

    // Verify correctness also holds in fast-forward mode
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(300);');
    await checkCorrectness();
  });

  it('keeps shared adoptedStyleSheet rules whose first host is unresolved', async () => {
    // The rules for styleIds 1 and 2 arrive on events for hosts the replayer
    // can't resolve (id -1, and an id that never appears). Later hosts
    // reference those styleIds without rules, so the sheets must still be
    // registered when the first event's host is missing.
    await page.evaluate(`
      events = ${JSON.stringify(adoptedStyleSheetUnresolvedHost)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events, { showDebug: true });
      replayer.play();
    `);
    await page.waitForTimeout(700);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;

    const expected = {
      sheets: 2,
      color: 'rgb(255, 0, 0)',
      fontSize: '24px',
      fontWeight: '700',
    };
    const checkCorrectness = async () => {
      for (const hostId of ['#shadow-host-1', '#shadow-host-2']) {
        const style = await contentDocument!.evaluate((selector) => {
          const root = document.querySelector(selector)!.shadowRoot!;
          const computed = window.getComputedStyle(root.querySelector('span')!);
          return {
            sheets: root.adoptedStyleSheets.length,
            color: computed.color,
            fontSize: computed.fontSize,
            fontWeight: computed.fontWeight,
          };
        }, hostId);
        expect(style).toEqual(expected);
      }

      // Hosts in the nested iframe can't adopt sheets built in the top
      // replay document, so they must get their own copies, not throw.
      // #iframe-host-inline carries the sheets on its mutation add.
      for (const hostId of ['#iframe-host', '#iframe-host-inline']) {
        const nested = await contentDocument!.evaluate((selector) => {
          const doc = (document.querySelector('#nested') as HTMLIFrameElement)
            .contentDocument!;
          const root = doc.querySelector(selector)!.shadowRoot!;
          const computed = doc.defaultView!.getComputedStyle(
            root.querySelector('span')!,
          );
          return {
            sheets: root.adoptedStyleSheets.length,
            color: computed.color,
            fontSize: computed.fontSize,
            fontWeight: computed.fontWeight,
          };
        }, hostId);
        expect(nested).toEqual(expected);
      }
    };
    await checkCorrectness();

    // Same result when the events are applied synchronously on a seek.
    await page.evaluate('replayer.play(0);');
    await waitForRAF(page);
    await page.evaluate('replayer.pause(600);');
    await checkCorrectness();
  });

  it('can replay adoptedStyleSheets embedded inline on a mutation add', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(adoptedStyleSheetMutationAdd)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events, { showDebug: true });
      replayer.play();
    `);
    await page.waitForTimeout(300);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;

    expect(
      await contentDocument!.evaluate(() => {
        const host = document.querySelector('#dynamic-icon') as HTMLElement;
        const svg = host?.shadowRoot?.querySelector('svg') as SVGElement;
        if (!host || !svg) return null;
        return {
          hostWidth: host.getBoundingClientRect().width,
          svgWidth: svg.getBoundingClientRect().width,
          sheetCount: host.shadowRoot!.adoptedStyleSheets.length,
        };
      }),
    ).toEqual({
      hostWidth: 24,
      svgWidth: 24,
      sheetCount: 1,
    });
  });

  it('applies inline adoptedStyleSheets from mutation adds when seeking with useVirtualDom', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(adoptedStyleSheetMutationAdd)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events, { useVirtualDom: true });
      replayer.pause(500);
    `);
    await page.waitForTimeout(300);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;

    expect(
      await contentDocument!.evaluate(() => {
        const host = document.querySelector('#dynamic-icon') as HTMLElement;
        const svg = host?.shadowRoot?.querySelector('svg') as SVGElement;
        if (!host || !svg) return null;
        return {
          svgWidth: svg.getBoundingClientRect().width,
          sheetCount: host.shadowRoot!.adoptedStyleSheets.length,
        };
      }),
    ).toEqual({
      svgWidth: 24,
      sheetCount: 1,
    });
  });

  it('reuses the same CSSStyleSheet object when two shadow hosts share a styleId', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(adoptedStyleSheetSharedInSnapshot)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events, { showDebug: true });
      replayer.play();
    `);
    await page.waitForTimeout(300);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;

    // Both shadow roots should have the rule applied (span is red)
    expect(
      await contentDocument!.evaluate(
        () =>
          window.getComputedStyle(
            document
              .querySelector('#shadow-host-1')!
              .shadowRoot!.querySelector('span')!,
          ).color,
      ),
    ).toEqual('rgb(255, 0, 0)');

    expect(
      await contentDocument!.evaluate(
        () =>
          window.getComputedStyle(
            document
              .querySelector('#shadow-host-2')!
              .shadowRoot!.querySelector('span')!,
          ).color,
      ),
    ).toEqual('rgb(255, 0, 0)');

    // The replayer must reuse the same CSSStyleSheet object for both hosts
    // (de-dup path: second host has rules: [] and looks up the sheet by styleId)
    expect(
      await contentDocument!.evaluate(
        () =>
          document.querySelector('#shadow-host-1')!.shadowRoot!
            .adoptedStyleSheets[0] ===
          document.querySelector('#shadow-host-2')!.shadowRoot!
            .adoptedStyleSheets[0],
      ),
    ).toBe(true);
  });

  it('applies rules to shared sheet even when inner host afterAppend fires before outer (post-order)', async () => {
    await page.evaluate(`
      events = ${JSON.stringify(adoptedStyleSheetNestedSharedInSnapshot)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events, { showDebug: true });
      replayer.play();
    `);
    await page.waitForTimeout(300);
    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;

    // #inner-host lives inside #outer-host's shadow root — must traverse to reach it
    // Outer shadow root span must be red
    expect(
      await contentDocument!.evaluate(
        () =>
          window.getComputedStyle(
            (
              document.querySelector('#outer-host') as HTMLElement
            ).shadowRoot!.querySelector('span')!,
          ).color,
      ),
    ).toEqual('rgb(255, 0, 0)');

    // Inner shadow root span must also be red (post-order fix: rules back-filled)
    expect(
      await contentDocument!.evaluate(() => {
        const innerHost = (
          document.querySelector('#outer-host') as HTMLElement
        ).shadowRoot!.querySelector('#inner-host') as HTMLElement;
        return window.getComputedStyle(
          innerHost.shadowRoot!.querySelector('span')!,
        ).color;
      }),
    ).toEqual('rgb(255, 0, 0)');

    // Outer and inner shadow roots must share the same CSSStyleSheet object
    expect(
      await contentDocument!.evaluate(() => {
        const outerRoot = (document.querySelector('#outer-host') as HTMLElement)
          .shadowRoot!;
        const innerHost = outerRoot.querySelector('#inner-host') as HTMLElement;
        return (
          outerRoot.adoptedStyleSheets[0] ===
          innerHost.shadowRoot!.adoptedStyleSheets[0]
        );
      }),
    ).toBe(true);
  });

  it('preserves shadow-DOM adoptedStyleSheets across a seek-cache restore', async () => {
    // Regression: the seek cache used to omit onAdoptedStyleSheet when
    // serializing the cached snapshot, so restoring from a checkpoint dropped
    // every shadow host's adoptedStyleSheets and styling vanished after a
    // scrub. The cache-hit path is reached on a backward seek to a time at or
    // after a previously captured checkpoint, so we warm the cache at 2000ms,
    // jump forward to 3500ms, then seek back to 2500ms — that final seek
    // restores from the 2000ms cache entry rather than replaying from the
    // original FullSnapshot, exercising exactly the path the bug lived on.
    await page.evaluate(`
      events = ${JSON.stringify(adoptedStyleSheetSharedWithIncrementals)};
      const { Replayer } = rrweb;
      var replayer = new Replayer(events, {
        showDebug: true,
        useSeekCache: true,
      });
      replayer.pause(2000);
    `);
    // Wait for captureSeekCacheEntry's 0-delay timer to fire and serialize.
    await page.waitForTimeout(300);

    await page.evaluate('replayer.pause(3500);');
    await page.waitForTimeout(300);

    // Backward seek — applyEventsSynchronously consults seekCache and the
    // 2000ms entry wins (latest entry ≤ 2500ms target).
    await page.evaluate('replayer.pause(2500);');
    await page.waitForTimeout(300);

    const iframe = await page.$('iframe');
    const contentDocument = await iframe!.contentFrame()!;

    // Both shadow hosts must have non-empty adoptedStyleSheets after restore.
    expect(
      await contentDocument!.evaluate(
        () =>
          document.querySelector('#shadow-host-1')!.shadowRoot!
            .adoptedStyleSheets.length,
      ),
    ).toBe(1);
    expect(
      await contentDocument!.evaluate(
        () =>
          document.querySelector('#shadow-host-2')!.shadowRoot!
            .adoptedStyleSheets.length,
      ),
    ).toBe(1);

    // Computed styling must come through on both spans.
    expect(
      await contentDocument!.evaluate(
        () =>
          window.getComputedStyle(
            document
              .querySelector('#shadow-host-1')!
              .shadowRoot!.querySelector('span')!,
          ).color,
      ),
    ).toEqual('rgb(255, 0, 0)');
    expect(
      await contentDocument!.evaluate(
        () =>
          window.getComputedStyle(
            document
              .querySelector('#shadow-host-2')!
              .shadowRoot!.querySelector('span')!,
          ).color,
      ),
    ).toEqual('rgb(255, 0, 0)');

    // Sheet must still be shared between hosts after restore.
    expect(
      await contentDocument!.evaluate(
        () =>
          document.querySelector('#shadow-host-1')!.shadowRoot!
            .adoptedStyleSheets[0] ===
          document.querySelector('#shadow-host-2')!.shadowRoot!
            .adoptedStyleSheets[0],
      ),
    ).toBe(true);
  });

  it('should replay document replacement events without warnings or errors', async () => {
    await page.evaluate(
      `events = ${JSON.stringify(documentReplacementEvents)}`,
    );
    const warningThrown = vi.fn();
    page.on('console', warningThrown);
    const errorThrown = vi.fn();
    page.on('pageerror', errorThrown);
    await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.play(500);
    `);
    await waitForRAF(page);

    // No warnings should be logged.
    expect(warningThrown).not.toHaveBeenCalled();
    // No errors should be thrown.
    expect(errorThrown).not.toHaveBeenCalled();
  });

  it('should remove outdated hover styles in iframes and shadow doms', async () => {
    await page.evaluate(`events = ${JSON.stringify(hoverInIframeShadowDom)}`);

    await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(550);
    `);
    const replayerIframe = await page.$('iframe');
    const contentDocument = await replayerIframe!.contentFrame()!;
    const iframe = await contentDocument!.$('iframe');
    expect(iframe).not.toBeNull();
    const docInIFrame = await iframe?.contentFrame();
    expect(docInIFrame).not.toBeNull();

    // hover element in iframe at 500ms
    expect(
      await docInIFrame?.evaluate(
        () => document.querySelector('span')?.className,
      ),
    ).toBe(':hover');
    // At this time, there should be no class name in shadow dom
    expect(
      await docInIFrame?.evaluate(() => {
        const shadowRoot = document.querySelector('div')?.shadowRoot;
        return (shadowRoot?.childNodes[0] as HTMLElement).className;
      }),
    ).toBe('');

    // hover element in shadow dom at 1000ms
    await page.evaluate('replayer.pause(1050);');
    // :hover style should be removed from iframe
    expect(
      await docInIFrame?.evaluate(
        () => document.querySelector('span')?.className,
      ),
    ).toBe('');
    expect(
      await docInIFrame?.evaluate(() => {
        const shadowRoot = document.querySelector('div')?.shadowRoot;
        return (shadowRoot?.childNodes[0] as HTMLElement).className;
      }),
    ).toBe(':hover');

    // hover element in iframe at 1500ms again
    await page.evaluate('replayer.pause(1550);');
    // hover style should be removed from shadow dom
    expect(
      await docInIFrame?.evaluate(() => {
        const shadowRoot = document.querySelector('div')?.shadowRoot;
        return (shadowRoot?.childNodes[0] as HTMLElement).className;
      }),
    ).toBe('');
    expect(
      await docInIFrame?.evaluate(
        () => document.querySelector('span')?.className,
      ),
    ).toBe(':hover');
  });

  it('should replay styles with :define pseudo-class', async () => {
    await page.evaluate(`events = ${JSON.stringify(customElementDefineClass)}`);

    const displayValue = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(200);
      const customElement = replayer.iframe.contentDocument.querySelector('custom-element');
      window.getComputedStyle(customElement).display;
    `);
    // If the custom element is not defined, the display value will be 'none'.
    // If the custom element is defined, the display value will be 'block'.
    expect(displayValue).toEqual('block');
  });

  it('can deal with legacy duplicate/conflicting values on textareas', async () => {
    await page.evaluate(`events = ${JSON.stringify(badTextareaEvents)}`);

    const displayValue = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(100);
      const textarea = replayer.iframe.contentDocument.querySelector('textarea');
      textarea.value;
    `);
    // If the custom element is not defined, the display value will be 'none'.
    // If the custom element is defined, the display value will be 'block'.
    expect(displayValue).toEqual('this value is used for replay');
  });

  it('can deal with duplicate/conflicting values on style elements', async () => {
    await page.evaluate(`events = ${JSON.stringify(badStyleEvents)}`);

    const changedColors = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(1000);
      // Get the color of the elements after applying the style mutation event
      [
        replayer.iframe.contentWindow.getComputedStyle(
          replayer.iframe.contentDocument.querySelector('#one'),
        ).color,
        replayer.iframe.contentWindow.getComputedStyle(
          replayer.iframe.contentDocument.querySelector('#two'),
        ).color,
      ];
`);
    const newColor = 'rgb(255, 255, 0)'; // yellow
    expect(changedColors).toEqual([newColor, newColor]);
  });

  it('inserts adds whose nextId is never recorded along with the nodes depending on them', async () => {
    await page.evaluate(
      `events = ${JSON.stringify(unresolvableMutationEvents)}`,
    );

    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events, { showWarning: false });
      const start = performance.now();
      replayer.pause(200);
      const doc = replayer.iframe.contentDocument;
      ({
        duration: performance.now() - start,
        resolvable: Boolean(doc.querySelector('#resolvable')),
        unresolvable: doc.querySelectorAll('[id^="unresolvable-"]').length,
        child: Boolean(doc.querySelector('#unresolvable-201 > #child-of-unresolvable')),
        waiterBeforeTarget:
          doc.querySelector('#waits-on-unresolvable')?.nextElementSibling?.id,
        missingParent: Boolean(doc.querySelector('#missing-parent')),
      });
    `);

    // the resolve loop used to spin until its 500ms timeout instead of
    // bailing out once the queue stopped shrinking
    expect((result as { duration: number }).duration).toBeLessThan(300);
    expect(result).toMatchObject({
      resolvable: true,
      unresolvable: 5,
      child: true,
      waiterBeforeTarget: 'unresolvable-201',
      missingParent: false,
    });
  });

  it('does not insert a second copy when a stuck add for a present node arrives again', async () => {
    const mutation = unresolvableMutationEvents.find(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.Mutation &&
        e.data.adds.some((a) => a.nextId === 9999),
    )!;
    // a node whose serialized form differs from the one in the mirror is
    // rebuilt rather than reused, so inserting it would leave two copies
    const again = {
      ...mutation,
      timestamp: mutation.timestamp + 50,
      data: {
        ...mutation.data,
        adds: mutation.data.adds.map((a) => ({
          ...a,
          node: {
            ...a.node,
            attributes: { ...a.node.attributes, 'data-again': '' },
          },
        })),
      },
    };
    await page.evaluate(
      `events = ${JSON.stringify([...unresolvableMutationEvents, again])}`,
    );

    const result = await page.evaluate(`
      const { Replayer } = rrweb;
      // the virtual dom diff would collapse nodes sharing an id, hiding the copy
      const replayer = new Replayer(events, { showWarning: false, useVirtualDom: false });
      replayer.pause(250);
      replayer.iframe.contentDocument.querySelectorAll('[id^="unresolvable-"]').length;
    `);

    expect(result).toBe(5);
  });

  it('applies a long run of mixed resolvable and stuck mutation events without the 500ms resolve timeout', async () => {
    await page.evaluate(
      `events = ${JSON.stringify(heavyUnresolvableMutationEvents)}`,
    );

    const result = await page.evaluate(`
        const { Replayer } = rrweb;
        const replayer = new Replayer(events, { showWarning: false });
        const start = performance.now();
        // last batch is timestamped ~100 + 19*10ms after the snapshot
        replayer.pause(400);
        const doc = replayer.iframe.contentDocument;
        ({
          duration: performance.now() - start,
          batches: doc.querySelectorAll('.batch').length,
          rows: doc.querySelectorAll('.row').length,
          cells: doc.querySelectorAll('.cell').length,
          delayedWaiters: doc.querySelectorAll('.delayed-waiter').length,
          delayedChildren: doc.querySelectorAll('.delayed-child').length,
          delayedSiblings: doc.querySelectorAll('.delayed-sibling').length,
          neverNext: doc.querySelectorAll('.never-next').length,
          missingParent: doc.querySelectorAll('.missing-parent').length,
        });
      `);

    const expected = expectedHeavyUnresolvableDom();
    const duration = (result as { duration: number }).duration;
    console.log(
      `heavy unresolvable fixture apply: ${duration.toFixed(1)}ms ` +
        `(pre-fix ~${HEAVY_UNRESOLVABLE_BATCHES * 500}ms)`,
    );
    // Measured locally: 15.8ms with the early exit vs 10031ms on master
    // (20 batches × 500ms timeout). Keep a 1s ceiling so CI noise cannot
    // hide even two leftover timeouts.
    expect(duration).toBeLessThan(1_000);
    expect(result).toMatchObject(expected);
  }, 15_000);

  it('injects rrweb default styles into shadow roots', async () => {
    await page.evaluate(`events = ${JSON.stringify(shadowDomEvents)}`);
    await page.evaluate(`
      const { Replayer } = rrweb;
      window.replayer = new Replayer(events);
      window.replayer.pause(1100); // ensure all shadow doms are created
    `);
    const iframe = await page.$('iframe');

    // Assert the SCRIPT_PLACEHOLDER is not present on the page.
    expect(iframe).not.toContain('SCRIPT_PLACEHOLDER');
  });
});
