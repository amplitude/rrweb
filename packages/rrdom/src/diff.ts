import {
  isBlockedReplayAttribute,
  type Mirror as NodeMirror,
} from '@amplitude/rrweb-snapshot';
import { NodeType as NodeType_2 } from '@amplitude/rrweb-types';
import type {
  canvasEventWithTime,
  canvasMutationData,
  elementNode,
  inputData,
  scrollData,
  styleDeclarationData,
  styleSheetRuleData,
} from '@amplitude/rrweb-types';
import type {
  Mirror,
  RRCanvasElement,
  RRDocument,
  RRElement,
  RRIFrameElement,
  RRMediaElement,
  RRStyleElement,
  RRDialogElement,
} from '.';
import type {
  IRRCDATASection,
  IRRComment,
  IRRDocumentType,
  IRRElement,
  IRRNode,
  IRRText,
} from './document';

const NAMESPACES: Record<string, string> = {
  svg: 'http://www.w3.org/2000/svg',
  'xlink:href': 'http://www.w3.org/1999/xlink',
  xmlns: 'http://www.w3.org/2000/xmlns/',
};

// camel case svg element tag names
const SVGTagMap: Record<string, string> = {
  altglyph: 'altGlyph',
  altglyphdef: 'altGlyphDef',
  altglyphitem: 'altGlyphItem',
  animatecolor: 'animateColor',
  animatemotion: 'animateMotion',
  animatetransform: 'animateTransform',
  clippath: 'clipPath',
  feblend: 'feBlend',
  fecolormatrix: 'feColorMatrix',
  fecomponenttransfer: 'feComponentTransfer',
  fecomposite: 'feComposite',
  feconvolvematrix: 'feConvolveMatrix',
  fediffuselighting: 'feDiffuseLighting',
  fedisplacementmap: 'feDisplacementMap',
  fedistantlight: 'feDistantLight',
  fedropshadow: 'feDropShadow',
  feflood: 'feFlood',
  fefunca: 'feFuncA',
  fefuncb: 'feFuncB',
  fefuncg: 'feFuncG',
  fefuncr: 'feFuncR',
  fegaussianblur: 'feGaussianBlur',
  feimage: 'feImage',
  femerge: 'feMerge',
  femergenode: 'feMergeNode',
  femorphology: 'feMorphology',
  feoffset: 'feOffset',
  fepointlight: 'fePointLight',
  fespecularlighting: 'feSpecularLighting',
  fespotlight: 'feSpotLight',
  fetile: 'feTile',
  feturbulence: 'feTurbulence',
  foreignobject: 'foreignObject',
  glyphref: 'glyphRef',
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
};

export type ReplayerHandler = {
  mirror: NodeMirror;
  applyCanvas: (
    canvasEvent: canvasEventWithTime,
    canvasMutationData: canvasMutationData,
    target: HTMLCanvasElement,
  ) => void;
  applyInput: (data: inputData) => void;
  applyScroll: (data: scrollData, isSync: boolean) => void;
  applyStyleSheetMutation: (
    data: styleDeclarationData | styleSheetRuleData,
    styleSheet: CSSStyleSheet,
  ) => void;
  // Similar to the `afterAppend` callback in the `@amplitude/rrweb-snapshot` package. It's a postorder traversal of the newly appended nodes.
  afterAppend?(node: Node, id: number): void;
};

// A set contains newly appended nodes. It's used to make sure the afterAppend callback can iterate newly appended nodes in the same traversal order as that in the `@amplitude/rrweb-snapshot` package.
let createdNodeSet: WeakSet<Node> | null = null;

/**
 * Make the old tree to have the same structure and properties as the new tree with the diff algorithm.
 * @param oldTree - The old tree to be modified.
 * @param newTree - The new tree which the old tree will be modified to.
 * @param replayer - A slimmed replayer instance including the mirror of the old tree.
 * @param rrnodeMirror - The mirror of the new tree.
 */
