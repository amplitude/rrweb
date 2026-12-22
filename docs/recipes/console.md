# console recorder and replayer

Starting from v1.0.0, we add the plugin to record and play back console output.
This feature aims to provide developers with more information about the bug scene. There are some options for recording and replaying console output.

### Enable recording console

You can enable the logger using default option like this:

```js
import rrweb from 'rrweb';
import { getRecordConsolePlugin } from '@rrweb/rrweb-plugin-console-record';

rrweb.record({
  emit: function emit(event) {
    // you should use console.log in this way to avoid errors.
    const defaultLog = console.log['__rrweb_original__']
      ? console.log['__rrweb_original__']
      : console.log;
    defaultLog(event);
  },
  // to use default record option
  plugins: [getRecordConsolePlugin()],
});
```

**alert**: You shouldn't call console.log(warn, error .etc) in the emit function or you would get the error: `Uncaught RangeError: Maximum call stack size exceeded`.
You should call console.log.\_\_rrweb_original\_\_() instead.

You can also customize the behavior of logger like this:

```js
import rrweb from 'rrweb';
import { getRecordConsolePlugin } from '@rrweb/rrweb-plugin-console-record';

rrweb.record({
  emit: function emit(event) {
    // you should use console.log in this way to avoid errors.
    const defaultLog = console.log['__rrweb_original__']
      ? console.log['__rrweb_original__']
      : console.log;
    defaultLog(event);
  },
  // customized options
  plugins: [
    getRecordConsolePlugin({
      level: ['info', 'log', 'warn', 'error'],
      lengthThreshold: 10000,
      stringifyOptions: {
        stringLengthLimit: 1000,
        numOfKeysLimit: 100,
        depthOfLimit: 1,
      },
      logger: window.console,
    }),
  ],
});
```

All options are described below:

- `level`: Console methods to record. Defaults to all methods, including `log`,
  `warn` and `error`.
- `lengthThreshold`: Maximum number of console records. Defaults to `1000`.
- `stringifyOptions`: Limit the size of serialized objects in console output.
  - `stringLengthLimit` (default: `undefined`): Maximum length of a single
    string.
  - `numOfKeysLimit` (default: `50`): Maximum number of keys in an object.
    For objects with more keys, only the object's name is saved.
  - `depthOfLimit` (default: `4`): Maximum object depth.
- `logger`: Console object to record. Defaults to `window.console`. You can
  also supply a console object from another execution environment.

## replay console

If recorded events include data of console log type, we will automatically
play them.

```js
import rrweb from 'rrweb';
import { getReplayConsolePlugin } from '@rrweb/rrweb-plugin-console-replay';

const replayer = new rrweb.Replayer(events, {
  plugins: [
    getReplayConsolePlugin({
      level: ['info', 'log', 'warn', 'error'],
    }),
  ],
});
replayer.play();
```

Description of replay option is as follows:

| key          | default                                                                                                                           | description                                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| level        | ['log','warn','error',...]                                                                                                        | You can set this option to play levels of log you need.                                                                                 |
| replayLogger | a console based object that implements the interface [ReplayLogger](../../packages/rrweb/src/plugins/console/replay/index.ts#L13) | You can also set a replay logger to replay the log messages in a simulated browser console by implementing the interface `ReplayLogger` |
