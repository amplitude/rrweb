/**
 * @vitest-environment jsdom
 */
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import snapshot, {
  _isBlockedElement,
  serializeNodeWithId,
} from '../src/snapshot';
import {
  elementNode,
  MaskAttributeFn,
  serializedNodeWithId,
} from '../src/types';
import { Mirror, absolutifyURLs } from '../src/utils';

const serializeNode = (
  node: Node,
  applyBackgroundColorToBlockedElements: boolean = false,
): serializedNodeWithId | null => {
  return serializeNodeWithId(node, {
    doc: document,
    mirror: new Mirror(),
    blockClass: 'blockblock',
    blockSelector: null,
    maskTextClass: 'maskmask',
    maskTextSelector: null,
    skipChild: false,
    inlineStylesheet: true,
    maskTextFn: undefined,
    maskInputFn: undefined,
    slimDOMOptions: {},
    applyBackgroundColorToBlockedElements,
  });
};

describe('absolute url to stylesheet', () => {
  const href = 'http://localhost/css/style.css';

  it('can handle relative path', () => {
    expect(absolutifyURLs('url(a.jpg)', href)).toEqual(
      `url(http://localhost/css/a.jpg)`,
    );
  });

  it('can handle same level path', () => {
    expect(absolutifyURLs('url("./a.jpg")', href)).toEqual(
      `url("http://localhost/css/a.jpg")`,
    );
  });

  it('can handle parent level path', () => {
    expect(absolutifyURLs('url("../a.jpg")', href)).toEqual(
      `url("http://localhost/a.jpg")`,
    );
  });

  it('can handle absolute path', () => {
    expect(absolutifyURLs('url("/a.jpg")', href)).toEqual(
      `url("http://localhost/a.jpg")`,
    );
  });

  it('can handle external path', () => {
    expect(absolutifyURLs('url("http://localhost/a.jpg")', href)).toEqual(
      `url("http://localhost/a.jpg")`,
    );
  });

  it('can handle single quote path', () => {
    expect(absolutifyURLs(`url('./a.jpg')`, href)).toEqual(
      `url('http://localhost/css/a.jpg')`,
    );
  });

  it('can handle no quote path', () => {
    expect(absolutifyURLs('url(./a.jpg)', href)).toEqual(
      `url(http://localhost/css/a.jpg)`,
    );
  });

  it('can handle multiple no quote paths', () => {
    expect(
      absolutifyURLs(
        'background-image: url(images/b.jpg);background: #aabbcc url(images/a.jpg) 50% 50% repeat;',
        href,
      ),
    ).toEqual(
      `background-image: url(http://localhost/css/images/b.jpg);` +
        `background: #aabbcc url(http://localhost/css/images/a.jpg) 50% 50% repeat;`,
    );
  });

  it('can handle data url image', () => {
    expect(absolutifyURLs('url(data:image/gif;base64,ABC)', href)).toEqual(
      'url(data:image/gif;base64,ABC)',
    );
    expect(
      absolutifyURLs(
        'url(data:application/font-woff;base64,d09GMgABAAAAAAm)',
        href,
      ),
    ).toEqual('url(data:application/font-woff;base64,d09GMgABAAAAAAm)');
  });

  it('preserves quotes around inline svgs with spaces', () => {
    expect(
      absolutifyURLs(
        "url(\"data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'%3E%3Cpath fill='%2328a745' d='M3'/%3E%3C/svg%3E\")",
        href,
      ),
    ).toEqual(
      "url(\"data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'%3E%3Cpath fill='%2328a745' d='M3'/%3E%3C/svg%3E\")",
    );
    expect(
      absolutifyURLs(
        'url(\'data:image/svg+xml;utf8,<svg width="28" height="32" viewBox="0 0 28 32" xmlns="http://www.w3.org/2000/svg"><path d="M27 14C28" fill="white"/></svg>\')',
        href,
      ),
    ).toEqual(
      'url(\'data:image/svg+xml;utf8,<svg width="28" height="32" viewBox="0 0 28 32" xmlns="http://www.w3.org/2000/svg"><path d="M27 14C28" fill="white"/></svg>\')',
    );
    expect(
      absolutifyURLs(
        'url("data:image/svg+xml;utf8,<svg width="28" height="32" viewBox="0 0 28 32" xmlns="http://www.w3.org/2000/svg"><path d="M27 14C28" fill="white"/></svg>")',
        href,
      ),
    ).toEqual(
      'url("data:image/svg+xml;utf8,<svg width="28" height="32" viewBox="0 0 28 32" xmlns="http://www.w3.org/2000/svg"><path d="M27 14C28" fill="white"/></svg>")',
    );
  });
  it('can handle empty path', () => {
    expect(absolutifyURLs(`url('')`, href)).toEqual(`url('')`);
  });
});