export function diff(
  oldTree: Node,
  newTree: IRRNode,
  replayer: ReplayerHandler,
  rrnodeMirror: Mirror = (newTree as RRDocument).mirror ||
    (newTree.ownerDocument as RRDocument).mirror,
) {
  // Resolve from the real tree on each descent, including nested iframes.
  const doc =
    oldTree.nodeType === oldTree.DOCUMENT_NODE
      ? (oldTree as Document)
      : oldTree.ownerDocument;
  if (!doc) return;
  oldTree = diffBeforeUpdatingChildren(
    oldTree,
    newTree,
    replayer,
    rrnodeMirror,
    doc,
  );

  diffChildren(oldTree, newTree, replayer, rrnodeMirror, doc);

  diffAfterUpdatingChildren(oldTree, newTree, replayer);
}

/**
 * Do some preparation work before updating the children of the old tree.
 */
function diffBeforeUpdatingChildren(
  oldTree: Node,
  newTree: IRRNode,
  replayer: ReplayerHandler,
  rrnodeMirror: Mirror,
  doc: Document,
) {
  if (replayer.afterAppend && !createdNodeSet) {
    createdNodeSet = new WeakSet();
    setTimeout(() => {
      createdNodeSet = null;
    }, 0);
  }
  // If the Mirror data has some flaws, the diff function may throw errors. We check the node consistency here to make it robust.
  if (!sameNodeType(oldTree, newTree)) {
    const calibratedOldTree = createOrGetNode(
      newTree,
      replayer.mirror,
      rrnodeMirror,
      doc,
    );
    oldTree.parentNode?.replaceChild(calibratedOldTree, oldTree);
    oldTree = calibratedOldTree;
  }
  switch (newTree.RRNodeType) {
    case NodeType_2.Document: {
      /**
       * Special cases for updating the document node:
       * Case 1: If the oldTree is the content document of an iframe element and its content (HTML, HEAD, and BODY) is automatically mounted by browsers, we need to remove them to avoid unexpected behaviors. e.g. Selector matches may be case insensitive.
       * Case 2: The newTree has a different serialized Id (a different document object), we need to reopen it and update the nodeMirror.
       */
      if (!nodeMatching(oldTree, newTree, replayer.mirror, rrnodeMirror)) {
        const newMeta = rrnodeMirror.getMeta(newTree);
        if (newMeta) {
          replayer.mirror.removeNodeFromMap(oldTree);
          (oldTree as Document).close();
          (oldTree as Document).open();
          replayer.mirror.add(oldTree, newMeta);
          createdNodeSet?.add(oldTree);
        }
      }
      break;
    }
    case NodeType_2.Element: {
      const oldElement = oldTree as HTMLElement;
      const newRRElement = newTree as IRRElement;
      switch (newRRElement.tagName) {
        case 'IFRAME': {
          const oldContentDocument = (oldTree as HTMLIFrameElement)
            .contentDocument;
          // If the iframe is cross-origin, the contentDocument will be null.
          if (!oldContentDocument) break;
          // IFrame element doesn't have child nodes, so here we update its content document separately.
          diff(
            oldContentDocument,
            (newTree as RRIFrameElement).contentDocument,
            replayer,
            rrnodeMirror,
          );
          break;
        }
      }
      if (newRRElement.shadowRoot) {
        if (!oldElement.shadowRoot) oldElement.attachShadow({ mode: 'open' });
        diffChildren(
          // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          oldElement.shadowRoot!,
          newRRElement.shadowRoot,
          replayer,
          rrnodeMirror,
          doc,
        );
      }
      /**
       * Attributes and styles of the old element need to be updated before updating its children because of an edge case:
       * `applyScroll` may fail in `diffAfterUpdatingChildren` when the height of a node when `applyScroll` is called may be incorrect if
       * 1. its parent node contains styles that affects the targeted node's height
       * 2. the CSS selector is targeting an attribute of the parent node
       * by running `diffProps` on the parent node before `diffChildren` is called,
       * we can ensure that the correct attributes (and therefore styles) have applied to parent nodes
       */
      diffProps(oldElement, newRRElement, rrnodeMirror);
      break;
    }
  }
  return oldTree;
}

