import type { Mirror } from '@amplitude/rrweb-snapshot';
import { isNativeShadowDom } from '@amplitude/rrweb-snapshot';
import type {
  SamplingStrategy,
  mutationCallBack,
  scrollCallback,
} from '@amplitude/rrweb-types';
import type { MutationBufferParam } from '../types';
import { inDom, isBlocked, patch } from '../utils';
import {
  initAdoptedStyleSheetObserver,
  initMutationObserver,
  initScrollObserver,
} from './observer';
import dom from '@amplitude/rrweb-utils';

type BypassOptions = Omit<
  MutationBufferParam,
  'doc' | 'mutationCb' | 'mirror' | 'shadowDomManager'
> & {
  sampling: SamplingStrategy;
};

export class ShadowDomManager {
  private shadowDoms = new WeakMap<ShadowRoot, 'observing' | 'needsStyles'>();
  // Keep only mirror IDs, never references to blocked trees.
  private pendingHosts = new Set<number>();
  private mutationCb: mutationCallBack;
  private scrollCb: scrollCallback;
  private bypassOptions: BypassOptions;
  private mirror: Mirror;
  private restoreHandlers: (() => void)[] = [];

  constructor(options: {
    mutationCb: mutationCallBack;
    scrollCb: scrollCallback;
    bypassOptions: BypassOptions;
    mirror: Mirror;
  }) {
    this.mutationCb = options.mutationCb;
    this.scrollCb = options.scrollCb;
    this.bypassOptions = options.bypassOptions;
    this.mirror = options.mirror;

    this.init();
  }

  public init() {
    this.reset();
    // Patch 'attachShadow' to observe newly added shadow doms.
    this.patchAttachShadow(Element, document);
  }

  /** Shared by full snapshots, added hosts and late attachShadow calls. */
  public observeShadowRoot(host: Node, doc: Document) {
    const shadowRoot = dom.shadowRoot(host);
    if (!shadowRoot || !isNativeShadowDom(shadowRoot)) return;
    const state = this.shadowDoms.get(shadowRoot);
    if (state === 'observing') return;
    const { blockClass, blockSelector } = this.bypassOptions;
    if (isBlocked(host, blockClass, blockSelector, true)) {
      this.deferHost(host);
      return;
    }
    const resumed = this.pendingHosts.delete(this.mirror.getId(host));
    this.shadowDoms.set(shadowRoot, 'observing');
    if (!state) this.addShadowRoot(shadowRoot, doc);
    if (resumed || state === 'needsStyles') {
      // Subscribe to future changes only; don't backfill the blocked interval.
      this.observeStyles(shadowRoot);
      return;
    }

    // Wait for the snapshot or host addition before emitting initial styles.
    const timer = setTimeout(() => {
      if (isBlocked(host, blockClass, blockSelector, true)) {
        this.shadowDoms.set(shadowRoot, 'needsStyles');
        this.deferHost(host);
        return;
      }
      if (shadowRoot.adoptedStyleSheets?.length)
        this.bypassOptions.stylesheetManager.adoptStyleSheets(
          shadowRoot.adoptedStyleSheets,
          this.mirror.getId(host),
        );
      this.observeStyles(shadowRoot);
    }, 0);
    this.restoreHandlers.push(() => clearTimeout(timer));
  }

  private deferHost(host: Node) {
    const id = this.mirror.getId(host);
    // Unserialized hosts will be checked when they enter the mirror.
    if (id >= 0) this.pendingHosts.add(id);
  }

  public retryPendingHosts(mutations: MutationRecord[]) {
    if (!this.pendingHosts.size) return;
    const { blockSelector } = this.bypassOptions;
    if (
      !mutations.some(
        (m) =>
          m.type === 'childList' ||
          (m.type === 'attributes' &&
            (blockSelector || m.attributeName === 'class')),
      )
    )
      return;
    for (const id of this.pendingHosts) {
      const host = this.mirror.getNode(id);
      if (!host?.ownerDocument || !inDom(host)) {
        this.pendingHosts.delete(id);
        continue;
      }
      this.observeShadowRoot(host, host.ownerDocument);
    }
  }

  private addShadowRoot(shadowRoot: ShadowRoot, doc: Document) {
    const observer = initMutationObserver(
      {
        ...this.bypassOptions,
        doc,
        mutationCb: this.mutationCb,
        mirror: this.mirror,
        shadowDomManager: this,
      },
      shadowRoot,
    );
    this.restoreHandlers.push(() => observer.disconnect());
    this.restoreHandlers.push(
      initScrollObserver({
        ...this.bypassOptions,
        scrollCb: this.scrollCb,
        // https://gist.github.com/praveenpuglia/0832da687ed5a5d7a0907046c9ef1813
        // scroll is not allowed to pass the boundary, so we need to listen the shadow document
        doc: shadowRoot as unknown as Document,
        mirror: this.mirror,
      }),
    );
  }

  private observeStyles(shadowRoot: ShadowRoot) {
    const { blockClass, blockSelector, stylesheetManager } = this.bypassOptions;
    this.restoreHandlers.push(
      initAdoptedStyleSheetObserver(
        { mirror: this.mirror, stylesheetManager, blockClass, blockSelector },
        shadowRoot,
      ),
    );
  }

  /**
   * Monkey patch 'attachShadow' of an IFrameElement to observe newly added shadow doms.
   */
  public observeAttachShadow(iframeElement: HTMLIFrameElement) {
    if (!iframeElement.contentWindow || !iframeElement.contentDocument) return;

    this.patchAttachShadow(
      (
        iframeElement.contentWindow as Window & {
          Element: { prototype: Element };
        }
      ).Element,
      iframeElement.contentDocument,
    );
  }

  /**
   * Patch 'attachShadow' to observe newly added shadow doms.
   */
  private patchAttachShadow(
    element: {
      prototype: Element;
    },
    doc: Document,
  ) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const manager = this;
    this.restoreHandlers.push(
      patch(
        element.prototype,
        'attachShadow',
        function (original: (init: ShadowRootInit) => ShadowRoot) {
          return function (this: Element, option: ShadowRootInit) {
            const sRoot = original.call(this, option);
            // For the shadow dom elements in the document, monitor their dom mutations.
            // For shadow dom elements that aren't in the document yet,
            // we start monitoring them once their shadow dom host is appended to the document.
            if (inDom(this)) manager.observeShadowRoot(this, doc);
            return sRoot;
          };
        },
      ),
    );
  }

  public reset() {
    this.restoreHandlers.forEach((handler) => {
      try {
        handler();
      } catch (e) {
        //
      }
    });
    this.restoreHandlers = [];
    this.pendingHosts.clear();
    this.shadowDoms = new WeakMap();
  }
}
