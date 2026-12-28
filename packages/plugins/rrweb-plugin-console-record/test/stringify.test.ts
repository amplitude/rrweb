/**
 * @vitest-environment jsdom
 */

import { stringify } from '../src/stringify';
import { describe, it, expect } from 'vitest';

describe('console record plugin', () => {
  it('can stringify bigint', () => {
    expect(stringify(BigInt(1))).toEqual('"1n"');
  });

  it('describes elements by node name, including event targets', () => {
    const button = document.createElement('button');
    button.title = 'button-title';
    button.textContent = 'button-label';
    expect(stringify(button)).toBe('"BUTTON"');

    let payload = '';
    button.addEventListener('click', (event) => {
      payload = stringify(event);
    });
    button.dispatchEvent(new Event('click'));

    expect(JSON.parse(payload)).toMatchObject({
      type: 'click',
      target: 'BUTTON',
      currentTarget: 'BUTTON',
      srcElement: 'BUTTON',
    });
    expect(payload).not.toContain(button.title);
    expect(payload).not.toContain(button.textContent);
  });
});