/**
 * Finish the diff work after updating the children of the old tree.
 */
function diffAfterUpdatingChildren(
  oldTree: Node,
  newTree: IRRNode,
  replayer: ReplayerHandler,
) {
  switch (newTree.RRNodeType) {
    case NodeType_2.Document: {
      const scrollData = (newTree as RRDocument).scrollData;
      scrollData && replayer.applyScroll(scrollData, true);
      break;
    }
    case NodeType_2.Element: {
      const oldElement = oldTree as HTMLElement;
      const newRRElement = newTree as RRElement;
      newRRElement.scrollData &&
        replayer.applyScroll(newRRElement.scrollData, true);
      /**
       * Input data need to get applied after all children of this node are updated.
       * Otherwise when we set a value for a select element whose options are empty, the value won't actually update.
       */
      newRRElement.inputData && replayer.applyInput(newRRElement.inputData);
      switch (newRRElement.tagName) {
        case 'AUDIO':
        case 'VIDEO': {
          const oldMediaElement = oldTree as HTMLMediaElement;
          const newMediaRRElement = newRRElement as unknown as RRMediaElement;
          if (newMediaRRElement.paused !== undefined)
            newMediaRRElement.paused
              ? void oldMediaElement.pause()
              : void oldMediaElement.play();
          if (newMediaRRElement.muted !== undefined)
            oldMediaElement.muted = newMediaRRElement.muted;
          if (newMediaRRElement.volume !== undefined)
            oldMediaElement.volume = newMediaRRElement.volume;
          if (newMediaRRElement.currentTime !== undefined)
            oldMediaElement.currentTime = newMediaRRElement.currentTime;
          if (newMediaRRElement.playbackRate !== undefined)
            oldMediaElement.playbackRate = newMediaRRElement.playbackRate;
          if (newMediaRRElement.loop !== undefined)
            oldMediaElement.loop = newMediaRRElement.loop;
          break;
        }
        case 'CANVAS': {
          const rrCanvasElement = newTree as RRCanvasElement;
          // This canvas element is created with initial data in an iframe element. https://github.com/rrweb-io/rrweb/pull/944
          if (
            rrCanvasElement.rr_dataURL !== null &&
            !isBlockedReplayAttribute(
              'canvas',
              'rr_dataURL',
              rrCanvasElement.rr_dataURL,
            )
          ) {
            const image = oldElement.ownerDocument.createElement('img');
            image.onload = () => {
              const ctx = (oldElement as HTMLCanvasElement).getContext('2d');
              if (ctx) {
                ctx.drawImage(image, 0, 0, image.width, image.height);
              }
            };
            image.src = rrCanvasElement.rr_dataURL;
          }
          rrCanvasElement.canvasMutations.forEach((canvasMutation) =>
            replayer.applyCanvas(
              canvasMutation.event,
              canvasMutation.mutation,
              oldTree as HTMLCanvasElement,
            ),
          );
          break;
        }
        // Props of style elements have to be updated after all children are updated. Otherwise the props can be overwritten by textContent.
        case 'STYLE': {
          const replacement = replacementStyleRules.get(newTree);
          if (replacement) replacementStyleRules.delete(newTree);
          const style = oldElement as StyleElement;
          const saved =
            replacement && replacement.text === style.textContent
              ? replacement.rules
              : undefined;
          const mutations = (newTree as RRStyleElement).rules;
          if (!style.isConnected) {
            // A pending sibling has no sheet yet. Its real node survives
            // the virtual mirror reset, so keep the work there until insertion.
            if (saved || mutations.length)
              deferredStyleRules.set(style, {
                text: style.textContent,
                saved,
                mutations,
              });
            break;
          }
          applyStyleRules(style, replayer, mutations, saved);
          break;
        }
        case 'DIALOG': {
          const dialog = oldElement as HTMLDialogElement;
          const rrDialog = newRRElement as unknown as RRDialogElement;
          const wasOpen = dialog.open;
          const wasModal = dialog.matches('dialog:modal');
          const shouldBeOpen = rrDialog.open;
          const shouldBeModal = rrDialog.isModal;

          const modalChanged = wasModal !== shouldBeModal;
          const openChanged = wasOpen !== shouldBeOpen;

          if (modalChanged || (wasOpen && openChanged)) dialog.close();
          if (shouldBeOpen && (openChanged || modalChanged)) {
            try {
              if (shouldBeModal) dialog.showModal();
              else dialog.show();
            } catch (e) {
              console.warn(e);
            }
          }

          break;
        }
      }
      break;
    }
    case NodeType_2.Text:
    case NodeType_2.Comment:
    case NodeType_2.CDATA: {
      if (
        oldTree.textContent !==
        (newTree as IRRText | IRRComment | IRRCDATASection).data
      )
        oldTree.textContent = (
          newTree as IRRText | IRRComment | IRRCDATASection
        ).data;
      break;
    }
  }
  if (createdNodeSet?.has(oldTree)) {
    createdNodeSet.delete(oldTree);
    replayer.afterAppend?.(oldTree, replayer.mirror.getId(oldTree));
  }
}

