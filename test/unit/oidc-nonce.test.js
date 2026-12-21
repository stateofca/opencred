/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

/*
 * Regression test for OIDC `nonce` support in `jwtFromExchange`
 * (common/oidc.js). The request `nonce`, captured onto `exchange.oidc.nonce`,
 * must be echoed into the id_token payload when present (and omitted when
 * absent). Without it, standards-compliant RPs reject the id_token (IDX21320).
 */
import {BaseWorkflowService} from '../../lib/workflows/base.js';
import {config} from '@bedrock/core';
import crypto from 'node:crypto';
import expect from 'expect.js';
import {jwtFromExchange} from '../../common/oidc.js';

const SIGNING_KEY_ID = 'test-id-token-key';
const BASE_URI = 'https://verifier.example.gov';
const CLIENT_ID = 'test-oidc-client';

function buildExchange({nonce} = {}) {
  const credential = {
    id: 'did:example:subject',
    credentialSubject: {id: 'did:example:subject', userEmail: 'a@b.com'}
  };
  return {
    step: 'step1',
    oidc: {...(nonce !== undefined ? {nonce} : {})},
    variables: {
      results: {
        step1: {
          verifiablePresentation: {verifiableCredential: [credential]}
        }
      }
    }
  };
}

const workflow = {
  clientId: CLIENT_ID,
  oidc: {claims: [{name: 'email', path: 'userEmail'}]}
};

function decodeJwtPayload(jwt) {
  const [, payloadB64] = jwt.split('.');
  return JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
}

describe('createExchangeMiddleware (OIDC nonce)', () => {
  async function captureOidc({query, body}) {
    const service = new BaseWorkflowService();
    let oidc;
    service.createWorkflowSpecificExchange = async variables => {
      oidc = variables.oidc;
    };
    const req = {workflow, query, body};
    await service.createExchangeMiddleware(req, {}, () => {});
    return oidc;
  }

  it('ignores repeated nonce query parameters', async () => {
    const oidc = await captureOidc({query: {nonce: ['a', 'b']}});
    expect(oidc).to.not.have.property('nonce');
  });

  it('ignores a non-string body nonce', async () => {
    const oidc = await captureOidc({body: {nonce: {value: 'a'}}});
    expect(oidc).to.not.have.property('nonce');
  });

  it('prefers the query nonce and otherwise uses the body nonce', async () => {
    const body = {nonce: 'body-nonce'};
    const query = {nonce: 'query-nonce'};
    expect((await captureOidc({query, body})).nonce).to.equal('query-nonce');
    expect((await captureOidc({body})).nonce).to.equal('body-nonce');
  });
});

describe('jwtFromExchange (OIDC nonce echo)', () => {
  before(() => {
    // Throwaway P-256 (ES256) signing key so jwtFromExchange can sign.
    const {privateKey} = crypto.generateKeyPairSync('ec', {
      namedCurve: 'P-256'
    });
    const privateKeyPem = privateKey.export({type: 'pkcs8', format: 'pem'});
    config.server = config.server ?? {};
    config.server.baseUri = BASE_URI;
    config.opencred = config.opencred ?? {};
    config.opencred.signingKeys = [{
      type: 'ES256',
      id: SIGNING_KEY_ID,
      privateKeyPem,
      purpose: ['authorization_request', 'id_token']
    }];
  });

  it('echoes the OIDC nonce into the id_token when present', async () => {
    const jwt = await jwtFromExchange(
      buildExchange({nonce: 'nonce-abc-123'}), workflow);
    const payload = decodeJwtPayload(jwt);
    expect(payload.nonce).to.equal('nonce-abc-123');
  });

  it('keeps the request nonce over a workflow claim named nonce', async () => {
    const jwt = await jwtFromExchange(buildExchange({nonce: 'request-nonce'}), {
      ...workflow,
      oidc: {claims: [{name: 'nonce', path: 'userEmail'}]}
    });
    expect(decodeJwtPayload(jwt).nonce).to.equal('request-nonce');
  });

  it('omits nonce from the id_token when not on the exchange', async () => {
    const jwt = await jwtFromExchange(buildExchange(), workflow);
    const payload = decodeJwtPayload(jwt);
    expect(payload).to.not.have.property('nonce');
  });

  it('omits a non-string nonce on an existing exchange', async () => {
    const jwt = await jwtFromExchange(
      buildExchange({nonce: ['a', 'b']}), workflow);
    expect(decodeJwtPayload(jwt)).to.not.have.property('nonce');
  });
});
