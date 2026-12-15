/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

/*
 * End-to-end checks of the nonce requirement and PKCE binding across
 * /context/login, exchange creation, and /token, against the test database.
 */
import * as sinon from 'sinon';
import {importSPKI, jwtVerify} from 'jose';
import {baseUrl} from '../mock-data.js';
import {computeS256Challenge} from '../../lib/oidc-binding.js';
import {config} from '@bedrock/core';
import crypto from 'node:crypto';
import {database} from '../../lib/database.js';
import {exampleKey} from '../fixtures/signingKeys.js';
import expect from 'expect.js';
import {httpClient} from '@digitalbazaar/http-client';
import https from 'node:https';

const agent = new https.Agent({rejectUnauthorized: false});
const client = httpClient.extend({agent});

const REDIRECT_URI = 'https://idg.example.gov/signin-opencred';

const baseOidcWorkflow = {
  type: 'native',
  query: [{type: ['VerifiableCredential']}],
  oidc: {
    redirectUri: [REDIRECT_URI],
    claims: [{name: 'name', path: 'name'}]
  }
};
const idgWorkflow = {
  ...baseOidcWorkflow,
  clientId: 'idg',
  clientSecret: 'idgsecret',
  oidc: {...baseOidcWorkflow.oidc, requireNonce: true, requirePkce: true}
};
const optionalWorkflow = {
  ...baseOidcWorkflow,
  clientId: 'legacy',
  clientSecret: 'legacysecret'
};

const newVerifier = () => crypto.randomBytes(32).toString('base64url');
const newCode = () => crypto.randomBytes(16).toString('hex');

function loginUrl({clientId = 'idg', nonce, codeChallenge, method} = {}) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: 'openid',
    response_type: 'code',
    state: 'xyz'
  });
  for(const [key, value] of [
    ['nonce', nonce],
    ['code_challenge', codeChallenge],
    ['code_challenge_method', method]
  ]) {
    for(const v of [value].flat()) {
      if(v !== undefined) {
        params.append(key, v);
      }
    }
  }
  return `${baseUrl}/context/login?${params}`;
}

async function getStatus(url) {
  try {
    const res = await client.get(url);
    return {status: res.status, data: res.data};
  } catch(e) {
    return {status: e.status, data: e.data};
  }
}

async function redeem({workflow = idgWorkflow, code, codeVerifier} = {}) {
  const body = new URLSearchParams({
    client_id: workflow.clientId,
    client_secret: workflow.clientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI
  });
  if(codeVerifier !== undefined) {
    body.set('code_verifier', codeVerifier);
  }
  try {
    const res = await client.post(`${baseUrl}/token`, {
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: body.toString()
    });
    return {status: res.status, data: res.data};
  } catch(e) {
    return {status: e.status, data: e.data};
  }
}

// Stand-in for a wallet presentation: marks the exchange complete and issues
// a code the same way the completion paths do.
async function completeExchange({id, code}) {
  await database.collections.Exchanges.updateOne({id}, {$set: {
    state: 'complete',
    'oidc.code': code,
    variables: {results: {default: {verifiablePresentation: {
      type: 'VerifiablePresentation',
      verifiableCredential: [{
        type: 'VerifiableCredential',
        credentialSubject: {id: 'did:example:123', name: 'Alice'}
      }]
    }}}}
  }});
}

async function insertCompletedExchange({workflow = idgWorkflow, pkce} = {}) {
  const id = newCode();
  const code = newCode();
  await database.collections.Exchanges.insertOne({
    id,
    workflowId: workflow.clientId,
    state: 'pending',
    step: 'default',
    sequence: 0,
    ttl: 900,
    createdAt: new Date(),
    expires: new Date(Date.now() + 900_000),
    oidc: {
      code: null, state: 'xyz', nonce: 'nonce-1', redirectUri: REDIRECT_URI
    },
    ...(pkce ? {pkce} : {})
  });
  await completeExchange({id, code});
  return {id, code};
}

function s256(verifier) {
  return {codeChallenge: computeS256Challenge(verifier),
    codeChallengeMethod: 'S256'};
}

