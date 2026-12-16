# Cross origin iframes

Cross-origin recording is off by default. To include a cooperating iframe,
run rrweb on both pages and configure each direction independently. Only
include origins you trust. Restrict embedding on the child page with the
Content Security Policy `frame-ancestors` directive as well.

## How to record cross origin iframes

On the parent page (`https://app.example.com`), list the child origins:

```js
rrweb.record({
  emit(event) {}, // Includes events from participating frames.
  recordCrossOriginIframes: true,
  allowedChildOrigins: ['https://widget.example.com'],
});
```

On every cross-origin child page, specify its immediate parent:

```js
rrweb.record({
  emit(event) {}, // Used only if this page is itself the top-level page.
  recordCrossOriginIframes: true,
  parentTargetOrigin: 'https://app.example.com',
  allowedChildOrigins: [], // This widget expects no nested relays.
});
```

## Considerations

Use exact HTTP(S) origins as serialized by `location.origin`, including any
non-default port and no path, trailing slash or wildcard.

- `parentTargetOrigin` is one `postMessage` destination. The browser delivers
  events only to a matching parent. An invalid target prevents the child
  recorder from starting. If multiple parents are possible, establish one
  trusted parent before starting. Scripts on that parent can see the messages.
- `allowedChildOrigins` filters messages from known iframe windows by the
  browser's origin on each message. Invalid entries are ignored. An empty list
  accepts none. Same-origin frames are still recorded directly through the DOM.
- A middle frame can set both options. Configure each hop: the outer page
  sees the origin of its immediate sender, not the sender's children.

Omitting either option preserves the old behavior for that direction: any
parent can receive events, or any known iframe can send them. Upgrade both
pages before relying on these options. Integrations supporting multiple
versions can check `rrweb.record.supportsIframeOrigins === true` before
starting a configured relay.

## Options for injecting rrweb into cross origin iframes

### 1. Website owners, add rrweb in the iframes

If you own the website that with the iframe and the website that is being embedded in an iframe, you can add rrweb to both pages via a script tag.

### 2. Browser extension

See https://developer.chrome.com/docs/extensions/mv3/content_scripts/#functionality

### 3. Puppeteer script

```js
import puppeteer from 'puppeteer';

async function injectRecording(frame) {
  await frame.evaluate((rrwebCode) => {
    if (window.__IS_RECORDING__) return;
    window.__IS_RECORDING__ = true;

    (async () => {
      function loadScript(code) {
        const s = document.createElement('script');
        s.type = 'text/javascript';
        s.innerHTML = code;
        if (document.head) {
          document.head.append(s);
        } else {
          requestAnimationFrame(() => {
            document.head.append(s);
          });
        }
      }
      loadScript(rrwebCode);

      window.rrweb.record({
        emit: (event) => {
          window._captureEvent(event);
        },
        recordCrossOriginIframes: true,
        parentTargetOrigin: 'https://example.com',
        allowedChildOrigins: ['https://widget.example.com'],
      });
    })();
  }, code);
}

const browser = await puppeteer.launch();
const page = (await browser.pages())[0];

const events = []; // contains all events from all frames

await page.exposeFunction('_captureEvent', (event) => {
  events.push(event);
});

page.on('framenavigated', async (frame) => {
  await injectRecording(frame); // injects rrweb into the iframe
});

await page.goto('https://example.com');

// your events are in the events array
```

### 4. Electron

```ts
const win = new BrowserWindow({
  width: 800,
  height: 600,
  webPreferences: {
    preload: path.join(__dirname, 'rrweb-recording-script.js'),
    // this turns on preload inside iframes, but disables node integration
    nodeIntegrationInSubFrames: true,
    nodeIntegration: false,
  },
});
```

See https://www.electronjs.org/docs/latest/tutorial/tutorial-preload
And https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts
