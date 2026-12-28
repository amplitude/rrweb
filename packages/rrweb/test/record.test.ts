import { vi } from 'vitest';
import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  eventWithTime,
  listenerHandler,
  selectionData,
  styleSheetRuleData,
} from '@amplitude/rrweb-types';
import 'construct-style-sheets-polyfill';
import * as fs from 'fs';
import type { Server } from 'http';
import * as path from 'path';
import type * as puppeteer from 'puppeteer';
import type { recordOptions } from '../src/types';
import {
  assertSnapshot,
  getServerURL,
  launchPuppeteer,
  startServer,
  waitForRAF,
} from './utils';

interface ISuite {
  code: string;
  browser: puppeteer.Browser;
  page: puppeteer.Page;
  events: eventWithTime[];
}

interface IWindow extends Window {
  rrweb: {
    record: ((
      options: recordOptions<eventWithTime>,
    ) => listenerHandler | undefined) & {
      takeFullSnapshot: (isCheckout?: boolean | undefined) => void;
    };

    freezePage(): void;
    addCustomEvent<T>(tag: string, payload: T): void;
  };
  emit: (e: eventWithTime) => undefined;
}

const setup = function (this: ISuite, content: string): ISuite {
  const ctx = {} as ISuite;

  beforeAll(async () => {
    ctx.browser = await launchPuppeteer({
      devtools: true,
    });

    const bundlePath = path.resolve(__dirname, '../dist/rrweb.umd.cjs');
    ctx.code = fs.readFileSync(bundlePath, 'utf8');
  });

  beforeEach(async () => {
    ctx.page = await ctx.browser.newPage();
    await ctx.page.goto('about:blank');
    await ctx.page.setContent(content);
    await ctx.page.evaluate(ctx.code);

    ctx.events = [];
    await ctx.page.exposeFunction('emit', (e: eventWithTime) => {
      if (e.type === EventType.DomContentLoaded || e.type === EventType.Load) {
        return;
      }
      ctx.events.push(e);
    });

    ctx.page.on('console', (msg) => console.log('PAGE LOG:', msg.text()));
  });

  afterEach(async () => {
    await ctx.page.close();
  });

  afterAll(async () => {
    await ctx.browser.close();
  });

  return ctx;
};

