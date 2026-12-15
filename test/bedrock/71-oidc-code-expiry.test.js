/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import * as sinon from 'sinon';
import {
  consumeAuthorizationCode, isExchangeUnexpired
} from '../../lib/oidc.js';
import {baseUrl} from '../mock-data.js';
import {config} from '@bedrock/core';
import {createId} from '../../common/utils.js';
import {database} from '../../lib/database.js';
import {exampleKey} from '../fixtures/signingKeys.js';
import {httpClient} from '@digitalbazaar/http-client';
import https from 'node:https';

const agent = new https.Agent({rejectUnauthorized: false});
const client = httpClient.extend({agent});

const workflow = {
  clientId: 'code-expiry-test',
  clientSecret: 'code-expiry-secret',
  type: 'native',
  query: [{type: ['VerifiableCredential']}],
  oidc: {
    redirectUri: ['https://example.com'],
    idTokenExpirySeconds: 3600,
    claims: [{name: 'name', path: 'name'}]
  }
};

// Exchange records stay in the database until `recordExpiresAt`, which is
// later than `expires`. Every exchange here keeps a future
// `recordExpiresAt` so the record is still findable by its code.
async function insertCompleteExchange({expires}) {
  const code = await createId();
  const exchange = {
    id: await createId(),
    workflowId: workflow.clientId,
    state: 'complete',
    step: 'default',
    ttl: 900,
    createdAt: new Date(Date.now() - 900000),
    recordExpiresAt: new Date(Date.now() + 86400000),
    oidc: {code, state: 'rp-state', redirectUri: 'https://example.com'},
    variables: {
      results: {
        default: {
          verifiablePresentation: {
            type: 'VerifiablePresentation',
            verifiableCredential: [{
              type: 'VerifiableCredential',
              credentialSubject: {id: 'did:example:123', name: 'Alice'}
            }]
          }
        }
      }
    }
  };
  if(expires !== undefined) {
    exchange.expires = expires;
  }
  await database.collections.Exchanges.insertOne({...exchange});
  return exchange;
}

async function redeem(code) {
  try {
    return await client.post(`${baseUrl}/token`, {
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: `client_id=${workflow.clientId}` +
        `&client_secret=${workflow.clientSecret}` +
        `&grant_type=authorization_code&code=${code}` +
        '&redirect_uri=https%3A%2F%2Fexample.com&scope=openid'
    });
  } catch(e) {
    return e;
  }
}

async function storedCode(exchange) {
  const stored = await database.collections.Exchanges.findOne(
    {id: exchange.id});
  return stored.oidc.code;
}

describe('OIDC authorization code expiry', function() {
  let workflowsStub;
  let signingKeysStub;

  before(function() {
    workflowsStub = sinon.stub(config.opencred, 'workflows').value(
      [workflow]);
    signingKeysStub = sinon.stub(config.opencred, 'signingKeys').value(
      [exampleKey]);
  });

  after(function() {
    workflowsStub.restore();
    signingKeysStub.restore();
  });

  it('rejects a code whose exchange expired before record cleanup',
    async function() {
      const exchange = await insertCompleteExchange({
        expires: new Date(Date.now() - 60000)
      });

      const result = await redeem(exchange.oidc.code);

      result.status.should.equal(400);
      result.data.error.should.equal('invalid_grant');
      should.not.exist(result.data.id_token);
      (await storedCode(exchange)).should.equal(exchange.oidc.code);
    });

  it('rejects a code whose exchange has no expiry', async function() {
    const exchange = await insertCompleteExchange({expires: undefined});

    const result = await redeem(exchange.oidc.code);

    result.status.should.equal(400);
    result.data.error.should.equal('invalid_grant');
    should.not.exist(result.data.id_token);
  });

  it('rejects a code whose exchange expiry is not a valid date',
    async function() {
      const exchange = await insertCompleteExchange({expires: 'not-a-date'});

      const result = await redeem(exchange.oidc.code);

      result.status.should.equal(400);
      result.data.error.should.equal('invalid_grant');
      should.not.exist(result.data.id_token);
    });

  it('redeems an unexpired code exactly once', async function() {
    const exchange = await insertCompleteExchange({
      expires: new Date(Date.now() + 60000)
    });

    const first = await redeem(exchange.oidc.code);
    first.status.should.equal(200);
    first.data.id_token.should.be.a('string');
    should.not.exist(await storedCode(exchange));

    const second = await redeem(exchange.oidc.code);
    second.status.should.equal(400);
    second.data.error.should.equal('invalid_grant');
    should.not.exist(second.data.id_token);
  });

  it('does not consume a code that expires after validation',
    async function() {
      const expires = new Date(Date.now() + 60000);
      const exchange = await insertCompleteExchange({expires});
      const validatedAt = new Date(expires.getTime() - 1);
      const consumedAt = new Date(expires.getTime() + 1);

      isExchangeUnexpired({exchange, now: validatedAt}).should.equal(true);
      const consumed = await consumeAuthorizationCode({
        exchange, code: exchange.oidc.code, now: consumedAt
      });

      consumed.should.equal(false);
      (await storedCode(exchange)).should.equal(exchange.oidc.code);
    });
});
