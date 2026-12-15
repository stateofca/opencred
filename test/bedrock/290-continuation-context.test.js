/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import * as sinon from 'sinon';
import expect from 'expect.js';

import {baseUrl} from '../mock-data.js';
import {
  buildExchangeResultToken
} from '../../lib/workflows/common.js';
import {config} from '@bedrock/core';
import {database} from '../../lib/database.js';
import {exampleKeyAccessToken} from '../fixtures/signingKeys.js';
import {httpClient} from '@digitalbazaar/http-client';
import https from 'node:https';

const agent = new https.Agent({rejectUnauthorized: false});
const client = httpClient.extend({agent});

const exampleWorkflow = {
  clientId: 'test',
  clientSecret: 'testsecret',
  type: 'native',
  autoRedirectToClient: false,
  query: [{
    type: ['VerifiableCredential']
  }],
  oidc: {
    redirectUri: 'https://example.com',
    idTokenExpirySeconds: 3600,
    claims: [{name: 'name', path: 'name'}]
  },
  translations: {
    en: {
      test: 'test_translation'
    }
  },
  brand: {cta: '#8A2BE2', primary: '#6A5ACD', header: '#9370DB'}
};

describe('continuationContext', () => {
  let signingKeysStub;
  let workflowStub;

  before(() => {
    signingKeysStub = sinon.stub(config.opencred, 'signingKeys')
      .value([exampleKeyAccessToken]);
    workflowStub = sinon.stub(config.opencred, 'workflows').value(
      [exampleWorkflow]
    );
  });

  after(() => {
    signingKeysStub?.restore();
    workflowStub?.restore();
  });

  it('should return 400 when exchange_token is missing', async () => {
    let err;
    try {
      await client.get(`${baseUrl}/context/continue`);
    } catch(e) {
      err = e;
    }
    expect(err).to.be.an(Error);
    expect(err.status).to.equal(400);
    expect(err.data?.message).to.contain('exchange_token');
  });

  it('should return 401 when exchange_token is invalid', async () => {
    let err;
    try {
      await client.get(
        `${baseUrl}/context/continue?exchange_token=invalid.jwt.token`
      );
    } catch(e) {
      err = e;
    }
    expect(err).to.be.an(Error);
    expect(err.status).to.equal(401);
    expect(err.data?.message).to.contain('Invalid or expired');
  });

  it('should return 404 when exchange does not exist', async () => {
    const token = await buildExchangeResultToken({
      exchangeId: 'nonexistent-exchange',
      workflowId: 'test',
      procedurePath: 'login'
    });
    let err;
    try {
      await client.get(
        `${baseUrl}/context/continue?exchange_token=${
          encodeURIComponent(token)}`
      );
    } catch(e) {
      err = e;
    }
    expect(err).to.be.an(Error);
    expect(err.status).to.equal(404);
  });

  it('should return context when token valid',
    async () => {
      const exchangeId = 'ex-context-test';
      await database.collections.Exchanges.insertOne({
        id: exchangeId,
        workflowId: 'test',
        state: 'complete',
        step: 'default',
        sequence: 1,
        ttl: 3600,
        createdAt: new Date(),
        variables: {procedurePath: 'verification'},
        oidc: {code: 'code', state: 'state'}
      });

      const token = await buildExchangeResultToken({
        exchangeId,
        workflowId: 'test',
        procedurePath: 'verification'
      });

      const res = await client.get(
        `${baseUrl}/context/continue?exchange_token=${
          encodeURIComponent(token)}`
      );

      expect(res.status).to.equal(200);
      expect(res.data).to.have.property('workflow');
      expect(res.data).to.have.property('options');
      expect(res.data).to.have.property('exchangeData');

      const {workflow, exchangeData} = res.data;
      expect(exchangeData.id).to.equal(exchangeId);

      expect(workflow).to.have.property('translations');
      expect(workflow).to.have.property('clientId');
      expect(workflow).to.have.property('oidc');

      const {clientId, oidc, translations} = workflow;
      expect(clientId).to.equal('test');
      expect(oidc.redirectUri).to.equal('https://example.com');
      expect(translations.en.test).to.equal('test_translation');

      // An unconfigured deployment defaults to showing the picker: the flag
      // reaches the browser as true so behaviour is unchanged.
      expect(workflow.connectionPickerEnabled).to.equal(true);

      await database.collections.Exchanges.deleteOne({id: exchangeId});
    });

  it('should carry connectionPickerEnabled=false into the workflow context',
    async () => {
      const exchangeId = 'ex-picker-disabled-test';
      const disabledWorkflow = {
        ...exampleWorkflow,
        clientId: 'test-picker-disabled',
        connectionPickerEnabled: false
      };
      const disabledStub = sinon.stub(config.opencred, 'workflows')
        .value([disabledWorkflow]);
      try {
        await database.collections.Exchanges.insertOne({
          id: exchangeId,
          workflowId: 'test-picker-disabled',
          state: 'complete',
          step: 'default',
          sequence: 1,
          ttl: 3600,
          createdAt: new Date(),
          variables: {procedurePath: 'verification'},
          oidc: {code: 'code', state: 'state'}
        });

        const token = await buildExchangeResultToken({
          exchangeId,
          workflowId: 'test-picker-disabled',
          procedurePath: 'verification'
        });

        const res = await client.get(
          `${baseUrl}/context/continue?exchange_token=${
            encodeURIComponent(token)}`
        );

        expect(res.status).to.equal(200);
        expect(res.data.workflow.connectionPickerEnabled).to.equal(false);

        await database.collections.Exchanges.deleteOne({id: exchangeId});
      } finally {
        disabledStub.restore();
      }
    });

  it('should carry connectionOptions into the workflow context',
    async () => {
      const exchangeId = 'ex-connection-options-test';
      const optionsWorkflow = {
        ...exampleWorkflow,
        clientId: 'test-connection-options',
        connectionOptions: [
          {method: 'dcapi'},
          {method: 'qr-and-link', profile: 'OID4VP-combined'}
        ]
      };
      const optionsStub = sinon.stub(config.opencred, 'workflows')
        .value([optionsWorkflow]);
      try {
        await database.collections.Exchanges.insertOne({
          id: exchangeId,
          workflowId: 'test-connection-options',
          state: 'complete',
          step: 'default',
          sequence: 1,
          ttl: 3600,
          createdAt: new Date(),
          variables: {procedurePath: 'verification'},
          oidc: {code: 'code', state: 'state'}
        });

        const token = await buildExchangeResultToken({
          exchangeId,
          workflowId: 'test-connection-options',
          procedurePath: 'verification'
        });

        const res = await client.get(
          `${baseUrl}/context/continue?exchange_token=${
            encodeURIComponent(token)}`
        );

        expect(res.status).to.equal(200);
        expect(res.data.workflow.connectionOptions).to.eql([
          {method: 'dcapi'},
          {method: 'qr-and-link', profile: 'OID4VP-combined'}
        ]);

        await database.collections.Exchanges.deleteOne({id: exchangeId});
      } finally {
        optionsStub.restore();
      }
    });

  it('should omit connectionOptions when the workflow declares none',
    async () => {
      const exchangeId = 'ex-no-connection-options-test';
      await database.collections.Exchanges.insertOne({
        id: exchangeId,
        workflowId: 'test',
        state: 'complete',
        step: 'default',
        sequence: 1,
        ttl: 3600,
        createdAt: new Date(),
        variables: {procedurePath: 'verification'},
        oidc: {code: 'code', state: 'state'}
      });

      const token = await buildExchangeResultToken({
        exchangeId,
        workflowId: 'test',
        procedurePath: 'verification'
      });

      const res = await client.get(
        `${baseUrl}/context/continue?exchange_token=${
          encodeURIComponent(token)}`
      );

      expect(res.status).to.equal(200);
      expect(res.data.workflow).to.not.have.property('connectionOptions');

      await database.collections.Exchanges.deleteOne({id: exchangeId});
    });

  it('should carry promotedWallets into the workflow context',
    async () => {
      const exchangeId = 'ex-promoted-wallets-test';
      const promotedWorkflow = {
        ...exampleWorkflow,
        clientId: 'test-promoted-wallets',
        promotedWallets: ['cadmv-ios', 'cadmv-android']
      };
      const promotedStub = sinon.stub(config.opencred, 'workflows')
        .value([promotedWorkflow]);
      try {
        await database.collections.Exchanges.insertOne({
          id: exchangeId,
          workflowId: 'test-promoted-wallets',
          state: 'complete',
          step: 'default',
          sequence: 1,
          ttl: 3600,
          createdAt: new Date(),
          variables: {procedurePath: 'verification'},
          oidc: {code: 'code', state: 'state'}
        });

        const token = await buildExchangeResultToken({
          exchangeId,
          workflowId: 'test-promoted-wallets',
          procedurePath: 'verification'
        });

        const res = await client.get(
          `${baseUrl}/context/continue?exchange_token=${
            encodeURIComponent(token)}`
        );

        expect(res.status).to.equal(200);
        expect(res.data.workflow.promotedWallets).to.eql(
          ['cadmv-ios', 'cadmv-android']);

        await database.collections.Exchanges.deleteOne({id: exchangeId});
      } finally {
        promotedStub.restore();
      }
    });

  it('should omit promotedWallets when the workflow declares none',
    async () => {
      const exchangeId = 'ex-no-promoted-wallets-test';
      await database.collections.Exchanges.insertOne({
        id: exchangeId,
        workflowId: 'test',
        state: 'complete',
        step: 'default',
        sequence: 1,
        ttl: 3600,
        createdAt: new Date(),
        variables: {procedurePath: 'verification'},
        oidc: {code: 'code', state: 'state'}
      });

      const token = await buildExchangeResultToken({
        exchangeId,
        workflowId: 'test',
        procedurePath: 'verification'
      });

      const res = await client.get(
        `${baseUrl}/context/continue?exchange_token=${
          encodeURIComponent(token)}`
      );

      expect(res.status).to.equal(200);
      expect(res.data.workflow).to.not.have.property('promotedWallets');

      await database.collections.Exchanges.deleteOne({id: exchangeId});
    });

  it('should return context with autoRedirectToClient false when token valid',
    async () => {
      const exchangeId = 'ex-continuation-test';
      await database.collections.Exchanges.insertOne({
        id: exchangeId,
        workflowId: 'test',
        state: 'complete',
        step: 'default',
        sequence: 1,
        ttl: 3600,
        createdAt: new Date(),
        variables: {procedurePath: 'login'},
        oidc: {code: 'code', state: 'state'}
      });

      const token = await buildExchangeResultToken({
        exchangeId,
        workflowId: 'test',
        procedurePath: 'login'
      });

      const res = await client.get(
        `${baseUrl}/context/continue?exchange_token=${
          encodeURIComponent(token)}`
      );

      expect(res.status).to.equal(200);
      expect(res.data).to.have.property('workflow');
      expect(res.data).to.have.property('options');
      expect(res.data).to.have.property('exchangeData');
      expect(res.data.autoRedirectToClient).to.equal(false);
      expect(res.data.canReset).to.equal(true);
      expect(res.data.workflow.clientId).to.equal('test');
      expect(res.data.workflow.oidc.redirectUri).to.equal('https://example.com');
      expect(res.data.exchangeData.id).to.equal(exchangeId);

      await database.collections.Exchanges.deleteOne({id: exchangeId});
    });

  it('should scrub credential data when token has exchange:partial scope',
    async () => {
      const exchangeId = 'ex-partial-scope-test';
      await database.collections.Exchanges.insertOne({
        id: exchangeId,
        workflowId: 'test',
        state: 'invalid',
        step: 'default',
        sequence: 1,
        ttl: 3600,
        createdAt: new Date(),
        variables: {
          procedurePath: 'verification',
          results: {
            default: {
              verifiablePresentation: {type: ['VerifiablePresentation']},
              vpToken: 'eyJhbGciOiJFUzI1NiJ9.test.sig',
              errors: ['Verification failed']
            }
          }
        },
        oidc: {code: 'code', state: 'state'}
      });

      const token = await buildExchangeResultToken({
        exchangeId,
        workflowId: 'test',
        procedurePath: 'verification',
        scope: 'exchange:partial'
      });

      const res = await client.get(
        `${baseUrl}/context/continue?exchange_token=${
          encodeURIComponent(token)}`
      );

      expect(res.status).to.equal(200);
      expect(res.data.canReset).to.equal(false);
      expect(res.data.exchangeData).to.have.property('variables');
      expect(res.data.exchangeData.variables.results.default)
        .to.not.have.property('verifiablePresentation');
      expect(res.data.exchangeData.variables.results.default)
        .to.not.have.property('vpToken');
      expect(res.data.exchangeData.variables.results.default.errors)
        .to.eql(['Verification failed']);

      await database.collections.Exchanges.deleteOne({id: exchangeId});
    });

  it('should reject any other scoped token for view and reset', async () => {
    const exchangeId = 'ex-other-scope-reset-test';
    await database.collections.Exchanges.insertOne({
      id: exchangeId,
      workflowId: 'test',
      state: 'invalid',
      step: 'default',
      sequence: 1,
      ttl: 3600,
      createdAt: new Date(),
      variables: {procedurePath: 'verification'}
    });

    try {
      const token = await buildExchangeResultToken({
        exchangeId,
        workflowId: 'test',
        procedurePath: 'verification',
        scope: 'future:limited'
      });
      let viewError;
      try {
        await client.get(
          `${baseUrl}/context/continue?exchange_token=${
            encodeURIComponent(token)}`
        );
      } catch(error) {
        viewError = error;
      }
      expect(viewError?.status).to.equal(401);

      let resetError;
      try {
        await client.post(
          `${baseUrl}/workflows/test/exchanges/${exchangeId}/reset`, {
            headers: {Authorization: `Bearer ${token}`}
          });
      } catch(error) {
        resetError = error;
      }
      expect(resetError?.status).to.equal(401);
      const stored = await database.collections.Exchanges.findOne({
        id: exchangeId
      });
      expect(stored.state).to.equal('invalid');
    } finally {
      await database.collections.Exchanges.deleteOne({id: exchangeId});
    }
  });

  it('should withhold the real access token and pending DC API key ' +
    'material for exchange:partial scope, before and after presentation',
  async () => {
    const exchangeId = 'ex-partial-dcapi-test';
    const realAccessToken = 'super-secret-real-access-token';
    const secretPrivateKeyValue = 'd-component-should-never-leak';
    const pendingExchange = {
      id: exchangeId,
      workflowId: 'test',
      state: 'active',
      step: 'default',
      sequence: 1,
      ttl: 3600,
      createdAt: new Date(),
      accessToken: realAccessToken,
      variables: {
        procedurePath: 'verification',
        profile: '18013-7-Annex-C',
        authorizationRequest: {
          nonce: 'nonce-should-never-leak',
          state: 'authz-state-should-never-leak'
        },
        hpkeRecipientPrivateKey: {kty: 'EC', d: secretPrivateKeyValue},
        base64EncryptionInfo: 'encryption-info',
        base64DeviceRequest: 'device-request',
        dcApiRequests: [{
          profile: '18013-7-Annex-C',
          requestGroupId: 'group-1',
          material: {
            hpkeRecipientPrivateKey: {kty: 'EC', d: secretPrivateKeyValue}
          }
        }]
      },
      oidc: {code: null, state: 'oidc-state'}
    };
    await database.collections.Exchanges.insertOne(pendingExchange);

    const pendingToken = await buildExchangeResultToken({
      exchangeId,
      workflowId: 'test',
      procedurePath: 'verification',
      scope: 'exchange:partial'
    });
    const pendingRes = await client.get(
      `${baseUrl}/context/continue?exchange_token=${
        encodeURIComponent(pendingToken)}`
    );

    expect(pendingRes.status).to.equal(200);
    expect(pendingRes.data.canReset).to.equal(false);
    const pendingSerialized = JSON.stringify(pendingRes.data);
    expect(pendingSerialized).to.not.contain(realAccessToken);
    expect(pendingSerialized).to.not.contain(secretPrivateKeyValue);
    expect(pendingSerialized).to.not.contain('hpkeRecipientPrivateKey');
    expect(pendingSerialized).to.not.contain('nonce-should-never-leak');
    expect(pendingSerialized).to.not.contain('authz-state-should-never-leak');
    expect(pendingSerialized).to.not.contain('dcApiRequests');
    expect(pendingSerialized).to.not.contain('base64EncryptionInfo');
    expect(pendingSerialized).to.not.contain('base64DeviceRequest');
    // The limited token itself is echoed back as the bearer to keep
    // polling under the same restricted scope.
    expect(pendingRes.data.exchangeData.accessToken).to.equal(pendingToken);

    await database.collections.Exchanges.deleteOne({id: exchangeId});

    // After presentation: the exchange completes and an OIDC code is
    // minted (`handleVerifiedPresentation`), but this is a verification —
    // not a login — procedure, so the code is still withheld.
    await database.collections.Exchanges.insertOne({
      ...pendingExchange,
      state: 'complete',
      oidc: {code: 'minted-auth-code', state: 'oidc-state'}
    });

    const completeToken = await buildExchangeResultToken({
      exchangeId,
      workflowId: 'test',
      procedurePath: 'verification',
      scope: 'exchange:partial'
    });
    const completeRes = await client.get(
      `${baseUrl}/context/continue?exchange_token=${
        encodeURIComponent(completeToken)}`
    );

    expect(completeRes.status).to.equal(200);
    const completeSerialized = JSON.stringify(completeRes.data);
    expect(completeSerialized).to.not.contain(realAccessToken);
    expect(completeSerialized).to.not.contain(secretPrivateKeyValue);
    expect(completeSerialized).to.not.contain('minted-auth-code');
    expect(completeRes.data.exchangeData.accessToken)
      .to.equal(completeToken);

    await database.collections.Exchanges.deleteOne({id: exchangeId});
  });

  it('should include the OIDC code only for a completed login procedure ' +
    'under exchange:partial scope', async () => {
    const exchangeId = 'ex-partial-login-code-test';
    const realAccessToken = 'raw-login-access-token';
    await database.collections.Exchanges.insertOne({
      id: exchangeId,
      workflowId: 'test',
      state: 'complete',
      step: 'default',
      sequence: 1,
      ttl: 3600,
      createdAt: new Date(),
      accessToken: realAccessToken,
      variables: {procedurePath: 'login'},
      oidc: {code: 'login-auth-code', state: 'login-state'}
    });

    const token = await buildExchangeResultToken({
      exchangeId,
      workflowId: 'test',
      procedurePath: 'login',
      scope: 'exchange:partial'
    });
    const res = await client.get(
      `${baseUrl}/context/continue?exchange_token=${
        encodeURIComponent(token)}`
    );

    expect(res.status).to.equal(200);
    expect(res.data.exchangeData.oidc.code).to.equal('login-auth-code');
    expect(res.data.exchangeData.oidc.state).to.equal('login-state');
    expect(res.data.exchangeData.accessToken).to.equal(token);
    expect(JSON.stringify(res.data)).to.not.contain(realAccessToken);

    await database.collections.Exchanges.deleteOne({id: exchangeId});
  });
});