describe('record', function (this: ISuite) {
  vi.setConfig({ testTimeout: 10_000 });

  const ctx: ISuite = setup.call(
    this,
    `
      <!DOCTYPE html>
      <html>
        <body>
          <input type="text" size="40" />
        </body>
      </html>
    `,
  );

  it('passes native interactions to hooks without adding them to recorded data', async () => {
    const result = await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      const events: eventWithTime[] = [];
      const native = new MouseEvent('click', {
        bubbles: true,
        ctrlKey: true,
        detail: 0,
      });
      let sameEvent = false;
      let ctrlKey = false;
      let detail = -1;
      const stop = record({
        emit: (event) => events.push(event),
        hooks: {
          mouseInteraction: (_data, event) => {
            sameEvent = event === native;
            ctrlKey = event?.ctrlKey ?? false;
            detail = event?.detail ?? -1;
          },
        },
      });
      document.querySelector('input')!.dispatchEvent(native);
      stop?.();
      return { sameEvent, ctrlKey, detail, events };
    });
    expect(result.sameEvent).toBe(true);
    expect(result.ctrlKey).toBe(true);
    expect(result.detail).toBe(0);
    const clicks = result.events.filter(
      (event) =>
        event.type === EventType.IncrementalSnapshot &&
        event.data.source === IncrementalSource.MouseInteraction &&
        event.data.type === MouseInteractions.Click,
    );
    expect(clicks).toHaveLength(1);
    expect(Object.keys(clicks[0].data).sort()).toEqual([
      'id',
      'source',
      'type',
      'x',
      'y',
    ]);
  });

  it.each(['class', 'selector', 'regex'] as const)(
    'masks text through nested shadow hosts by %s',
    async (rule) => {
      const events = await ctx.page.evaluate(async (rule) => {
        const { record } = (window as unknown as IWindow).rrweb;
        const recorded: eventWithTime[] = [];
        const host = document.createElement('div');
        const light = document.createElement('span');
        light.className = 'masked';
        light.textContent = 'sample-light';
        document.body.append(light);
        if (rule === 'selector') {
          // Exercise a mask above the outermost host.
          light.append(host);
        } else {
          host.className = 'masked';
          document.body.append(host);
        }
        const inner = document.createElement('section');
        host.attachShadow({ mode: 'open' }).append(inner);
        const root = inner.attachShadow({ mode: 'open' });
        const label = document.createElement('label');
        label.textContent = 'sample-initial';
        root.append(label);
        const stop = record({
          emit: (event) => recorded.push(event),
          maskTextClass:
            rule === 'regex'
              ? /^masked$/g
              : rule === 'class'
              ? 'masked'
              : 'unused',
          maskTextSelector: rule === 'selector' ? '.masked' : undefined,
          maskTextFn: (text, el) => `${el?.tagName}:${text.length}`,
        });
        label.append('sample-added');
        await Promise.resolve();
        label.firstChild!.textContent = 'sample-change';
        await Promise.resolve();
        stop?.();
        return recorded;
      }, rule);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain('sample-');
      expect(serialized).toContain('SPAN:12');
      expect(serialized).toContain('LABEL:14');
      expect(serialized).toContain('LABEL:12');
      expect(serialized).toContain('LABEL:13');
    },
  );

  it('passes the host to the mask callback for direct shadow text', async () => {
    const events = await ctx.page.evaluate(async () => {
      const { record } = (window as unknown as IWindow).rrweb;
      const recorded: eventWithTime[] = [];
      const host = document.createElement('section');
      document.body.append(host);
      const root = host.attachShadow({ mode: 'open' });
      root.append('sample-initial');
      const stop = record({
        emit: (event) => recorded.push(event),
        maskTextSelector: '*',
        maskTextFn: (text, el) => `${el?.tagName}:${text.length}`,
      });
      root.append('sample-added');
      await Promise.resolve();
      root.lastChild!.textContent = 'sample-change';
      await Promise.resolve();
      stop?.();
      return recorded;
    });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('sample-');
    expect(serialized).toContain('SECTION:14');
    expect(serialized).toContain('SECTION:12');
    expect(serialized).toContain('SECTION:13');
  });

  it.each(['class', 'selector', 'regex'] as const)(
    'skips observers and input for shadow hosts blocked by %s',
    async (rule) => {
      const { events, observed } = await ctx.page.evaluate(async (rule) => {
        const { record } = (window as unknown as IWindow).rrweb;
        const events: eventWithTime[] = [];
        const observed: string[] = [];
        const observe = MutationObserver.prototype.observe;
        MutationObserver.prototype.observe = function (target, options) {
          if (target instanceof ShadowRoot) observed.push(target.host.id);
          observe.call(this, target, options);
        };
        const makeHost = (id: string) => {
          const host = document.createElement('div');
          host.id = id;
          if (id !== 'control') host.className = 'blocked';
          return host;
        };
        const initial = makeHost('initial');
        const initialRoot = initial.attachShadow({ mode: 'open' });
        const late = makeHost('late');
        const nested = document.createElement('div');
        initialRoot.append(nested, 'omitted-initial');
        const control = makeHost('control');
        const controlRoot = control.attachShadow({ mode: 'open' });
        document.body.append(initial, late, control);
        const stop = record({
          emit: (event) => events.push(event),
          blockClass:
            rule === 'regex'
              ? /^blocked$/g
              : rule === 'class'
              ? 'blocked'
              : 'unused',
          blockSelector: rule === 'selector' ? '.blocked' : undefined,
        });
        const added = makeHost('added');
        const addedRoot = added.attachShadow({ mode: 'open' });
        document.body.append(added);
        await Promise.resolve();
        const lateRoot = late.attachShadow({ mode: 'open' });
        const nestedRoot = nested.attachShadow({ mode: 'open' });
        for (const root of [
          initialRoot,
          addedRoot,
          lateRoot,
          nestedRoot,
          controlRoot,
        ]) {
          const input = document.createElement('input');
          const prefix = root === controlRoot ? 'visible' : 'omitted';
          input.title = `${prefix}-attribute`;
          root.append(input, `${prefix}-text`);
          await Promise.resolve();
          input.value = `${prefix}-input`;
          input.dispatchEvent(
            new Event('input', { bubbles: true, composed: true }),
          );
        }
        await Promise.resolve();
        // Already observed: recheck the host before processing later batches.
        control.className = 'blocked';
        controlRoot.querySelector('input')!.title = 'omitted-update';
        controlRoot.lastChild!.textContent = 'omitted-change';
        controlRoot.append('omitted-add');
        await Promise.resolve();
        stop?.();
        MutationObserver.prototype.observe = observe;
        return { events, observed };
      }, rule);
      expect(observed).toEqual(['control']);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain('omitted-');
      expect(serialized).toContain('visible-attribute');
      expect(serialized).toContain('visible-text');
      expect(serialized).toContain('visible-input');
    },
  );

  it.each(['initial', 'deferred'] as const)(
    'resumes shadow updates after unblocking (%s setup)',
    async (phase) => {
      const events = await ctx.page.evaluate(async (phase) => {
        const { record } = (window as unknown as IWindow).rrweb;
        const events: eventWithTime[] = [];
        const parent = document.createElement('section');
        const host = document.createElement('div');
        parent.append(host);
        document.body.append(parent);
        const root = host.attachShadow({ mode: 'open' });
        const sheet = (name: string) => {
          const style = new CSSStyleSheet();
          style.replaceSync(`.${name} { color: red; }`);
          return style;
        };
        if (phase === 'initial') host.className = 'rr-block';
        const stop = record({
          emit: (event) => events.push(event),
          blockSelector: '[data-block]',
        });
        if (phase === 'deferred') parent.setAttribute('data-block', '');
        // Allow the deferred adopted stylesheet setup to run while blocked.
        await new Promise((resolve) => setTimeout(resolve, 0));
        root.append('omitted-text');
        root.adoptedStyleSheets = [sheet('omitted-style')];
        await Promise.resolve();

        if (phase === 'initial') host.className = '';
        else parent.removeAttribute('data-block');
        await Promise.resolve();
        root.append('visible-text');
        root.adoptedStyleSheets = [sheet('visible-style')];
        await new Promise((resolve) => setTimeout(resolve, 0));
        parent.setAttribute('data-block', '');
        root.adoptedStyleSheets = [sheet('omitted-later')];
        await Promise.resolve();
        stop?.();
        return events;
      }, phase);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain('omitted-');
      expect(serialized).toContain('visible-text');
      expect(serialized).toContain('visible-style');
      expect(
        events.filter(
          (event) =>
            event.type === EventType.IncrementalSnapshot &&
            event.data.source === IncrementalSource.AdoptedStyleSheet,
        ),
      ).toHaveLength(1);
    },
  );

  it('will only have one full snapshot without checkout config', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
      });
    });
    let count = 30;
    while (count--) {
      await ctx.page.type('input', 'a');
    }
    await ctx.page.waitForTimeout(10);
    expect(ctx.events.length).toEqual(33);
    expect(
      ctx.events.filter((event: eventWithTime) => event.type === EventType.Meta)
        .length,
    ).toEqual(1);
    expect(
      ctx.events.filter(
        (event: eventWithTime) => event.type === EventType.FullSnapshot,
      ).length,
    ).toEqual(1);
  });

  it('can checkout full snapshot by count', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
        checkoutEveryNth: 10,
      });
    });
    let count = 30;
    while (count--) {
      await ctx.page.type('input', 'a');
    }
    await ctx.page.waitForTimeout(10);
    expect(ctx.events.length).toEqual(39);
    expect(
      ctx.events.filter((event: eventWithTime) => event.type === EventType.Meta)
        .length,
    ).toEqual(4);
    expect(
      ctx.events.filter(
        (event: eventWithTime) => event.type === EventType.FullSnapshot,
      ).length,
    ).toEqual(4);
    expect(ctx.events[1].type).toEqual(EventType.FullSnapshot);
    expect(ctx.events[13].type).toEqual(EventType.FullSnapshot);
    expect(ctx.events[25].type).toEqual(EventType.FullSnapshot);
    expect(ctx.events[37].type).toEqual(EventType.FullSnapshot);
  });

  it('can checkout full snapshot by time', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
        checkoutEveryNms: 500,
      });
    });
    await ctx.page.type('input', 'a');
    await ctx.page.waitForTimeout(300);
    expect(
      ctx.events.filter((event: eventWithTime) => event.type === EventType.Meta)
        .length,
    ).toEqual(1); // before first automatic snapshot
    expect(
      ctx.events.filter(
        (event: eventWithTime) => event.type === EventType.FullSnapshot,
      ).length,
    ).toEqual(1); // before first automatic snapshot
    await ctx.page.waitForTimeout(200);
    await ctx.page.type('input', 'a');
    await ctx.page.waitForTimeout(10);
    expect(
      ctx.events.filter((event: eventWithTime) => event.type === EventType.Meta)
        .length,
    ).toEqual(2);
    expect(
      ctx.events.filter(
        (event: eventWithTime) => event.type === EventType.FullSnapshot,
      ).length,
    ).toEqual(2);
  });

  it('is safe to checkout during async callbacks', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
        checkoutEveryNth: 2,
      });
      const p = document.createElement('p');
      const span = document.createElement('span');
      setTimeout(() => {
        document.body.appendChild(p);
        p.appendChild(span);
        document.body.removeChild(document.querySelector('input')!);
      }, 0);
      setTimeout(() => {
        span.innerText = 'test';
      }, 10);
      setTimeout(() => {
        p.removeChild(span);
        document.body.appendChild(span);
      }, 10);
    });
    await ctx.page.waitForTimeout(100);
    await assertSnapshot(ctx.events);
  });

  it('should record scroll position', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
      });
      const p = document.createElement('p');
      p.innerText = 'testtesttesttesttesttesttesttesttesttest';
      p.setAttribute('style', 'overflow: auto; height: 1px; width: 1px;');
      document.body.appendChild(p);
      p.scrollTop = 10;
      p.scrollLeft = 10;
    });
    await waitForRAF(ctx.page);
    await assertSnapshot(ctx.events);
  });

  it('should record selection event', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
      });
      const startNode = document.createElement('p');

      startNode.innerText =
        'Lorem ipsum dolor sit amet consectetur adipisicing elit.';

      const endNode = document.createElement('span');
      endNode.innerText =
        'nihil ipsum officiis pariatur laboriosam quas,corrupti vero vitae minus.';

      document.body.appendChild(startNode);
      document.body.appendChild(endNode);

      const selection = window.getSelection();
      const range = new Range();

      range.setStart(startNode!.firstChild!, 10);
      range.setEnd(endNode!.firstChild!, 2);

      selection?.addRange(range);
    });
    await waitForRAF(ctx.page);
    const selectionData = ctx.events
      .filter(({ type, data }) => {
        return (
          type === EventType.IncrementalSnapshot &&
          data.source === IncrementalSource.Selection
        );
      })
      .map((ev) => ev.data as selectionData);

    expect(selectionData.length).toEqual(1);
    expect(selectionData[0].ranges[0].startOffset).toEqual(10);
    expect(selectionData[0].ranges[0].endOffset).toEqual(2);
  });

  it('can add custom event', async () => {
    await ctx.page.evaluate(() => {
      const { record, addCustomEvent } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
      });
      addCustomEvent<number>('tag1', 1);
      addCustomEvent<{ a: string }>('tag2', {
        a: 'b',
      });
    });
    await ctx.page.waitForTimeout(50);
    await assertSnapshot(ctx.events);
  });

  it('captures stylesheet rules', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;

      record({
        emit: (window as unknown as IWindow).emit,
      });

      const styleElement = document.createElement('style');
      document.head.appendChild(styleElement);

      const styleSheet = <CSSStyleSheet>styleElement.sheet;
      // begin: pre-serialization
      const ruleIdx0 = styleSheet.insertRule('body { background: #000; }');
      const ruleIdx1 = styleSheet.insertRule('body { background: #111; }');

      styleSheet.deleteRule(ruleIdx1);
      // end: pre-serialization
      setTimeout(() => {
        styleSheet.insertRule('body { color: #fff; }');
      }, 0);
      setTimeout(() => {
        styleSheet.deleteRule(ruleIdx0);
      }, 5);
      setTimeout(() => {
        styleSheet.insertRule('body { color: #ccc; }');
      }, 10);
    });
    await ctx.page.waitForTimeout(50);
    const styleSheetRuleEvents = ctx.events.filter(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.StyleSheetRule,
    );
    const addRules = styleSheetRuleEvents.filter((e) =>
      Boolean((e.data as styleSheetRuleData).adds),
    );
    const removeRuleCount = styleSheetRuleEvents.filter((e) =>
      Boolean((e.data as styleSheetRuleData).removes),
    ).length;
    // pre-serialization insert/delete should be ignored
    expect(addRules.length).toEqual(2);
    expect((addRules[0].data as styleSheetRuleData).adds).toEqual([
      {
        rule: 'body { color: #fff; }',
      },
    ]);
    expect((addRules[1].data as styleSheetRuleData).adds).toEqual([
      {
        rule: 'body { color: #ccc; }',
      },
    ]);
    expect(removeRuleCount).toEqual(1);
    await assertSnapshot(ctx.events);
  });

  it('captures stylesheet rules with deprecated addRule & removeRule properties', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;

      record({
        emit: (window as unknown as IWindow).emit,
      });

      const styleElement = document.createElement('style');
      document.head.appendChild(styleElement);

      const styleSheet = <CSSStyleSheet>styleElement.sheet;
      // begin: pre-serialization
      const ruleIdx0 = styleSheet.addRule('body', 'background: #000;');
      const ruleIdx1 = styleSheet.addRule('body', 'background: #111;');

      styleSheet.removeRule(ruleIdx1);
      // end: pre-serialization
      setTimeout(() => {
        styleSheet.addRule('body', 'color: #fff;');
      }, 0);
      setTimeout(() => {
        styleSheet.removeRule(ruleIdx0);
      }, 5);
      setTimeout(() => {
        styleSheet.addRule('body', 'color: #ccc;');
      }, 10);
    });
    await ctx.page.waitForTimeout(50);
    const styleSheetRuleEvents = ctx.events.filter(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.StyleSheetRule,
    );
    const addRules = styleSheetRuleEvents.filter((e) =>
      Boolean((e.data as styleSheetRuleData).adds),
    );
    const removeRuleCount = styleSheetRuleEvents.filter((e) =>
      Boolean((e.data as styleSheetRuleData).removes),
    ).length;
    // pre-serialization insert/delete should be ignored
    expect(addRules.length).toEqual(2);
    expect((addRules[0].data as styleSheetRuleData).adds).toEqual([
      {
        index: 1,
        rule: 'body { color: #fff; }',
      },
    ]);
    expect((addRules[1].data as styleSheetRuleData).adds).toEqual([
      {
        index: 1,
        rule: 'body { color: #ccc; }',
      },
    ]);
    expect(removeRuleCount).toEqual(1);
    await assertSnapshot(ctx.events);
  });

  const captureNestedStylesheetRulesTest = async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;

      record({
        emit: (window as unknown as IWindow).emit,
      });

      const styleElement = document.createElement('style');
      document.head.appendChild(styleElement);

      const styleSheet = <CSSStyleSheet>styleElement.sheet;
      styleSheet.insertRule('@media {}');
      const atMediaRule = styleSheet.cssRules[0] as CSSMediaRule;

      const ruleIdx0 = atMediaRule.insertRule('body { background: #000; }', 0);
      const ruleIdx1 = atMediaRule.insertRule('body { background: #111; }', 0);
      atMediaRule.deleteRule(ruleIdx1);
      setTimeout(() => {
        atMediaRule.insertRule('body { color: #fff; }', 0);
      }, 0);
      setTimeout(() => {
        atMediaRule.deleteRule(ruleIdx0);
      }, 5);
      setTimeout(() => {
        atMediaRule.insertRule('body { color: #ccc; }', 0);
      }, 10);
    });
    await ctx.page.waitForTimeout(50);
    const styleSheetRuleEvents = ctx.events.filter(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.StyleSheetRule,
    );
    const addRuleCount = styleSheetRuleEvents.filter((e) =>
      Boolean((e.data as styleSheetRuleData).adds),
    ).length;
    const removeRuleCount = styleSheetRuleEvents.filter((e) =>
      Boolean((e.data as styleSheetRuleData).removes),
    ).length;
    // sync insert/delete should be ignored
    expect(addRuleCount).toEqual(2);
    expect(removeRuleCount).toEqual(1);
    await assertSnapshot(ctx.events);
  };
  it('captures nested stylesheet rules', captureNestedStylesheetRulesTest);

  describe('without CSSGroupingRule support', () => {
    // Safari currently doesn't support CSSGroupingRule, let's test without that
    // https://caniuse.com/?search=CSSGroupingRule
    beforeEach(async () => {
      await ctx.page.evaluate(() => {
        /* @ts-ignore: override CSSGroupingRule */
        CSSGroupingRule = undefined;
      });
      // load a fresh rrweb recorder without CSSGroupingRule
      await ctx.page.evaluate(ctx.code);
    });
    it('captures nested stylesheet rules', captureNestedStylesheetRulesTest);
  });

  it('captures style property changes', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;

      record({
        emit: (window as unknown as IWindow).emit,
        ignoreCSSAttributes: new Set(['color']),
      });

      const styleElement = document.createElement('style');
      document.head.appendChild(styleElement);

      const styleSheet = <CSSStyleSheet>styleElement.sheet;
      styleSheet.insertRule('body { background: #000; }');
      setTimeout(() => {
        // should be ignored
        (styleSheet.cssRules[0] as CSSStyleRule).style.setProperty(
          'color',
          'green',
        );

        // should be captured because we did not block it
        (styleSheet.cssRules[0] as CSSStyleRule).style.setProperty(
          'border-color',
          'green',
        );

        (styleSheet.cssRules[0] as CSSStyleRule).style.removeProperty(
          'background',
        );
      }, 0);
    });
    await ctx.page.waitForTimeout(50);
    await assertSnapshot(ctx.events);
  });

  it('captures inserted style text nodes correctly', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;

      const styleEl = document.createElement(`style`);
      styleEl.append(document.createTextNode('div { color: red; }'));
      styleEl.append(document.createTextNode('section { color: blue; }'));
      document.head.appendChild(styleEl);

      record({
        emit: (window as unknown as IWindow).emit,
      });

      styleEl.append(document.createTextNode('span { color: orange; }'));
      styleEl.append(document.createTextNode('h1 { color: pink; }'));
    });
    await waitForRAF(ctx.page);
    await assertSnapshot(ctx.events);
  });

  it('captures stylesheets with `blob:` url', async () => {
    await ctx.page.evaluate(() => {
      const link1 = document.createElement('link');
      link1.setAttribute('rel', 'stylesheet');
      link1.setAttribute(
        'href',
        URL.createObjectURL(
          new Blob(['body { color: pink; }'], {
            type: 'text/css',
          }),
        ),
      );
      document.head.appendChild(link1);
    });
    await waitForRAF(ctx.page);
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;

      record({
        inlineStylesheet: true,
        emit: (window as unknown as IWindow).emit,
      });
    });
    await waitForRAF(ctx.page);
    await assertSnapshot(ctx.events);
  });

  it('captures mutations on adopted stylesheets', async () => {
    await ctx.page.evaluate(() => {
      return new Promise((resolve) => {
        document.body.innerHTML = `
        <div>div in outermost document</div>
        <iframe></iframe>
      `;

        const sheet = new CSSStyleSheet();
        // Add stylesheet to a document.

        document.adoptedStyleSheets = [sheet];

        const iframe = document.querySelector('iframe');
        const sheet2 = new (
          iframe!.contentWindow! as Window & typeof globalThis
        ).CSSStyleSheet();

        // Add stylesheet to an IFrame document.
        iframe!.contentDocument!.adoptedStyleSheets = [sheet2];
        iframe!.contentDocument!.body.innerHTML = '<h1>h1 in iframe</h1>';

        const { rrweb, emit } = window as unknown as IWindow;
        rrweb.record({
          emit,
        });

        setTimeout(() => {
          sheet.replace!('div { color: yellow; }');
          sheet2.replace!('h1 { color: blue; }');
        }, 0);

        setTimeout(() => {
          sheet.replaceSync!('div { display: inline ; }');
          sheet2.replaceSync!('h1 { font-size: large; }');
        }, 5);

        setTimeout(() => {
          (sheet.cssRules[0] as CSSStyleRule).style.setProperty(
            'color',
            'green',
          );
          (sheet.cssRules[0] as CSSStyleRule).style.removeProperty('display');
          (sheet2.cssRules[0] as CSSStyleRule).style.setProperty(
            'font-size',
            'medium',
            'important',
          );
          sheet2.insertRule('h2 { color: red; }');
        }, 10);

        setTimeout(() => {
          sheet.insertRule('body { border: 2px solid blue; }', 1);
          sheet2.deleteRule(0);
        }, 15);

        setTimeout(() => {
          resolve(undefined);
        }, 20);
      });
    });
    await waitForRAF(ctx.page);
    await assertSnapshot(ctx.events);
  });

  it('captures adopted stylesheets in nested shadow doms and iframes', async () => {
    await ctx.page.evaluate(() => {
      document.body.innerHTML = `
        <div id="shadow-host-1">entry</div>
      `;

      let shadowHost = document.querySelector('div')!;
      shadowHost!.attachShadow({ mode: 'open' });
      let iframeDocument: Document;
      const NestedDepth = 4;
      // construct nested shadow doms and iframe elements
      for (let i = 1; i <= NestedDepth; i++) {
        const shadowRoot = shadowHost.shadowRoot!;
        const iframeElement = document.createElement('iframe');
        shadowRoot.appendChild(iframeElement);
        iframeElement.id = `iframe-${i}`;
        iframeDocument = iframeElement.contentDocument!;
        shadowHost = iframeDocument.createElement('div');
        shadowHost.id = `shadow-host-${i + 1}`;
        iframeDocument.body.append(shadowHost);
        shadowHost!.attachShadow({ mode: 'open' });
      }

      const iframeWin = iframeDocument!.defaultView!;
      const sheet1 = new iframeWin.CSSStyleSheet();
      sheet1.replaceSync!('h1 {color: blue;}');
      iframeDocument!.adoptedStyleSheets = [sheet1];
      const sheet2 = new iframeWin.CSSStyleSheet();
      sheet2.replaceSync!('div {font-size: large;}');
      shadowHost.shadowRoot!.adoptedStyleSheets = [sheet2];

      const { rrweb, emit } = window as unknown as IWindow;
      rrweb.record({
        emit,
      });

      setTimeout(() => {
        sheet1.insertRule!('div { display: inline ; }', 1);
        sheet2.replaceSync!('h1 { font-size: large; }');
      }, 100);

      setTimeout(() => {
        const sheet3 = new iframeWin.CSSStyleSheet();
        sheet3.replaceSync!('span {background-color: red;}');
        iframeDocument!.adoptedStyleSheets = [sheet3, sheet2];
        shadowHost.shadowRoot!.adoptedStyleSheets = [sheet1, sheet3];
      }, 150);
    });
    await ctx.page.waitForTimeout(200);
    await assertSnapshot(ctx.events);
  });

  it('captures adopted stylesheets of shadow doms in checkout full snapshot', async () => {
    await ctx.page.evaluate(() => {
      return new Promise((resolve) => {
        document.body.innerHTML = `
            <div id="shadow-host-1">entry</div>
          `;

        let shadowHost = document.querySelector('div')!;
        shadowHost!.attachShadow({ mode: 'open' });
        const sheet = new CSSStyleSheet();
        sheet.replaceSync!('h1 {color: blue;}');
        shadowHost.shadowRoot!.adoptedStyleSheets = [sheet];

        const { rrweb, emit } = window as unknown as IWindow;
        rrweb.record({
          emit,
          captureAdoptedStyleSheets: true,
        });

        setTimeout(() => {
          // When a full snapshot is checked out manually, all adoptedStylesheets should also be captured.
          rrweb.record.takeFullSnapshot(true);
          resolve(undefined);
        }, 10);
      });
    });
    await waitForRAF(ctx.page);
    await assertSnapshot(ctx.events);
  });

  it('inlines adoptedStyleSheets on dynamically added shadow hosts when captureAdoptedStyleSheets is true', async () => {
    await ctx.page.evaluate(() => {
      return new Promise((resolve) => {
        document.body.innerHTML = '';

        const { rrweb, emit } = window as unknown as IWindow;
        rrweb.record({ emit, captureAdoptedStyleSheets: true });

        setTimeout(() => {
          const host = document.createElement('div');
          host.id = 'dynamic-icon';
          document.body.appendChild(host);
          host.attachShadow({ mode: 'open' });
          const sheet = new CSSStyleSheet();
          sheet.replaceSync!('svg { width: 24px; height: 24px; }');
          host.shadowRoot!.adoptedStyleSheets = [sheet];
          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg',
            'svg',
          );
          svg.setAttribute('viewBox', '0 0 24 24');
          host.shadowRoot!.appendChild(svg);
          resolve(undefined);
        }, 50);
      });
    });
    await waitForRAF(ctx.page);
    await ctx.page.waitForTimeout(100);

    const mutation = ctx.events.find(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        (e.data as { source?: number }).source === IncrementalSource.Mutation,
    ) as eventWithTime & {
      data: { adds?: Array<{ node?: { adoptedStyleSheets?: unknown[] } }> };
    };
    const addedHost = mutation?.data.adds?.find(
      (add) => add.node?.adoptedStyleSheets?.length,
    );
    expect(addedHost?.node?.adoptedStyleSheets?.[0]).toMatchObject({
      rules: [{ rule: 'svg { width: 24px; height: 24px; }', index: 0 }],
    });
  });

  it('dedupes shared adoptedStyleSheets between full snapshot and mutation add when captureAdoptedStyleSheets is true', async () => {
    await ctx.page.evaluate(() => {
      return new Promise((resolve) => {
        document.body.innerHTML = '';

        const sharedSheet = new CSSStyleSheet();
        sharedSheet.replaceSync!('.icon { width: 16px; }');

        const existingHost = document.createElement('div');
        existingHost.id = 'existing-icon';
        document.body.appendChild(existingHost);
        existingHost.attachShadow({ mode: 'open' });
        existingHost.shadowRoot!.adoptedStyleSheets = [sharedSheet];

        const { rrweb, emit } = window as unknown as IWindow;
        rrweb.record({ emit, captureAdoptedStyleSheets: true });

        setTimeout(() => {
          rrweb.record.takeFullSnapshot(true);
          setTimeout(() => {
            const newHost = document.createElement('div');
            newHost.id = 'new-icon';
            document.body.appendChild(newHost);
            newHost.attachShadow({ mode: 'open' });
            newHost.shadowRoot!.adoptedStyleSheets = [sharedSheet];
            resolve(undefined);
          }, 10);
        }, 10);
      });
    });
    await waitForRAF(ctx.page);
    await ctx.page.waitForTimeout(100);

    const mutation = ctx.events.find(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        (e.data as { source?: number }).source === IncrementalSource.Mutation,
    ) as eventWithTime & {
      data: {
        adds?: Array<{
          node?: { adoptedStyleSheets?: { rules: unknown[] }[] };
        }>;
      };
    };
    const addedHost = mutation?.data.adds?.find(
      (add) => add.node?.adoptedStyleSheets?.length,
    );
    expect(addedHost?.node?.adoptedStyleSheets?.[0]?.rules).toHaveLength(0);
  });

  it('dedupes shared adoptedStyleSheets across mutation adds when captureAdoptedStyleSheets is true', async () => {
    await ctx.page.evaluate(() => {
      return new Promise((resolve) => {
        document.body.innerHTML = '';

        const { rrweb, emit } = window as unknown as IWindow;
        rrweb.record({ emit, captureAdoptedStyleSheets: true });

        setTimeout(() => {
          const sharedSheet = new CSSStyleSheet();
          sharedSheet.replaceSync!('.icon { width: 16px; }');

          for (let i = 0; i < 2; i++) {
            const host = document.createElement('div');
            host.className = 'icon-host';
            document.body.appendChild(host);
            host.attachShadow({ mode: 'open' });
            host.shadowRoot!.adoptedStyleSheets = [sharedSheet];
          }
          resolve(undefined);
        }, 50);
      });
    });
    await waitForRAF(ctx.page);
    await ctx.page.waitForTimeout(100);

    const mutation = ctx.events.find(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        (e.data as { source?: number }).source === IncrementalSource.Mutation,
    ) as eventWithTime & {
      data: {
        adds?: Array<{
          node?: { adoptedStyleSheets?: { rules: unknown[] }[] };
        }>;
      };
    };
    const hostsWithSheets =
      mutation?.data.adds?.filter(
        (add) => add.node?.adoptedStyleSheets?.length,
      ) ?? [];
    expect(hostsWithSheets).toHaveLength(2);
    const [first, second] = hostsWithSheets.map(
      (add) => add.node!.adoptedStyleSheets![0],
    );
    expect(first.styleId).toBe(second.styleId);
    expect(first.rules).toHaveLength(1);
    expect(second.rules).toHaveLength(0);
  });

  it('does not inline adoptedStyleSheets when captureAdoptedStyleSheets is false', async () => {
    await ctx.page.evaluate(() => {
      return new Promise((resolve) => {
        const host = document.createElement('div');
        host.id = 'adopted-host';
        document.body.appendChild(host);
        host.attachShadow({ mode: 'open' });
        const sheet = new CSSStyleSheet();
        sheet.replaceSync!('span { color: red; }');
        host.shadowRoot!.adoptedStyleSheets = [sheet];

        const { rrweb, emit } = window as unknown as IWindow;
        rrweb.record({ emit, captureAdoptedStyleSheets: false });
        setTimeout(resolve, 50);
      });
    });
    await waitForRAF(ctx.page);

    // Full snapshot must NOT carry adoptedStyleSheets inline on the shadow host
    const fullSnapshot = ctx.events.find(
      (e) => e.type === EventType.FullSnapshot,
    ) as eventWithTime & { data: { node: any } };
    const findNode = (node: any): any => {
      if (node?.attributes?.id === 'adopted-host') return node;
      for (const child of node?.childNodes || []) {
        const found = findNode(child);
        if (found) return found;
      }
      return null;
    };
    expect(
      findNode(fullSnapshot!.data.node)?.adoptedStyleSheets,
    ).toBeUndefined();

    // An incremental AdoptedStyleSheet event with CSS rules must be emitted instead
    const hasIncrementalWithRules = ctx.events.some(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        (e.data as any).source === IncrementalSource.AdoptedStyleSheet &&
        ((e.data as any).styles ?? []).length > 0,
    );
    expect(hasIncrementalWithRules).toBe(true);
  });

  it('captures stylesheets in iframes with `blob:` url', async () => {
    await ctx.page.evaluate(() => {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('src', 'about:blank');
      document.body.appendChild(iframe);

      const linkEl = document.createElement('link');
      linkEl.setAttribute('rel', 'stylesheet');
      linkEl.setAttribute(
        'href',
        URL.createObjectURL(
          new Blob(['body { color: pink; }'], {
            type: 'text/css',
          }),
        ),
      );
      const iframeDoc = iframe.contentDocument!;
      iframeDoc.head.appendChild(linkEl);
    });
    await waitForRAF(ctx.page);
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;

      record({
        inlineStylesheet: true,
        emit: (window as unknown as IWindow).emit,
      });
    });
    await waitForRAF(ctx.page);
    await assertSnapshot(ctx.events);
  });

  it('aggregates mutations', async () => {
    await ctx.page.evaluate(() => {
      return new Promise((resolve) => {
        const { record, freezePage } = (window as unknown as IWindow).rrweb;
        record({
          emit: (window as unknown as IWindow).emit,
        });
        freezePage();
        setTimeout(() => {
          const div = document.createElement('div');
          div.setAttribute('id', 'here-and-gone');
          document.body.appendChild(div);
        }, 0);
        setTimeout(() => {
          const div = document.getElementById('here-and-gone');
          if (div) {
            div.setAttribute('data-test', 'x');
          }
        }, 10);
        setTimeout(() => {
          const div = document.getElementById('here-and-gone');
          if (div) {
            div.parentNode?.removeChild(div as HTMLElement);
          }
        }, 15);
        setTimeout(() => {
          // 'unfreeze' happens upon a user event
          // however, we expect none of the above mutations to produce any effect
          document.body.click();
        }, 20);
        setTimeout(() => {
          resolve(null);
        }, 25);
      });
    });
    await waitForRAF(ctx.page); // wait till events get sent

    const mutationEvents = ctx.events.filter(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.Mutation,
    );
    expect(mutationEvents.length).toEqual(0); // there was no aggregate effect

    await assertSnapshot(ctx.events);
  });

  it('no need for attribute mutations on adds', async () => {
    await ctx.page.evaluate(() => {
      const { record, freezePage } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
      });
      freezePage();
      setTimeout(() => {
        const div = document.createElement('div');
        div.setAttribute('id', 'here');
        div.innerText = 'as-created';
        div.setAttribute('data-test', 'as-created');
        document.body.appendChild(div);
      }, 0);
      setTimeout(() => {
        const div = document.getElementById('here');
        if (div) {
          div.setAttribute('data-test', 'x');
          (div.childNodes[0] as Text).replaceData(0, 'as-created'.length, 'y');
        }
      }, 10);
      setTimeout(() => {
        // 'unfreeze' happens upon a user event
        document.body.click();
      }, 20);
    });
    await ctx.page.waitForTimeout(50); // wait till setTimeout is called
    await waitForRAF(ctx.page); // wait till events get sent

    const mutationEvents = ctx.events.filter(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.Mutation,
    );
    expect(mutationEvents.length).toEqual(1);

    await assertSnapshot(ctx.events);
  });

  describe('maskAttributeFn on nodes added after the full snapshot', () => {
    it.each([
      ['masks', 'mask'],
      ['omits', 'omit'],
    ] as const)(
      '%s sensitive attributes on an added parent and its descendants',
      async (_label, mode) => {
        await ctx.page.evaluate((mode) => {
          const { record } = (window as unknown as IWindow).rrweb;
          record({
            emit: (window as unknown as IWindow).emit,
            maskAttributeFn: (
              key: string,
              value: string,
              element: HTMLElement,
            ) => {
              if (key !== 'title' && key !== 'aria-label') return value;
              if (element.tagName !== 'DIV' && element.tagName !== 'BUTTON') {
                return value;
              }
              return mode === 'omit' ? null : value.replace(/\S/g, '*');
            },
          });

          setTimeout(() => {
            const parent = document.createElement('div');
            parent.setAttribute('title', 'Jane Member');
            parent.setAttribute('data-keep', 'visible');
            const child = document.createElement('button');
            child.setAttribute('aria-label', 'John Member');
            child.setAttribute('data-keep', 'visible-child');
            parent.appendChild(child);
            document.body.appendChild(parent);
          }, 0);
        }, mode);
        await ctx.page.waitForTimeout(50);
        await waitForRAF(ctx.page);

        const mutationEvents = ctx.events.filter(
          (e) =>
            e.type === EventType.IncrementalSnapshot &&
            e.data.source === IncrementalSource.Mutation,
        );
        expect(mutationEvents.length).toBeGreaterThan(0);

        const serialized = JSON.stringify(mutationEvents);
        expect(serialized).not.toContain('Jane');
        expect(serialized).not.toContain('John');
        expect(serialized).toContain('"data-keep":"visible"');
        expect(serialized).toContain('"data-keep":"visible-child"');
        if (mode === 'mask') {
          expect(serialized).toContain('"title":"****');
          expect(serialized).toContain('"aria-label":"****');
        } else {
          expect(serialized).not.toContain('"title"');
          expect(serialized).not.toContain('"aria-label"');
        }
      },
    );
  });

  describe('loading stylesheets', () => {
    let server: Server;
    let serverURL: string;

    beforeAll(async () => {
      server = await startServer();
      serverURL = getServerURL(server);
    });

    beforeEach(async () => {
      ctx.page = await ctx.browser.newPage();
      await ctx.page.goto(`${serverURL}/html/hello-world.html`);
      await ctx.page.evaluate(ctx.code);
      ctx.events = [];
      await ctx.page.exposeFunction('emit', (e: eventWithTime) => {
        if (
          e.type === EventType.DomContentLoaded ||
          e.type === EventType.Load
        ) {
          return;
        }
        ctx.events.push(e);
      });

      ctx.page.on('console', (msg) => console.log('PAGE LOG:', msg.text()));
    });

    afterAll(async () => {
      await server.close();
    });

    it('captures stylesheets that are still loading', async () => {
      ctx.page.evaluate((serverURL) => {
        const { record } = (window as unknown as IWindow).rrweb;

        record({
          inlineStylesheet: true,
          emit: (window as unknown as IWindow).emit,
        });

        const link1 = document.createElement('link');
        link1.setAttribute('rel', 'stylesheet');
        link1.setAttribute('href', `${serverURL}/html/assets/style.css`);
        document.head.appendChild(link1);
      }, serverURL);

      await ctx.page.waitForResponse(`${serverURL}/html/assets/style.css`);
      await waitForRAF(ctx.page);

      await assertSnapshot(ctx.events);
    });

    it('captures stylesheets in iframes that are still loading', async () => {
      ctx.page.evaluate(() => {
        const iframe = document.createElement('iframe');
        iframe.setAttribute('src', `/html/hello-world.html?2`);
        document.body.appendChild(iframe);

        const { record } = (window as unknown as IWindow).rrweb;

        record({
          inlineStylesheet: true,
          emit: (window as unknown as IWindow).emit,
        });
      });

      await ctx.page.waitForResponse(`${serverURL}/html/hello-world.html?2`);

      await waitForRAF(ctx.page);

      ctx.page.evaluate(() => {
        const iframe = document.querySelector('iframe')!;
        const iframeDoc = iframe.contentDocument!;
        const linkEl = document.createElement('link');
        linkEl.setAttribute('rel', 'stylesheet');
        linkEl.setAttribute('href', `/html/assets/style.css`);
        iframeDoc.head.appendChild(linkEl);
      });

      await ctx.page.waitForResponse(`${serverURL}/html/assets/style.css`);

      await waitForRAF(ctx.page);

      await assertSnapshot(ctx.events);
    });
  });

  it('captures CORS stylesheets that are still loading', async () => {
    const corsStylesheetURL =
      'https://cdn.jsdelivr.net/npm/pure@2.85.0/index.css';

    // do not `await` the following function, otherwise `waitForResponse` _might_ not be called
    void ctx.page.evaluate((corsStylesheetURL) => {
      const { record } = (window as unknown as IWindow).rrweb;

      record({
        inlineStylesheet: true,
        emit: (window as unknown as IWindow).emit,
      });

      const link1 = document.createElement('link');
      link1.setAttribute('rel', 'stylesheet');
      link1.setAttribute('href', corsStylesheetURL);
      document.head.appendChild(link1);
    }, corsStylesheetURL);

    await ctx.page.waitForResponse(corsStylesheetURL); // wait for stylesheet to be loaded
    await waitForRAF(ctx.page); // wait for rrweb to emit events

    await assertSnapshot(ctx.events);
  });

  it('captures adopted stylesheets in shadow doms and iframe', async () => {
    await ctx.page.evaluate(() => {
      return new Promise((resolve) => {
        document.body.innerHTML = `
        <div>div in outermost document</div>
        <div id="shadow-host1"></div>
        <div id="shadow-host2"></div>
        <iframe></iframe>
      `;

        const sheet = new CSSStyleSheet();
        sheet.replaceSync!(
          'div { color: yellow; } h2 { color: orange; } h3 { font-size: larger;}',
        );
        // Add stylesheet to a document.

        document.adoptedStyleSheets = [sheet];

        // Add stylesheet to a shadow host.
        const host = document.querySelector('#shadow-host1');
        const shadow = host!.attachShadow({ mode: 'open' });
        shadow.innerHTML =
          '<div>div in shadow dom 1</div><span>span in shadow dom 1</span>';
        const sheet2 = new CSSStyleSheet();

        sheet2.replaceSync!('span { color: red; }');

        shadow.adoptedStyleSheets = [sheet, sheet2];

        // Add stylesheet to an IFrame document.
        const iframe = document.querySelector('iframe');
        const sheet3 = new (
          iframe!.contentWindow! as IWindow & typeof globalThis
        ).CSSStyleSheet();
        sheet3.replaceSync!('h1 { color: blue; }');

        iframe!.contentDocument!.adoptedStyleSheets = [sheet3];

        const ele = iframe!.contentDocument!.createElement('h1');
        ele.innerText = 'h1 in iframe';
        iframe!.contentDocument!.body.appendChild(ele);

        (window as unknown as IWindow).rrweb.record({
          emit: (window.top as unknown as IWindow).emit,
        });

        // Make incremental changes to shadow dom.
        setTimeout(() => {
          const host = document.querySelector('#shadow-host2');
          const shadow = host!.attachShadow({ mode: 'open' });
          shadow.innerHTML =
            '<div>div in shadow dom 2</div><span>span in shadow dom 2</span>';
          const sheet4 = new CSSStyleSheet();
          sheet4.replaceSync!('span { color: green; }');
          shadow.adoptedStyleSheets = [sheet, sheet4];

          document.adoptedStyleSheets = [sheet4, sheet, sheet2];

          const sheet5 = new (
            iframe!.contentWindow! as IWindow & typeof globalThis
          ).CSSStyleSheet();
          sheet5.replaceSync!('h2 { color: purple; }');
          iframe!.contentDocument!.adoptedStyleSheets = [sheet5, sheet3];
        }, 10);

        setTimeout(() => {
          resolve(null);
        }, 20);
      });
    });
    await waitForRAF(ctx.page); // wait till events get sent

    await assertSnapshot(ctx.events);
  });
});