describe('isBlockedElement()', () => {
  const subject = (html: string, opt: any = {}) =>
    _isBlockedElement(render(html), 'rr-block', opt.blockSelector);

  const render = (html: string): HTMLElement =>
    JSDOM.fragment(html).querySelector('div')!;

  it('can handle empty elements', () => {
    expect(subject('<div />')).toEqual(false);
  });

  it('blocks prohibited className', () => {
    expect(subject('<div class="foo rr-block bar" />')).toEqual(true);
  });

  it('does not block random data selector', () => {
    expect(subject('<div data-rr-block />')).toEqual(false);
  });

  it('blocks blocked selector', () => {
    expect(
      subject('<div data-rr-block />', { blockSelector: '[data-rr-block]' }),
    ).toEqual(true);
  });

  it.each([
    {
      description: 'adds',
      applyBackgroundColorToBlockedElements: true,
      expectedAttributes: { rr_background_color: 'lightgrey' },
    },
    {
      description: 'does not add',
      applyBackgroundColorToBlockedElements: false,
      expectedAttributes: {},
    },
  ])(
    '$description background color attribute when element is blocked and applyBackgroundColorToBlockedElements is $applyBackground',
    ({ applyBackgroundColorToBlockedElements, expectedAttributes }) => {
      // Arrange
      // NOTE: `blockblock` is the blockClass configured in the serializeNode helper above
      const html = '<div class="blockblock">Blocked content</div>';
      const el = render(html);

      // Act
      const serialized = serializeNode(
        el,
        applyBackgroundColorToBlockedElements,
      );

      // Assert
      expect(serialized.attributes).toEqual({
        rr_width: '0px',
        rr_height: '0px',
        class: 'blockblock',
        ...expectedAttributes,
      });
    },
  );

  it.each([
    {
      description: 'should add',
      applyBackgroundColorToBlockedElements: true,
      expectedAttributes: { rr_background_color: 'lightgrey' },
    },
    {
      description: 'should not add',
      applyBackgroundColorToBlockedElements: false,
      expectedAttributes: {},
    },
  ])(
    '$description background color to blocked nested elements when applyBackgroundColorToBlockedElements is $applyBackground',
    ({ applyBackgroundColorToBlockedElements, expectedAttributes }) => {
      // Arrange
      // NOTE: `blockblock` is the blockClass configured in the serializeNode helper above
      const html =
        '<div>Allowed Content with <span class="blockblock">Blocked content</span></div>';
      const el = render(html);

      // Act
      const serialized = serializeNode(
        el,
        applyBackgroundColorToBlockedElements,
      );

      // Find the span child node
      const spanNode = serialized.childNodes.find(
        (node) => node.type === 2 && node.tagName === 'span',
      ) as elementNode;

      // Assert
      expect(spanNode.attributes).toEqual({
        class: 'blockblock',
        rr_width: '0px',
        rr_height: '0px',
        ...expectedAttributes,
      });
    },
  );
});

