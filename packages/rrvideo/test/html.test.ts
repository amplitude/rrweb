/** @jest-environment jsdom */ // eslint-disable-line tsdoc/syntax

import {
  EventType,
  IncrementalSource,
  type eventWithTime,
} from '@amplitude/rrweb-types';
import { getHtml } from '../src/html';
import exampleEvents from './events/example';

it('preserves formatted text in recording data and player options', () => {
  const text =
    'HTML: </script> & </SCRIPT> & </Script >\u2028"line"\u2029\\end';
  const events: eventWithTime[] = [
    ...exampleEvents,
    {
      type: EventType.IncrementalSnapshot,
      timestamp: exampleEvents[0].timestamp + 400,
      data: {
        source: IncrementalSource.Mutation,
        texts: [{ id: 28, value: text }],
        attributes: [{ id: 27, attributes: { title: text } }],
        adds: [],
        removes: [],
      },
    },
  ];
  const userConfig = { autoPlay: false, tags: { [text]: 'blue' } };
  const doc = new DOMParser().parseFromString(
    getHtml(events, userConfig, 1),
    'text/html',
  );
  expect(doc.scripts).toHaveLength(1);
  const script = doc.scripts[0].text;
  const [, serializedEvents, serializedConfig] =
    script.match(/const events = (.*);\s+const userConfig = (.*);/) ?? [];
  expect(serializedEvents + serializedConfig).not.toMatch(/[<>&\u2028\u2029]/);
  expect(JSON.parse(serializedEvents)).toEqual(events);
  expect(JSON.parse(serializedConfig)).toEqual(userConfig);
});