describe('record iframes', function (this: ISuite) {
  vi.setConfig({ testTimeout: 10_000 });

  const ctx: ISuite = setup.call(
    this,
    `
      <!DOCTYPE html>
      <html>
        <body>
          <iframe srcdoc="<button>Mysterious Button</button>" />
        </body>
      </html>
    `,
  );

  it('captures iframe content in correct order', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (window as unknown as IWindow).emit,
      });
    });
    await waitForRAF(ctx.page);
    // console.log(JSON.stringify(ctx.events));

    expect(ctx.events.length).toEqual(3);
    const eventTypes = ctx.events
      .filter(
        (e) =>
          e.type === EventType.IncrementalSnapshot ||
          e.type === EventType.FullSnapshot,
      )
      .map((e) => e.type);
    expect(eventTypes).toEqual([
      EventType.FullSnapshot,
      EventType.IncrementalSnapshot,
    ]);
  });

  it('captures stylesheet mutations in iframes', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        // need to reference window.top for when we are in an iframe!
        emit: (window.top as unknown as IWindow).emit,
      });

      const iframe = document.querySelector('iframe');
      // outer timeout is needed to wait for initStyleSheetObserver on iframe to be set up
      setTimeout(() => {
        const idoc = (iframe as HTMLIFrameElement).contentDocument!;
        const styleElement = idoc.createElement('style');

        idoc.head.appendChild(styleElement);

        const styleSheet = <CSSStyleSheet>styleElement.sheet;
        styleSheet.insertRule('@media {}');
        const atMediaRule = styleSheet.cssRules[0] as CSSMediaRule;
        const atRuleIdx0 = atMediaRule.insertRule(
          'body { background: #000; }',
          0,
        );
        const ruleIdx0 = styleSheet.insertRule('body { background: #000; }'); // inserted before above
        // pre-serialization insert/delete above should be ignored
        setTimeout(() => {
          styleSheet.insertRule('body { color: #fff; }');
          atMediaRule.insertRule('body { color: #ccc; }', 0);
        }, 0);
        setTimeout(() => {
          styleSheet.deleteRule(ruleIdx0);
          (styleSheet.cssRules[0] as CSSStyleRule).style.setProperty(
            'color',
            'green',
          );
        }, 5);
        setTimeout(() => {
          atMediaRule.deleteRule(atRuleIdx0);
        }, 10);
      }, 10);
    });
    await ctx.page.waitForTimeout(50); // wait till setTimeout is called
    await waitForRAF(ctx.page); // wait till events get sent
    const styleRelatedEvents = ctx.events.filter(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        (e.data.source === IncrementalSource.StyleSheetRule ||
          e.data.source === IncrementalSource.StyleDeclaration),
    );
    const addRuleCount = styleRelatedEvents.filter((e) =>
      Boolean((e.data as styleSheetRuleData).adds),
    ).length;
    const removeRuleCount = styleRelatedEvents.filter((e) =>
      Boolean((e.data as styleSheetRuleData).removes),
    ).length;
    expect(styleRelatedEvents.length).toEqual(5);
    expect(addRuleCount).toEqual(2);
    expect(removeRuleCount).toEqual(2);
    await assertSnapshot(ctx.events);
  });

  it('does not serialize or observe an iframe blocked by class', async () => {
    const events = await ctx.page.evaluate(async () => {
      const recorded: eventWithTime[] = [];
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (event) => {
          recorded.push(event);
        },
      });

      const blocked = document.createElement('iframe');
      blocked.className = 'rr-block';
      blocked.setAttribute('sandbox', 'allow-same-origin');
      const loaded = new Promise<void>((resolve) => {
        blocked.addEventListener('load', () => resolve());
      });
      blocked.srcdoc = '<p>Email body</p>';
      document.body.append(blocked);
      await loaded;

      const doc = blocked.contentDocument!;
      const leaked = doc.createElement('p');
      leaked.textContent = 'late mutation';
      doc.body.append(leaked);
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      return recorded;
    });

    const serialized = JSON.stringify(events);
    expect(serialized).toContain('Mysterious Button');
    expect(serialized).not.toContain('Email body');
    expect(serialized).not.toContain('late mutation');
    expect(
      events.filter(
        (event) =>
          event.type === EventType.IncrementalSnapshot &&
          event.data.source === IncrementalSource.Mutation &&
          'isAttachIframe' in event.data &&
          event.data.isAttachIframe === true,
      ),
    ).toHaveLength(1);
  });

  it('does not serialize or observe iframes blocked by selector', async () => {
    const events = await ctx.page.evaluate(async () => {
      const recorded: eventWithTime[] = [];
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        emit: (event) => {
          recorded.push(event);
        },
        blockSelector: 'iframe[srcdoc]',
      });

      const blocked = document.createElement('iframe');
      blocked.setAttribute('sandbox', 'allow-same-origin');
      const loaded = new Promise<void>((resolve) => {
        blocked.addEventListener('load', () => resolve());
      });
      blocked.srcdoc = '<p>Email body</p>';
      document.body.append(blocked);
      await loaded;

      document.querySelectorAll('iframe').forEach((node) => {
        const doc = (node as HTMLIFrameElement).contentDocument;
        if (!doc?.body) return;
        const leaked = doc.createElement('p');
        leaked.textContent = 'late mutation';
        doc.body.append(leaked);
      });
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      return recorded;
    });

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('Mysterious Button');
    expect(serialized).not.toContain('Email body');
    expect(serialized).not.toContain('late mutation');
    expect(
      events.filter(
        (event) =>
          event.type === EventType.IncrementalSnapshot &&
          event.data.source === IncrementalSource.Mutation &&
          'isAttachIframe' in event.data &&
          event.data.isAttachIframe === true,
      ),
    ).toHaveLength(0);
  });
});