describe('style elements', () => {
  const render = (html: string): HTMLStyleElement => {
    document.write(html);
    return document.querySelector('style')!;
  };

  it('should serialize all rules of stylesheet when the sheet has a single child node', () => {
    const styleEl = render(`<style>body { color: red; }</style>`);
    styleEl.sheet?.insertRule('section { color: blue; }');
    expect(serializeNode(styleEl)).toMatchObject({
      rootId: undefined,
      attributes: {
        _cssText: 'section {color: blue;}body {color: red;}',
      },
      type: 2,
    });
  });

  it('should serialize all rules on stylesheets with mix of insertion type', () => {
    const styleEl = render(`<style>body { color: red; }</style>`);
    styleEl.sheet?.insertRule('section.lost { color: unseeable; }'); // browser throws this away after append
    styleEl.append(document.createTextNode('section { color: blue; }'));
    styleEl.sheet?.insertRule('section.working { color: pink; }');
    expect(serializeNode(styleEl)).toMatchObject({
      rootId: undefined,
      attributes: {
        _cssText:
          'section.working {color: pink;}body {color: red;}/* rr_split */section {color: blue;}',
      },
      type: 2,
    });
  });
});

describe('scrollTop/scrollLeft', () => {
  const render = (html: string): HTMLDivElement => {
    document.write(html);
    return document.querySelector('div')!;
  };

  it('should serialize scroll positions', () => {
    const el = render(`<div stylel='overflow: auto; width: 1px; height: 1px;'>
      Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.
    </div>`);
    el.scrollTop = 10;
    el.scrollLeft = 20;
    expect(serializeNode(el)).toMatchObject({
      attributes: {
        rr_scrollTop: 10,
        rr_scrollLeft: 20,
      },
    });
  });
});

describe('form', () => {
  const render = (html: string): HTMLTextAreaElement => {
    document.write(html);
    return document.querySelector('textarea')!;
  };

  it.each(['text', 'password', 'email'])(
    'uses the current value of a %s input',
    (type) => {
      const doc = document.implementation.createHTMLDocument();
      const input = doc.createElement('input');
      input.type = type;
      input.defaultValue = 'initial';
      doc.body.append(input);
      const mirror = new Mirror();

      input.value = 'next';
      snapshot(doc, { mirror, maskAllInputs: true });
      expect(mirror.getMeta(input)).toMatchObject({
        attributes: { value: '****' },
      });

      input.value = '';
      snapshot(doc, { mirror, maskAllInputs: true });
      expect(mirror.getMeta(input)).not.toHaveProperty('attributes.value');
    },
  );

  it.each([
    '<textarea>example</textarea>',
    '<textarea value="initial">example</textarea>',
  ])('records an empty textarea without child nodes: %s', (markup) => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = markup;
    const textarea = doc.querySelector('textarea')!;
    textarea.value = '';
    const mirror = new Mirror();
    snapshot(doc, { mirror, maskAllInputs: { textarea: true } });
    const node = mirror.getMeta(textarea);
    expect(node).not.toHaveProperty('attributes.value');
    expect(node).toMatchObject({ childNodes: [] });
  });

  it.each(['radio', 'checkbox', 'submit', 'button'])(
    'keeps the %s input value',
    (type) => {
      const input = document.createElement('input');
      input.type = type;
      input.value = 'option';
      expect(serializeNode(input)).toMatchObject({
        attributes: { value: 'option' },
      });
    },
  );

  it('distinguishes blank and default reset labels', () => {
    const input = document.createElement('input');
    input.type = 'reset';
    expect(serializeNode(input)).not.toHaveProperty('attributes.value');
    input.value = '';
    expect(serializeNode(input)).toHaveProperty('attributes.value', '');
  });

  it('should record textarea values once', () => {
    const el = render(`<textarea>Lorem ipsum</textarea>`);
    const sel = serializeNode(el) as elementNode;

    // we serialize according to where the DOM stores the value, not how
    // the HTML stores it (this is so that maskInputValue can work over
    // inputs/textareas/selects in a uniform way)
    expect(sel).toMatchObject({
      attributes: {
        value: 'Lorem ipsum',
      },
    });
    expect(sel?.childNodes).toEqual([]); // shouldn't be stored in childNodes while in transit
  });
});