function diffProps(
  oldTree: HTMLElement,
  newTree: IRRElement,
  rrnodeMirror: Mirror,
) {
  const oldAttributes = oldTree.attributes;
  const newAttributes = newTree.attributes;

  for (const name in newAttributes) {
    const newValue = newAttributes[name];
    if (isBlockedReplayAttribute(newTree.tagName, name, newValue)) {
      oldTree.removeAttribute(name);
      continue;
    }
    const sn = rrnodeMirror.getMeta(newTree) as elementNode | null;
    if (sn?.isSVG && NAMESPACES[name])
      oldTree.setAttributeNS(NAMESPACES[name], name, newValue);
    else if (newTree.tagName === 'CANVAS' && name === 'rr_dataURL') {
      const image = oldTree.ownerDocument.createElement('img');
      image.src = newValue;
      image.onload = () => {
        const ctx = (oldTree as HTMLCanvasElement).getContext('2d');
        if (ctx) {
          ctx.drawImage(image, 0, 0, image.width, image.height);
        }
      };
    } else if (newTree.tagName === 'IFRAME' && name === 'srcdoc') continue;
    else {
      try {
        oldTree.setAttribute(name, newValue);
      } catch (err) {
        // We want to continue diffing so we quietly catch
        // this exception. Otherwise, this can throw and bubble up to
        // the `ReplayerEvents.Flush` listener and break rendering
        console.warn(err);
      }
    }
  }

  for (const { name } of Array.from(oldAttributes))
    if (!(name in newAttributes)) oldTree.removeAttribute(name);
  newTree.scrollLeft && (oldTree.scrollLeft = newTree.scrollLeft);
  newTree.scrollTop && (oldTree.scrollTop = newTree.scrollTop);
}

