/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import assert from 'node:assert/strict';
import expect from 'expect.js';
import {
  handleAuthorizationResponse
} from '../../../lib/workflows/profiles/native-oid4vp-standard.js';

function buildExchange({step = 'default', state = 's1'} = {}) {
  return {
    id: 'ex-1',
    step,
    sequence: 0,
    variables: {
      authorizationRequest: {
        response_mode: 'direct_post',
        state
      }
    }
  };
}

describe('native-oid4vp-standard deny-consent handling', () => {
  it('marks the exchange invalid when the wallet returns an error',
    async () => {
      const exchange = buildExchange();
      const {updatedExchange} = await handleAuthorizationResponse({
        workflow: {},
        exchange,
        responseBody: {error: 'access_denied', state: 's1'}
      });
      expect(updatedExchange.state).to.equal('invalid');
      expect(updatedExchange.sequence).to.equal(1);
      expect(updatedExchange.variables.results.default.errors)
        .to.eql(['access_denied']);
    });

  it('records the description alongside the code for the current step',
    async () => {
      const exchange = buildExchange({step: 'theStep'});
      const {updatedExchange} = await handleAuthorizationResponse({
        workflow: {},
        exchange,
        responseBody: {
          error: 'access_denied',
          error_description: 'User declined to share.',
          state: 's1'
        }
      });
      expect(updatedExchange.variables.results.theStep.errors)
        .to.eql(['access_denied', 'User declined to share.']);
    });

  it('ignores blank and non-string descriptions', async () => {
    for(const description of ['  ', ['one', 'two']]) {
      const {updatedExchange} = await handleAuthorizationResponse({
        workflow: {},
        exchange: buildExchange(),
        responseBody: {
          error: 'access_denied', error_description: description, state: 's1'
        }
      });
      expect(updatedExchange.variables.results.default.errors)
        .to.eql(['access_denied']);
    }
  });

  it('rejects a missing or mismatched state', async () => {
    for(const state of [undefined, 'WRONG']) {
      await assert.rejects(handleAuthorizationResponse({
        workflow: {},
        exchange: buildExchange(),
        responseBody: {error: 'access_denied', state}
      }), {statusCode: 400, errorCode: 'INVALID_STATE'});
    }
  });
});