describe('maskAttributeFn', () => {
  const serializeWithMaskAttr = (
    node: Node,
    maskAttributeFn: MaskAttributeFn,
  ): serializedNodeWithId | null => {
    return serializeNodeWithId(node, {
      doc: document,
      mirror: new Mirror(),
      blockClass: 'blockblock',
      blockSelector: null,
      maskTextClass: 'maskmask',
      maskTextSelector: null,
      skipChild: false,
      inlineStylesheet: true,
      maskTextFn: undefined,
      maskInputFn: undefined,
      maskAttributeFn,
      slimDOMOptions: {},
    });
  };

  const render = (html: string): HTMLElement =>
    JSDOM.fragment(html).querySelector('div')!;

  it('should mask attribute values', () => {
    const el = render('<div data-secret="sensitive" class="visible"></div>');
    const serialized = serializeWithMaskAttr(el, (key, _value, _element) => {
      if (key === 'data-secret') return '***';
      return _value;
    }) as elementNode;
    expect(serialized.attributes['data-secret']).toEqual('***');
    expect(serialized.attributes['class']).toEqual('visible');
  });

  it('should omit attributes when returning null', () => {
    const el = render('<div data-secret="sensitive" class="visible"></div>');
    const serialized = serializeWithMaskAttr(el, (key, value, _element) => {
      if (key === 'data-secret') return null;
      return value;
    }) as elementNode;
    expect(serialized.attributes).not.toHaveProperty('data-secret');
    expect(serialized.attributes['class']).toEqual('visible');
  });

  it('should receive the element reference', () => {
    const el = render('<div id="myel" data-x="val"></div>');
    const elements: HTMLElement[] = [];
    serializeWithMaskAttr(el, (key, value, element) => {
      elements.push(element);
      return value;
    });
    expect(elements.length).toBeGreaterThan(0);
    expect(elements[0].id).toEqual('myel');
  });
});

describe('inline images', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const serializeImage = async (
    loaded: boolean,
    blocking?: 'class' | 'selector',
  ) => {
    // Each snapshot module caches its canvas and rendering context.
    vi.resetModules();
    const { default: snapshot } = await import('../src/snapshot');
    const doc = document.implementation.createHTMLDocument();
    const image = doc.createElement('img');
    image.src = 'https://example.com/image.png';
    if (blocking === 'class') image.className = 'rr-block';
    if (blocking === 'selector') image.setAttribute('data-rr-block', '');
    const setLoaded = (complete: boolean) =>
      Object.defineProperties(image, {
        complete: { configurable: true, value: complete },
        naturalWidth: { configurable: true, value: complete ? 16 : 0 },
        naturalHeight: { configurable: true, value: complete ? 9 : 0 },
      });
    setLoaded(loaded);
    doc.body.append(image);

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/png;base64,image',
    );
    const addEventListener = vi.spyOn(image, 'addEventListener');
    const mirror = new Mirror();
    snapshot(doc, {
      mirror,
      inlineImages: true,
      blockSelector: '[data-rr-block]',
    });
    const node = mirror.getMeta(image) as elementNode;
    const load = () => {
      setLoaded(true);
      image.dispatchEvent(new Event('load'));
    };
    return { image, node, drawImage, addEventListener, load };
  };

  it.each([
    { blocking: 'class', loaded: true },
    { blocking: 'class', loaded: false },
    { blocking: 'selector', loaded: true },
    { blocking: 'selector', loaded: false },
  ] as const)(
    'keeps the $blocking placeholder (loaded: $loaded)',
    async ({ blocking, loaded }) => {
      const { image, node, drawImage, addEventListener, load } =
        await serializeImage(loaded, blocking);
      expect(node.attributes).not.toHaveProperty('rr_dataURL');
      load();
      expect(node.attributes).toEqual({
        class: blocking === 'class' ? 'rr-block' : undefined,
        rr_width: '0px',
        rr_height: '0px',
      });
      expect(image.hasAttribute('crossorigin')).toBe(false);
      expect(drawImage).not.toHaveBeenCalled();
      expect(addEventListener).not.toHaveBeenCalledWith(
        'load',
        expect.any(Function),
      );
    },
  );

  it.each([true, false])(
    'inlines an unblocked image (loaded: %s)',
    async (loaded) => {
      const { image, node, drawImage, load } = await serializeImage(loaded);
      if (!loaded) {
        expect(drawImage).not.toHaveBeenCalled();
        load();
      }
      expect(drawImage).toHaveBeenCalledWith(image, 0, 0);
      expect(node.attributes.rr_dataURL).toBe('data:image/png;base64,image');
    },
  );
});