function diffChildren(
  oldTree: Node,
  newTree: IRRNode,
  replayer: ReplayerHandler,
  rrnodeMirror: Mirror,
  doc: Document,
) {
  const oldChildren: (Node | undefined)[] = Array.from(oldTree.childNodes);
  const newChildren = newTree.childNodes;
  if (oldChildren.length === 0 && newChildren.length === 0) return;
  let oldStartIndex = 0,
    oldEndIndex = oldChildren.length - 1,
    newStartIndex = 0,
    newEndIndex = newChildren.length - 1;
  let oldStartNode = oldChildren[oldStartIndex],
    oldEndNode = oldChildren[oldEndIndex],
    newStartNode = newChildren[newStartIndex],
    newEndNode = newChildren[newEndIndex];
  let oldIdToIndex: Record<number, number> | undefined = undefined,
    indexInOld: number | undefined = undefined;
  while (oldStartIndex <= oldEndIndex && newStartIndex <= newEndIndex) {
    if (oldStartNode === undefined) {
      oldStartNode = oldChildren[++oldStartIndex];
    } else if (oldEndNode === undefined) {
      oldEndNode = oldChildren[--oldEndIndex];
    } else if (
      // same first node?
      nodeMatching(oldStartNode, newStartNode, replayer.mirror, rrnodeMirror)
    ) {
      oldStartNode = oldChildren[++oldStartIndex];
      newStartNode = newChildren[++newStartIndex];
    } else if (
      // same last node?
      nodeMatching(oldEndNode, newEndNode, replayer.mirror, rrnodeMirror)
    ) {
      oldEndNode = oldChildren[--oldEndIndex];
      newEndNode = newChildren[--newEndIndex];
    } else if (
      // is the first old node the same as the last new node?
      nodeMatching(oldStartNode, newEndNode, replayer.mirror, rrnodeMirror)
    ) {
      try {
        insertPreservingCSSOM(
          oldTree,
          oldStartNode,
          oldEndNode.nextSibling,
          replayer.mirror,
          rrnodeMirror,
        );
      } catch (e) {
        console.warn(e);
      }
      oldStartNode = oldChildren[++oldStartIndex];
      newEndNode = newChildren[--newEndIndex];
    } else if (
      // is the last old node the same as the first new node?
      nodeMatching(oldEndNode, newStartNode, replayer.mirror, rrnodeMirror)
    ) {
      try {
        insertPreservingCSSOM(
          oldTree,
          oldEndNode,
          oldStartNode,
          replayer.mirror,
          rrnodeMirror,
        );
      } catch (e) {
        console.warn(e);
      }
      oldEndNode = oldChildren[--oldEndIndex];
      newStartNode = newChildren[++newStartIndex];
    } else {
      // none of the elements matched

      if (!oldIdToIndex) {
        oldIdToIndex = {};
        for (let i = oldStartIndex; i <= oldEndIndex; i++) {
          const oldChild = oldChildren[i];
          if (oldChild && replayer.mirror.hasNode(oldChild))
            oldIdToIndex[replayer.mirror.getId(oldChild)] = i;
        }
      }
      indexInOld = oldIdToIndex[rrnodeMirror.getId(newStartNode)];
      const nodeToMove = oldChildren[indexInOld];
      if (
        indexInOld !== undefined &&
        nodeToMove &&
        nodeMatching(nodeToMove, newStartNode, replayer.mirror, rrnodeMirror)
      ) {
        try {
          insertPreservingCSSOM(
            oldTree,
            nodeToMove,
            oldStartNode,
            replayer.mirror,
            rrnodeMirror,
          );
        } catch (e) {
          console.warn(e);
        }
        oldChildren[indexInOld] = undefined;
      } else {
        const newNode = createOrGetNode(
          newStartNode,
          replayer.mirror,
          rrnodeMirror,
          doc,
        );

        if (
          oldTree.nodeName === '#document' &&
          oldStartNode &&
          /**
           * Special case 1: one document isn't allowed to have two doctype nodes at the same time, so we need to remove the old one first before inserting the new one.
           * How this case happens: A parent document in the old tree already has a doctype node with an id e.g. #1. A new full snapshot rebuilds the replayer with a new doctype node with another id #2. According to the algorithm, the new doctype node will be inserted before the old one, which is not allowed by the Document standard.
           */
          ((newNode.nodeType === newNode.DOCUMENT_TYPE_NODE &&
            oldStartNode.nodeType === oldStartNode.DOCUMENT_TYPE_NODE) ||
            /**
             * Special case 2: one document isn't allowed to have two HTMLElements at the same time, so we need to remove the old one first before inserting the new one.
             * How this case happens: A mounted iframe element has an automatically created HTML element. We should delete it before inserting a serialized one. Otherwise, an error 'Only one element on document allowed' will be thrown.
             */
            (newNode.nodeType === newNode.ELEMENT_NODE &&
              oldStartNode.nodeType === oldStartNode.ELEMENT_NODE))
        ) {
          oldTree.removeChild(oldStartNode);
          replayer.mirror.removeNodeFromMap(oldStartNode);
          oldStartNode = oldChildren[++oldStartIndex];
        }

        try {
          insertPreservingCSSOM(
            oldTree,
            newNode,
            oldStartNode || null,
            replayer.mirror,
            rrnodeMirror,
          );
        } catch (e) {
          console.warn(e);
        }
      }
      newStartNode = newChildren[++newStartIndex];
    }
  }
  if (oldStartIndex > oldEndIndex) {
    const referenceRRNode = newChildren[newEndIndex + 1];
    let referenceNode: Node | null = null;
    if (referenceRRNode)
      referenceNode = replayer.mirror.getNode(
        rrnodeMirror.getId(referenceRRNode),
      );
    for (; newStartIndex <= newEndIndex; ++newStartIndex) {
      const newNode = createOrGetNode(
        newChildren[newStartIndex],
        replayer.mirror,
        rrnodeMirror,
        doc,
      );
      try {
        insertPreservingCSSOM(
          oldTree,
          newNode,
          referenceNode,
          replayer.mirror,
          rrnodeMirror,
        );
      } catch (e) {
        console.warn(e);
      }
    }
  } else if (newStartIndex > newEndIndex) {
    for (; oldStartIndex <= oldEndIndex; oldStartIndex++) {
      const node = oldChildren[oldStartIndex];
      if (!node || node.parentNode !== oldTree) continue;
      try {
        oldTree.removeChild(node);
        replayer.mirror.removeNodeFromMap(node);
      } catch (e) {
        console.warn(e);
      }
    }
  }

  // Recursively diff the children of the old tree and the new tree with their props and deeper structures.
  let oldChild = oldTree.firstChild;
  let newChild = newTree.firstChild;
  while (oldChild !== null && newChild !== null) {
    diff(oldChild, newChild, replayer, rrnodeMirror);
    oldChild = oldChild.nextSibling;
    newChild = newChild.nextSibling;
  }
}