describe('OIDC nonce requirement and PKCE binding', function() {
  before(() => {
    this.workflowsStub = sinon.stub(config.opencred, 'workflows')
      .value([idgWorkflow, optionalWorkflow]);
    this.keysStub = sinon.stub(config.opencred, 'signingKeys')
      .value([exampleKey]);
  });

  after(() => {
    this.workflowsStub.restore();
    this.keysStub.restore();
  });

  describe('/context/login', () => {
    const challenge = computeS256Challenge(newVerifier());

    for(const [label, nonce] of [
      ['no nonce', undefined],
      ['an empty nonce', ''],
      ['a repeated (non-string) nonce', ['a', 'b']]
    ]) {
      it(`rejects ${label} for the IDG workflow`, async () => {
        const {status, data} = await getStatus(loginUrl({
          nonce, codeChallenge: challenge, method: 'S256'
        }));
        expect(status).to.equal(400);
        expect(data.error).to.equal('invalid_request');
        expect(data.error_description).to.contain('nonce');
      });
    }

    it('rejects a missing code_challenge for the IDG workflow', async () => {
      const {status, data} = await getStatus(loginUrl({nonce: 'n-1'}));
      expect(status).to.equal(400);
      expect(data.error_description).to.equal(
        'code_challenge is required for this client');
    });

    it('rejects the plain challenge method', async () => {
      const {status, data} = await getStatus(loginUrl({
        nonce: 'n-1', codeChallenge: challenge, method: 'plain'
      }));
      expect(status).to.equal(400);
      expect(data.error_description).to.equal(
        'code_challenge_method must be "S256"');
    });

    it('stores the nonce and challenge for a valid request', async () => {
      const {status, data} = await getStatus(loginUrl({
        nonce: 'n-1', codeChallenge: challenge, method: 'S256'
      }));
      expect(status).to.equal(200);
      const stored = await database.collections.Exchanges.findOne(
        {id: data.exchangeData.id});
      expect(stored.oidc.nonce).to.equal('n-1');
      expect(stored.pkce).to.eql(
        {codeChallenge: challenge, codeChallengeMethod: 'S256'});
    });

    it('keeps nonce and PKCE optional for other workflows', async () => {
      const {status, data} = await getStatus(
        loginUrl({clientId: 'legacy'}));
      expect(status).to.equal(200);
      const stored = await database.collections.Exchanges.findOne(
        {id: data.exchangeData.id});
      expect(stored.pkce).to.be(undefined);
    });
  });

  it('requires a nonce when an exchange is created through the API',
    async () => {
      let err;
      try {
        await client.post(`${baseUrl}/workflows/idg/exchanges`, {
          headers: {
            authorization: 'Basic ' +
              Buffer.from('idg:idgsecret').toString('base64')
          },
          json: {}
        });
      } catch(e) {
        err = e;
      }
      expect(err.status).to.equal(400);
      expect(err.data.error_description).to.contain('nonce');
    });

  it('completes the authorization-code flow with a valid S256 verifier',
    async () => {
      const verifier = newVerifier();
      const login = await getStatus(loginUrl({
        nonce: 'nonce-e2e',
        codeChallenge: computeS256Challenge(verifier),
        method: 'S256'
      }));
      expect(login.status).to.equal(200);
      const code = newCode();
      await completeExchange({id: login.data.exchangeData.id, code});

      const {status, data} = await redeem({code, codeVerifier: verifier});
      expect(status).to.equal(200);
      const key = await importSPKI(exampleKey.publicKeyPem, 'RS256');
      const {payload} = await jwtVerify(data.id_token, key);
      expect(payload.nonce).to.equal('nonce-e2e');
      expect(payload.name).to.equal('Alice');
    });

  describe('/token', () => {
    it('rejects a wrong verifier without consuming the code', async () => {
      const verifier = newVerifier();
      const {code} = await insertCompletedExchange({pkce: s256(verifier)});

      const wrong = await redeem({code, codeVerifier: newVerifier()});
      expect(wrong.status).to.equal(400);
      expect(wrong.data.error).to.equal('invalid_grant');

      const right = await redeem({code, codeVerifier: verifier});
      expect(right.status).to.equal(200);
    });

    it('rejects a missing verifier', async () => {
      const {code} = await insertCompletedExchange(
        {pkce: s256(newVerifier())});
      const {status, data} = await redeem({code});
      expect(status).to.equal(400);
      expect(data.error_description).to.equal('code_verifier is required');
    });

    it('rejects a malformed verifier', async () => {
      const {code} = await insertCompletedExchange(
        {pkce: s256(newVerifier())});
      const {status, data} = await redeem({code, codeVerifier: 'short'});
      expect(status).to.equal(400);
      expect(data.error_description).to.equal('code_verifier is malformed');
    });

    it('rejects a reused code and verifier', async () => {
      const verifier = newVerifier();
      const {code} = await insertCompletedExchange({pkce: s256(verifier)});
      expect((await redeem({code, codeVerifier: verifier})).status)
        .to.equal(200);
      const reuse = await redeem({code, codeVerifier: verifier});
      expect(reuse.status).to.equal(400);
      expect(reuse.data.error).to.equal('invalid_grant');
    });

    it('redeems a code only once under concurrent requests', async () => {
      const verifier = newVerifier();
      const {code} = await insertCompletedExchange({pkce: s256(verifier)});
      const results = await Promise.all(Array.from({length: 5},
        () => redeem({code, codeVerifier: verifier})));
      const statuses = results.map(r => r.status).sort();
      expect(statuses).to.eql([200, 400, 400, 400, 400]);
    });

    it('rejects a verifier from another exchange', async () => {
      const verifierA = newVerifier();
      await insertCompletedExchange({pkce: s256(verifierA)});
      const {code: codeB} = await insertCompletedExchange(
        {pkce: s256(newVerifier())});
      const {status, data} = await redeem(
        {code: codeB, codeVerifier: verifierA});
      expect(status).to.equal(400);
      expect(data.error_description).to.equal('code_verifier does not match');
    });

    it('rejects a code issued without a challenge when PKCE is required',
      async () => {
        const {code} = await insertCompletedExchange();
        const {status, data} = await redeem(
          {code, codeVerifier: newVerifier()});
        expect(status).to.equal(400);
        expect(data.error_description).to.equal(
          'code was not issued with a code_challenge');
      });

    it('redeems without PKCE for a workflow that does not require it',
      async () => {
        const {code} = await insertCompletedExchange(
          {workflow: optionalWorkflow});
        const {status} = await redeem({workflow: optionalWorkflow, code});
        expect(status).to.equal(200);
      });

    it('rejects a verifier when the exchange had no challenge', async () => {
      const {code} = await insertCompletedExchange(
        {workflow: optionalWorkflow});
      const {status, data} = await redeem({
        workflow: optionalWorkflow, code, codeVerifier: newVerifier()
      });
      expect(status).to.equal(400);
      expect(data.error).to.equal('invalid_grant');
    });
  });

  it('advertises S256 in discovery metadata', async () => {
    const {data} = await client.get(
      `${baseUrl}/.well-known/openid-configuration`);
    expect(data.code_challenge_methods_supported).to.eql(['S256']);
  });
});
