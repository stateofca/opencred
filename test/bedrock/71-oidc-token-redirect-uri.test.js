/*!
 * Copyright 2026 California Department of Motor Vehicles
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import * as sinon from 'sinon';
import {baseUrl} from '../mock-data.js';
import {config} from '@bedrock/core';
import {database} from '../../lib/database.js';
import {exampleKey} from '../fixtures/signingKeys.js';
import {httpClient} from '@digitalbazaar/http-client';
import https from 'node:https';

const agent = new https.Agent({rejectUnauthorized: false});
const client = httpClient.extend({agent});

const URI_A = 'https://rp.example/a';
const URI_B = 'https://rp.example/b';

// Both URIs are registered, so only the exchange binding tells them apart.
const workflow = {
  clientId: 'redirect-binding',
  clientSecret: 'redirect-binding-secret',
  type: 'native',
  query: [{type: ['VerifiableCredential']}],
  oidc: {
    redirectUri: [URI_A, URI_B],
    claims: [{name: 'name', path: 'name'}]
  }
};

function buildExchange({id, code, redirectUri}) {
  return {
    id,
    workflowId: workflow.clientId,
    state: 'complete',
    step: 'default',
    ttl: 900,
    createdAt: new Date(),
    expires: new Date(Date.now() + 900_000),
    recordExpiresAt: new Date(Date.now() + 900_000),
    oidc: {
      code, state: 'rp-state',
      ...(redirectUri ? {redirectUri} : {})
    },
    variables: {results: {default: {verifiablePresentation: {
      type: 'VerifiablePresentation',
      verifiableCredential: [{
        type: 'VerifiableCredential',
        credentialSubject: {id: 'did:example:123', name: 'Alice'}
      }]
    }}}}
  };
}

async function redeem({code, redirectUri}) {
  const params = new URLSearchParams({
    client_id: workflow.clientId,
    client_secret: workflow.clientSecret,
    grant_type: 'authorization_code',
    code
  });
  if(redirectUri !== undefined) {
    params.set('redirect_uri', redirectUri);
  }
  try {
    const result = await client.post(`${baseUrl}/token`, {
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: params.toString()
    });
    return {status: result.status, data: result.data};
  } catch(e) {
    return {status: e.status, data: e.data};
  }
}

describe('OIDC token redemption redirect_uri binding', function() {
  let workflowsStub;
  let keysStub;
  const ids = [];

  async function insert({redirectUri}) {
    const id = `redirect-binding-${ids.length}-${Date.now()}`;
    const code = `code-${id}`;
    ids.push(id);
    await database.collections.Exchanges.insertOne(
      buildExchange({id, code, redirectUri}));
    return {id, code};
  }

  before(() => {
    workflowsStub = sinon.stub(config.opencred, 'workflows').value([workflow]);
    keysStub = sinon.stub(config.opencred, 'signingKeys').value([exampleKey]);
  });

  after(async () => {
    workflowsStub.restore();
    keysStub.restore();
    await database.collections.Exchanges.deleteMany({id: {$in: ids}});
  });

  it('redeems a code once with the exact bound redirect_uri', async () => {
    const {id, code} = await insert({redirectUri: URI_A});

    const first = await redeem({code, redirectUri: URI_A});
    first.status.should.equal(200);
    first.data.id_token.should.be.a('string');

    const second = await redeem({code, redirectUri: URI_A});
    second.status.should.equal(400);
    second.data.error.should.equal('invalid_grant');
    should.not.exist(second.data.id_token);

    const stored = await database.collections.Exchanges.findOne({id});
    should.equal(stored.oidc.code, null);
    stored.oidc.redirectUri.should.equal(URI_A);
  });

  it('redeems a code bound to the second registered URI', async () => {
    const {code} = await insert({redirectUri: URI_B});

    const result = await redeem({code, redirectUri: URI_B});
    result.status.should.equal(200);
    result.data.id_token.should.be.a('string');
  });

  it('rejects a different redirect_uri that is also registered', async () => {
    const {code} = await insert({redirectUri: URI_A});

    const result = await redeem({code, redirectUri: URI_B});
    result.status.should.equal(400);
    result.data.error.should.equal('invalid_grant');
    should.not.exist(result.data.id_token);

    // A failed attempt from the other registered URI must not prevent the
    // legitimate RP from redeeming its still-bound code.
    const right = await redeem({code, redirectUri: URI_A});
    right.status.should.equal(200);
    right.data.id_token.should.be.a('string');
  });

  it('rejects a missing redirect_uri when multiple are registered',
    async () => {
      const {code} = await insert({redirectUri: URI_A});

      const result = await redeem({code});
      result.status.should.equal(400);
      result.data.error.should.equal('invalid_grant');
      should.not.exist(result.data.id_token);
    });

  it('allows omission when the workflow has one matching registered URI',
    async () => {
      const configured = workflow.oidc.redirectUri;
      workflow.oidc.redirectUri = [URI_A];
      try {
        const {id, code} = await insert({redirectUri: URI_A});
        const result = await redeem({code});
        result.status.should.equal(200);
        result.data.id_token.should.be.a('string');
        const stored = await database.collections.Exchanges.findOne({id});
        should.equal(stored.oidc.code, null);
      } finally {
        workflow.oidc.redirectUri = configured;
      }
    });

  it('rejects omission when the code is not bound to the sole URI',
    async () => {
      const configured = workflow.oidc.redirectUri;
      workflow.oidc.redirectUri = URI_A;
      try {
        for(const redirectUri of [undefined, URI_B]) {
          const {code} = await insert({redirectUri});
          const result = await redeem({code});
          result.status.should.equal(400);
          result.data.error.should.equal('invalid_grant');
          should.not.exist(result.data.id_token);
        }
      } finally {
        workflow.oidc.redirectUri = configured;
      }
    });

  it('preserves unbound code redemption with no registered URI', async () => {
    const configured = workflow.oidc.redirectUri;
    workflow.oidc.redirectUri = [];
    try {
      const {id, code} = await insert({});
      const result = await redeem({code});
      result.status.should.equal(200);
      result.data.id_token.should.be.a('string');
      const stored = await database.collections.Exchanges.findOne({id});
      should.equal(stored.oidc.code, null);
    } finally {
      workflow.oidc.redirectUri = configured;
    }
  });

  it('rejects a bound code or supplied URI with no registered URI',
    async () => {
      const configured = workflow.oidc.redirectUri;
      workflow.oidc.redirectUri = [];
      try {
        for(const [boundUri, requestUri] of [
          [URI_A, undefined],
          [undefined, URI_A]
        ]) {
          const {code} = await insert({redirectUri: boundUri});
          const result = await redeem({code, redirectUri: requestUri});
          result.status.should.equal(400);
          result.data.error.should.equal('invalid_grant');
          should.not.exist(result.data.id_token);
        }
      } finally {
        workflow.oidc.redirectUri = configured;
      }
    });

  it('rejects an exchange with no bound redirect_uri', async () => {
    const {code} = await insert({});

    const result = await redeem({code, redirectUri: URI_A});
    result.status.should.equal(400);
    result.data.error.should.equal('invalid_grant');
    should.not.exist(result.data.id_token);
  });

  it('issues one token when the same code is redeemed concurrently',
    async () => {
      const {code} = await insert({redirectUri: URI_A});

      const results = await Promise.all([
        redeem({code, redirectUri: URI_A}),
        redeem({code, redirectUri: URI_A}),
        redeem({code, redirectUri: URI_A})
      ]);
      results.filter(r => r.status === 200).should.have.length(1);
      results.filter(r => r.data?.error === 'invalid_grant')
        .should.have.length(2);
    });
});