/**
 * Virtual nodes that buildFromDom created from a node already in the real document. A virtual
 * node that is not in here was added by a replayed mutation.
 */
export const nodesBuiltFromDom = new WeakSet<IRRNode>();

// The original and replacement are different DOM nodes, but share the same
// virtual style node. Never transfer rules to a recorded remove-and-add.
const replacementStyleRules = new WeakMap<
  IRRNode,
  { text: string | null; rules: string[] }
>();

/**
 * Inserts or moves `node` under `parent`, keeping the CSSOM of any <style> elements it carries.
 *
 * Detaching a <style> element from the document discards its CSSStyleSheet, and re-attaching it
 * re-parses the sheet from its text content. Rules that were added or removed through the CSSOM
 * (insertRule/deleteRule, as CSS-in-JS libraries like JSS do) only exist in the old sheet, so a
 * move made by the diff would silently drop them, even though the recorded page never moved the
 * element. Record the rules before the move and restore them afterwards.
 *
 * Only do this for a <style> whose virtual node is still the one built from the real document.
 * If the recorded page itself removed and re-added the element, the replayed mutation created a
 * new virtual node, and the browser re-parsing the sheet is what happened on the recorded page.
 */
function insertPreservingCSSOM(
  parent: Node,
  node: Node,
  referenceNode: Node | null,
  domMirror: NodeMirror,
  rrnodeMirror: Mirror,
) {
  const saved = collectStyleRules(node, domMirror, rrnodeMirror);
  parent.insertBefore(node, referenceNode);
  for (const { styleElement, rules } of saved)
    restoreStyleRules(styleElement, rules);
}

// <style> in HTML and in SVG both expose their CSSOM through `sheet`.
type StyleElement = HTMLStyleElement | SVGStyleElement;

const deferredStyleRules = new WeakMap<
  StyleElement,
  {
    text: string | null;
    saved?: string[];
    mutations: RRStyleElement['rules'];
  }
>();

function takeDeferredStyle(style: StyleElement) {
  const pending = deferredStyleRules.get(style);
  if (!pending) return;
  deferredStyleRules.delete(style);
  // Replacing style text discards earlier CSSOM edits.
  if (style.textContent === pending.text) return pending;
}