describe('blocked iframes', () => {
  const serializeIframe = (
    iframe: HTMLIFrameElement,
    options: {
      blockClass?: string;
      blockSelector?: string | null;
    } = {},
  ) => {
    const onIframeLoad = vi.fn();
    const serialized = serializeNodeWithId(iframe, {
      doc: document,
      mirror: new Mirror(),
      blockClass: options.blockClass ?? 'blockblock',
      blockSelector: options.blockSelector ?? null,
      maskTextClass: 'maskmask',
      maskTextSelector: null,
      skipChild: false,
      inlineStylesheet: true,
      maskTextFn: undefined,
      maskInputFn: undefined,
      slimDOMOptions: {},
      onIframeLoad,
    });
    return { serialized, onIframeLoad };
  };

  const appendIframe = (attributes: {
    className?: string;
    srcdoc?: string;
  }): HTMLIFrameElement => {
    const iframe = document.createElement('iframe');
    if (attributes.className) iframe.className = attributes.className;
    if (attributes.srcdoc !== undefined) iframe.srcdoc = attributes.srcdoc;
    document.body.appendChild(iframe);
    if (iframe.contentDocument?.body) {
      iframe.contentDocument.body.innerHTML = '<p>Email body</p>';
    }
    return iframe;
  };

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('does not load the document of an iframe blocked by class', async () => {
    const iframe = appendIframe({ className: 'blockblock' });
    const { serialized, onIframeLoad } = serializeIframe(iframe);

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(onIframeLoad).not.toHaveBeenCalled();
    expect(serialized).toMatchObject({
      type: 2,
      tagName: 'iframe',
      childNodes: [],
      attributes: {
        class: 'blockblock',
        rr_width: '0px',
        rr_height: '0px',
      },
    });
    expect(JSON.stringify(serialized)).not.toContain('Email body');
  });

  it('does not load the document of an iframe blocked by selector', async () => {
    const iframe = appendIframe({ srcdoc: '<p>Email body</p>' });
    const { serialized, onIframeLoad } = serializeIframe(iframe, {
      blockSelector: 'iframe[srcdoc]',
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(onIframeLoad).not.toHaveBeenCalled();
    expect((serialized as elementNode).childNodes).toEqual([]);
    expect(JSON.stringify(serialized)).not.toContain('Email body');
    expect((serialized as elementNode).attributes).not.toHaveProperty('srcdoc');
  });

  it('still loads the document of an unblocked iframe', async () => {
    const iframe = appendIframe({});
    expect(iframe.contentDocument).toBeTruthy();

    const { onIframeLoad } = serializeIframe(iframe);

    await vi.waitFor(() => {
      expect(onIframeLoad).toHaveBeenCalledTimes(1);
    });
    const serializedDocument = onIframeLoad.mock.calls[0][1];
    expect(JSON.stringify(serializedDocument)).toContain('Email body');
  });
});

describe('jsdom snapshot', () => {
  const render = (html: string): Document => {
    document.write(html);
    return document;
  };

  it("doesn't rely on global browser objects", () => {
    // this test is incomplete in terms of coverage,
    // but the idea being that we are checking that all features use the
    // passed-in `doc` object rather than the global `document`
    // (which is only present in browsers)
    // in any case, supporting jsdom is not a primary goal

    const doc = render(`<!DOCTYPE html><p>Hello world</p><canvas></canvas>`);
    const sn = snapshot(doc, {
      // JSDOM Error: Not implemented: HTMLCanvasElement.prototype.toDataURL (without installing the canvas npm package)
      //recordCanvas: true,
    });
    expect(sn).toMatchObject({
      type: 0,
    });
  });
});
