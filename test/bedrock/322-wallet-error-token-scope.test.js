/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import * as sinon from 'sinon';
import {config} from '@bedrock/core';
import {database} from '../../lib/database.js';
import {DcApi} from '@spruceid/opencred-dc-api';
import {exampleKeyAccessToken} from '../fixtures/signingKeys.js';
import expect from 'expect.js';
import {NativeWorkflowService} from '../../lib/workflows/native-workflow.js';
import {verifyExchangeResultToken} from '../../lib/workflows/common.js';
import {withStubs} from '../utils/withStubs.js';

const AUTHORIZATION_REQUEST_STATE = 'authz-request-state';

// No `callback`: an operator who configured none still gets a "delivered"
// result from `sendCallback`, which is what carries a wallet-error response
// into the success branch of the response middleware.
const workflow = {
  type: 'native',
  clientId: 'wallet-error-scope-test',
  clientSecret: 'shhh',
  query: [{
    format: ['mso_mdoc'],
    fields: {'org.iso.18013.5.1': ['given_name']}
  }],
  // A configured path reaching an exchange variable, so a resolved row would
  // be visible in the response if the success view were filled in.
  successViewFields: [{labelKey: 'reference', path: 'workflowOnlyVariable'}]
};

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    set(key, value) {
      this.headers[key] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    sendStatus(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

// The SpruceID verifier and the standard OID4VP handler can both return
// an invalid exchange through the callback and result-token path.
function makeExchange(profile = '18013-7-Annex-D-spruceid') {
  return {
    id: 'wallet-error-scope-exchange',
    workflowId: workflow.clientId,
    state: 'active',
    sequence: 0,
    step: 'default',
    // Written at exchange creation, long before any authorization code is
    // minted, so it is present on an exchange that never completed.
    oidc: {
      state: 'rp-state',
      nonce: 'rp-nonce',
      redirectUri: 'https://relying-party.example/callback'
    },
    variables: {
      procedurePath: 'verification',
      profile,
      ...(profile === '18013-7-Annex-D-spruceid' && {
        dcApiSession: {id: 'session-id', clientSecret: 'session-secret'}
      }),
      workflowOnlyVariable: 'server-side-only',
      authorizationRequest: {
        response_mode: 'direct_post',
        state: AUTHORIZATION_REQUEST_STATE
      }
    }
  };
}

describe('wallet-error response token scope', function() {
  let service;
  let rpStub;
  let baseUriStub;
  let signingKeysStub;
  let dcApiStub;

  beforeEach(function() {
    service = new NativeWorkflowService();
    rpStub = sinon.stub(config.opencred, 'workflows').value([workflow]);
    baseUriStub = sinon.stub(config.server, 'baseUri')
      .value('https://example.com');
    signingKeysStub = sinon.stub(config.opencred, 'signingKeys')
      .value([{
        ...exampleKeyAccessToken,
        purpose: ['access_token', 'authorization_request'],
        certificatePem: '-----BEGIN CERTIFICATE-----\nZm9v\n' +
          '-----END CERTIFICATE-----\n'
      }]);
    dcApiStub = sinon.stub(DcApi, 'new').resolves({
      submitResponse: async () => ({errors: {wallet: ['access_denied']}})
    });
  });

  afterEach(function() {
    rpStub.restore();
    baseUriStub.restore();
    signingKeysStub.restore();
    dcApiStub.restore();
  });

  async function respond(responseBody, exchange = makeExchange()) {
    let res;
    await withStubs(
      () => [
        sinon.stub(database.collections.Exchanges, 'replaceOne').resolves(),
        sinon.stub(database.collections.Exchanges, 'updateOne').resolves()
      ],
      async () => {
        const req = {
          workflow,
          exchange,
          body: responseBody,
          query: {},
          headers: {'user-agent': 'test-agent'},
          originalUrl: `/workflows/${workflow.clientId}/exchanges/` +
            `${exchange.id}/openid/client/authorization/response`
        };
        res = mockRes();
        await service.authorizationResponseMiddleware(req, res, () => {});
      }
    );
    return res;
  }

  function tokenFrom(redirectUri) {
    return new URL(redirectUri).searchParams.get('exchange_token');
  }

  it('returns a display-only redirect for a standard OID4VP denial',
    async function() {
      const exchange = makeExchange('OID4VP-1.0');
      const res = await respond({
        error: 'access_denied',
        state: AUTHORIZATION_REQUEST_STATE
      }, exchange);

      expect(res.statusCode).to.equal(200);
      expect(res.body.exchange.state).to.equal('invalid');
      expect(res.body.exchange.oidc).to.be(undefined);
      expect(res.body.exchange.successViewFields).to.eql([]);
      const payload = await verifyExchangeResultToken(
        tokenFrom(res.body.redirect_uri));
      expect(payload.scope).to.equal('exchange:partial');
      expect(payload.exchangeId).to.equal(exchange.id);
    });

  it('rejects a standard OID4VP denial with the wrong state before callback',
    async function() {
      const callback = sinon.spy(service, 'processCallback');
      const res = await respond({
        error: 'access_denied',
        state: 'wrong-state'
      }, makeExchange('OID4VP-1.0'));

      expect(res.statusCode).to.equal(400);
      expect(res.body.redirect_uri).to.be(undefined);
      expect(callback.called).to.equal(false);
    });

  // Anyone holding the public interaction link can post a wallet error, so
  // the redirect it earns must not outrank the link itself.
  it('issues a display-only token when the wallet reports an error',
    async function() {
      const res = await respond({
        error: 'access_denied',
        state: AUTHORIZATION_REQUEST_STATE
      });

      expect(res.statusCode).to.equal(200);
      expect(res.body.exchange.state).to.equal('invalid');
      const payload = await verifyExchangeResultToken(
        tokenFrom(res.body.redirect_uri));
      expect(payload.scope).to.equal('exchange:partial');
      expect(payload.exchangeId).to.equal('wallet-error-scope-exchange');
    });

  it('withholds the oidc record of an exchange that did not complete',
    async function() {
      const res = await respond({
        error: 'access_denied',
        state: AUTHORIZATION_REQUEST_STATE
      });

      expect(res.body.exchange.oidc).to.be(undefined);
    });

  it('sends no success-view rows for an exchange that did not complete',
    async function() {
      const res = await respond({
        error: 'access_denied',
        state: AUTHORIZATION_REQUEST_STATE
      });

      expect(res.body.exchange.successViewFields).to.eql([]);
    });

});