export function deferStyleMutation(
  style: StyleElement,
  data: styleSheetRuleData | styleDeclarationData,
) {
  const pending = takeDeferredStyle(style) ?? {
    text: style.textContent,
    mutations: [],
  };
  pending.mutations.push(data);
  deferredStyleRules.set(style, pending);
}

// A second seek can virtualize a still-pending subtree before it is attached.
export function resumeDeferredStyle(
  style: StyleElement,
  virtual: RRStyleElement,
) {
  const pending = takeDeferredStyle(style);
  if (!pending) return;
  if (pending.saved)
    replacementStyleRules.set(virtual, {
      text: pending.text,
      rules: pending.saved,
    });
  virtual.rules = pending.mutations;
}

function applyStyleRules(
  style: StyleElement,
  replayer: ReplayerHandler,
  mutations: RRStyleElement['rules'],
  saved?: string[],
) {
  const sheet = style.sheet;
  if (!sheet) return;
  // Restore the original CSSOM before applying any queued edits to it.
  if (saved) restoreStyleRules(style, saved);
  for (const data of mutations) replayer.applyStyleSheetMutation(data, sheet);
}

export function applyDeferredStyles(node: Node, replayer: ReplayerHandler) {
  for (const style of collectStyleElements(node, true)) {
    const pending = takeDeferredStyle(style);
    if (pending)
      applyStyleRules(style, replayer, pending.mutations, pending.saved);
  }
}

function collectStyleElements(
  node: Node,
  includeFrames: boolean,
): StyleElement[] {
  if (!node.isConnected) return [];
  const root =
    node.nodeType === node.DOCUMENT_NODE
      ? (node as Document).documentElement
      : node;
  if (!root || root.nodeType !== root.ELEMENT_NODE) return [];
  const styleElements: StyleElement[] = [];
  // Shadow trees are detached together with their host, so walk into them too.
  const collect = (element: Element) => {
    // localName rather than nodeName: SVG <style> in an HTML document reports
    // a lowercase nodeName.
    if (element.localName === 'style')
      styleElements.push(element as StyleElement);
    if (element.shadowRoot)
      for (const child of Array.from(element.shadowRoot.children))
        collect(child);
    if (includeFrames && element.localName === 'iframe') {
      const nested = (element as HTMLIFrameElement).contentDocument
        ?.documentElement;
      if (nested) collect(nested);
    }
    for (const child of Array.from(element.children)) collect(child);
  };
  collect(root as Element);
  return styleElements;
}

function collectStyleRules(
  node: Node,
  domMirror: NodeMirror,
  rrnodeMirror: Mirror,
  includeFrames = false,
) {
  const styleElements = collectStyleElements(node, includeFrames);
  const saved: {
    styleElement: StyleElement;
    virtualStyle: IRRNode;
    rules: string[];
  }[] = [];
  for (const styleElement of styleElements) {
    const virtualStyle = rrnodeMirror.getNode(domMirror.getId(styleElement));
    if (!virtualStyle || !nodesBuiltFromDom.has(virtualStyle)) continue;
    try {
      const sheet = styleElement.sheet;
      if (sheet)
        saved.push({
          styleElement,
          virtualStyle,
          rules: Array.from(sheet.cssRules, (rule) => rule.cssText),
        });
    } catch (e) {
      // cssRules can throw for inaccessible sheets; leave those to the browser.
    }
  }
  return saved;
}

function restoreStyleRules(styleElement: StyleElement, rules: string[]) {
  try {
    const sheet = styleElement.sheet;
    if (!sheet) return;
    const current = sheet.cssRules;
    if (
      current.length === rules.length &&
      rules.every((rule, i) => current[i].cssText === rule)
    )
      return;
    while (sheet.cssRules.length > 0)
      sheet.deleteRule(sheet.cssRules.length - 1);
    for (const rule of rules) {
      try {
        sheet.insertRule(rule, sheet.cssRules.length);
      } catch (e) {
        // A rule the browser serialized but cannot parse back; skip it.
      }
    }
  } catch (e) {
    // Just for safety concern.
  }
}

