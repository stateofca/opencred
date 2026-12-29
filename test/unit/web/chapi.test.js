/*!
 * Copyright 2026 California Department of Motor Vehicles
 * Copyright 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import assert from 'node:assert/strict';
import {config} from '@bedrock/web';
import {getCredentials} from '../../../web/chapi.js';
import {readFileSync} from 'node:fs';

describe('CHAPI initialization', () => {
  it('does not initialize the mediator at application boot', () => {
    const entry = new URL('../../../web/index.js', import.meta.url);
    assert.doesNotMatch(readFileSync(entry, 'utf8'),
      /credential-handler-polyfill|polyfill\.loadOnce/);
  });

  it('rejects disabled CHAPI before loading the mediator', async () => {
    const originalOptions = config.options;
    try {
      config.options = {exchangeProtocols: ['openid4vp']};
      await assert.rejects(
        getCredentials({protocols: {OID4VP: 'openid4vp://example'}}),
        /CHAPI is disabled/);
      config.options = {};
      await assert.rejects(
        getCredentials({protocols: {OID4VP: 'openid4vp://example'}}),
        /CHAPI is disabled/);
    } finally {
      config.options = originalOptions;
    }
  });
});
