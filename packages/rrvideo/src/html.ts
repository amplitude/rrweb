import type Player from '@amplitude/rrweb-player';
import type { eventWithTime } from '@amplitude/rrweb-types';
import * as fs from 'fs-extra';
import * as path from 'path';

const rrwebScriptPath = path.resolve(
  require.resolve('@amplitude/rrweb-player'),
  '../../dist/rrweb-player.umd.cjs',
);
const rrwebStylePath = path.resolve(rrwebScriptPath, '../style.css');
const rrwebRaw = fs.readFileSync(rrwebScriptPath, 'utf-8');
const rrwebStyle = fs.readFileSync(rrwebStylePath, 'utf-8');

export type PlayerConfig = Omit<
  ConstructorParameters<typeof Player>[0]['props'],
  'events'
>;

// Use JSON escapes so the HTML parser leaves the original text for the player.
function serializeForHtml(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

export function getHtml(
  events: eventWithTime[],
  playerConfig: PlayerConfig,
  scale: number,
): string {
  return `
<html>
  <head>
  <style>${rrwebStyle}</style>
  <style>html, body {padding: 0; border: none; margin: 0;}</style>
  </head>
  <body>
    <script>
      ${rrwebRaw};
      const events = ${serializeForHtml(events)};
      const userConfig = ${serializeForHtml(playerConfig)};
      window.replayer = new rrwebPlayer.Player({
        target: document.body,
        width: userConfig.width,
        height: userConfig.height,
        props: {
          ...userConfig,
          events,
          showController: false,
        },
      });
      window.replayer.addEventListener('finish', () => window.onReplayFinish());
      window.replayer.addEventListener('ui-update-progress', (payload)=> window.onReplayProgressUpdate
      (payload));
      window.replayer.addEventListener('resize',()=>document.querySelector('.replayer-wrapper').style.transform = 'scale(${scale}) translate(-50%, -50%)');
    </script>
  </body>
</html>
`;
}