export function createOrGetNode(
  rrNode: IRRNode,
  domMirror: NodeMirror,
  rrnodeMirror: Mirror,
  // Preserve the exported three-argument API. Replay always supplies a document.
  targetDoc?: Document,
): Node {
  const nodeId = rrnodeMirror.getId(rrNode);
  const sn = rrnodeMirror.getMeta(rrNode);
  // Negative ids are local to a mirror.
  const previous = nodeId > -1 ? domMirror.getNode(nodeId) : null;
  const crossDocument =
    targetDoc &&
    previous !== targetDoc &&
    previous?.ownerDocument !== targetDoc;
  if (previous && !crossDocument && sameNodeType(previous, rrNode))
    return previous;

  const doc = targetDoc ?? document;
  let node: Node;
  switch (rrNode.RRNodeType) {
    case NodeType_2.Document:
      node = doc.implementation.createDocument(null, '', null);
      break;
    case NodeType_2.DocumentType:
      node = doc.implementation.createDocumentType(
        (rrNode as IRRDocumentType).name,
        (rrNode as IRRDocumentType).publicId,
        (rrNode as IRRDocumentType).systemId,
      );
      break;
    case NodeType_2.Element: {
      let tagName = (rrNode as IRRElement).tagName.toLowerCase();
      tagName = SVGTagMap[tagName] || tagName;
      if (sn && 'isSVG' in sn && sn?.isSVG) {
        node = doc.createElementNS(NAMESPACES['svg'], tagName);
      } else node = doc.createElement((rrNode as IRRElement).tagName);
      break;
    }
    case NodeType_2.Text:
      node = doc.createTextNode((rrNode as IRRText).data);
      break;
    case NodeType_2.Comment:
      node = doc.createComment((rrNode as IRRComment).data);
      break;
    case NodeType_2.CDATA:
      node = doc.createCDATASection((rrNode as IRRCDATASection).data);
      break;
  }

  if (previous && crossDocument) {
    for (const { styleElement, virtualStyle, rules } of collectStyleRules(
      previous,
      domMirror,
      rrnodeMirror,
      true,
    )) {
      replacementStyleRules.set(virtualStyle, {
        text: styleElement.textContent,
        rules,
      });
    }
    // A fresh node, unlike an adopted one, belongs to the target realm.
    // Retire nested documents before detaching their iframes clears them.
    domMirror.removeNodeFromMap(previous, true);
    previous.parentNode?.removeChild(previous);
  }
  if (sn) domMirror.add(node, { ...sn });
  try {
    createdNodeSet?.add(node);
  } catch (e) {
    // Just for safety concern.
  }
  return node;
}

/**
 * To check whether two nodes are the same type of node. If they are both Elements, check wether their tagNames are same or not.
 */
export function sameNodeType(node1: Node, node2: IRRNode) {
  if (node1.nodeType !== node2.nodeType) return false;
  return (
    node1.nodeType !== node1.ELEMENT_NODE ||
    (node1 as HTMLElement).tagName.toUpperCase() ===
      (node2 as IRRElement).tagName
  );
}

/**
 * To check whether two nodes are matching. If so, they are supposed to have the same serialized Id and node type. If they are both Elements, their tagNames should be the same as well. Otherwise, they are not matching.
 */
export function nodeMatching(
  node1: Node,
  node2: IRRNode,
  domMirror: NodeMirror,
  rrdomMirror: Mirror,
): boolean {
  const node1Id = domMirror.getId(node1);
  const node2Id = rrdomMirror.getId(node2);
  // rrdom contains elements with negative ids, we don't want to accidentally match those to a mirror mismatch (-1) id.
  // Negative oldStartId happen when nodes are not in the mirror, but are in the DOM.
  // eg.iframes come with a document, html, head and body nodes.
  // thats why below we always check if an id is negative.
  if (node1Id === -1 || node1Id !== node2Id) return false;
  return sameNodeType(node1, node2);
}
