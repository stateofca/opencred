/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {exportJWK, generateKeyPair, importJWK, SignJWT} from 'jose';
import {
  HOLDER_MISMATCH_ERROR,
  NO_SUBJECT_ERROR
} from '../../common/holderBinding.js';
import base64url from 'base64url';
import {config} from '@bedrock/core';
import {Crypto} from '@peculiar/webcrypto';
import expect from 'expect.js';
import {generateCertificateChain} from '../utils/x509.js';
import {generateValidCredential} from '../utils/credentials.js';
import {verifySubmission} from '../../lib/workflows/common/oid4vp-shared.js';

const webcrypto = new Crypto();

const aud = 'did:web:localhost:22443';
const challenge = 'holder-binding-challenge';

const presentationDefinition = {
  id: 'test-pd',
  input_descriptors: [{
    id: 'vc',
    constraints: {
      fields: [{
        path: ['$.type'],
        filter: {
          type: 'array',
          contains: {type: 'string', const: 'UniversityDegreeCredential'}
        }
      }]
    }
  }]
};

const submission = {
  id: 'urn:uuid:sub',
  definition_id: presentationDefinition.id,
  descriptor_map: [{
    id: 'vc',
    path: '$',
    format: 'jwt_vp_json',
    path_nested: {format: 'jwt_vc_json', path: '$.verifiableCredential[0]'}
  }]
};

const workflow = {clientId: 'test', trustedCredentialIssuers: []};

const buildExchange = () => ({
  id: 'test-exchange',
  challenge,
  variables: {
    authorizationRequest: {
      client_id: aud,
      presentation_definition: presentationDefinition
    }
  }
});

const toDidJwk = publicKeyJwk =>
  `did:jwk:${base64url.encode(JSON.stringify(publicKeyJwk))}`;

async function makeDidJwkKey() {
  const {publicKey, privateKey} = await generateKeyPair(
    'ES256', {crv: 'P-256', extractable: true});
  return {did: toDidJwk(await exportJWK(publicKey)), privateKey};
}

// An issuer whose did:jwk carries an x5c (leaf only, root excluded) that
// validates against `root` in caStore, as production issuers do. A single
// certificate keeps this test independent of chain-length handling in
// checkTrust, which 225-x509-chain-trust covers.
async function makeX509Issuer() {
  const {chain, leafKeyPair} = await generateCertificateChain({length: 2});
  const root = chain.pop();
  const publicKeyJwk = await webcrypto.subtle.exportKey(
    'jwk', leafKeyPair.publicKey);
  publicKeyJwk.x5c = chain.map(cert => cert.raw.toString('base64'));
  const privateKey = await importJWK(
    await webcrypto.subtle.exportKey('jwk', leafKeyPair.privateKey), 'ES256');
  return {
    did: toDidJwk(publicKeyJwk),
    privateKey,
    rootPem: root.toString()
  };
}

async function signJwt({payload, key}) {
  return new SignJWT(payload)
    .setProtectedHeader({typ: 'JWT', alg: 'ES256', kid: `${key.did}#0`})
    .sign(key.privateKey);
}

/**
 * Builds a VC-JWT issued by `issuer` to `holder`, wrapped in a VP-JWT signed
 * by `presenter`.
 *
 * @param {object} options - Options.
 * @param {object} options.issuer - Key that signs the VC.
 * @param {object} [options.holder] - Credential subject; omit to issue a VC
 *   with no subject identifier (no `sub`, no `credentialSubject.id`).
 * @param {object} options.presenter - Key that signs the VP.
 * @param {string} [options.claimedHolderDid] - DID the presenter asserts in
 *   the VP's self-asserted `sub` and `holder` fields; defaults to its own.
 * @returns {Promise<string>} The VP-JWT.
 */
async function buildVpToken({issuer, holder, presenter, claimedHolderDid}) {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + 3600;
  const vc = generateValidCredential({
    issuerDid: issuer.did,
    holderDid: holder?.did,
    vcVersion: 1
  });
  const vcPayload = {iat, exp, iss: issuer.did, vc};
  if(holder) {
    vcPayload.sub = holder.did;
  } else {
    delete vc.credentialSubject.id;
  }
  const vcJwt = await signJwt({key: issuer, payload: vcPayload});
  const asserted = claimedHolderDid ?? presenter.did;
  return signJwt({
    key: presenter,
    payload: {
      iat, exp,
      iss: presenter.did,
      sub: asserted,
      aud,
      nonce: challenge,
      vp: {
        '@context': ['https://www.w3.org/2018/credentials/v1'],
        type: ['VerifiablePresentation'],
        holder: asserted,
        verifiableCredential: [vcJwt]
      }
    }
  });
}

const verify = vp_token => verifySubmission({
  workflow, vp_token, submission, exchange: buildExchange()
});

describe('OID4VP jwt_vp_json holder binding', function() {
  let issuer;
  let holder;
  let attacker;
  let originalCaStore;
  let originalAuditEnable;

  before(async function() {
    [issuer, holder, attacker] = await Promise.all([
      makeDidJwkKey(), makeDidJwkKey(), makeDidJwkKey()
    ]);
    originalCaStore = config.opencred.caStore;
    // Disable audit so no DID document history write is attempted.
    if(config.opencred.audit) {
      originalAuditEnable = config.opencred.audit.enable;
      config.opencred.audit.enable = false;
    }
  });

  after(function() {
    config.opencred.caStore = originalCaStore;
    if(config.opencred.audit) {
      config.opencred.audit.enable = originalAuditEnable;
    }
  });

  describe('without a CA store', function() {
    // These keys carry no x5c chain, so skip the x509 branch.
    beforeEach(function() {
      config.opencred.caStore = [];
    });

    it('accepts a VP signed by the credential subject (control)',
      async function() {
        const result = await verify(await buildVpToken({
          issuer, holder, presenter: holder
        }));
        expect(result.errors).to.eql([]);
        expect(result.verified).to.be(true);
      });

    it('rejects a VP signed by a key other than the credential subject',
      async function() {
        const result = await verify(await buildVpToken({
          issuer, holder, presenter: attacker
        }));
        expect(result.verified).to.be(false);
        expect(result.errors).to.eql([HOLDER_MISMATCH_ERROR]);
      });

    it('rejects a VP whose signer claims the subject in self-asserted fields',
      async function() {
        // The attacker signs with its own key but puts the holder's DID in
        // the VP `sub` and `holder`. Binding must use the verified signer,
        // not these fields.
        const result = await verify(await buildVpToken({
          issuer, holder, presenter: attacker,
          claimedHolderDid: holder.did
        }));
        expect(result.verified).to.be(false);
        expect(result.errors).to.eql([HOLDER_MISMATCH_ERROR]);
      });

    it('rejects a VC that has no subject identifier', async function() {
      // With no `sub` and no `credentialSubject.id`, the credential cannot be
      // bound to any holder and would be a bearer token.
      const result = await verify(await buildVpToken({
        issuer, presenter: attacker
      }));
      expect(result.verified).to.be(false);
      expect(result.errors).to.eql([NO_SUBJECT_ERROR]);
    });
  });

  describe('with a CA store and an x5c-chained issuer', function() {
    let x509Issuer;

    before(async function() {
      x509Issuer = await makeX509Issuer();
    });

    beforeEach(function() {
      config.opencred.caStore = [x509Issuer.rootPem];
    });

    it('accepts a VP signed by the credential subject (control)',
      async function() {
        const result = await verify(await buildVpToken({
          issuer: x509Issuer, holder, presenter: holder
        }));
        expect(result.errors).to.eql([]);
        expect(result.verified).to.be(true);
      });

    it('rejects an issuer whose chain does not reach the CA store (sanity)',
      async function() {
        // Proves the x509 branch runs in this block, so the holder-binding
        // case below is evaluated with chain validation in effect.
        const otherIssuer = await makeX509Issuer();
        const result = await verify(await buildVpToken({
          issuer: otherIssuer, holder, presenter: holder
        }));
        expect(result.verified).to.be(false);
      });

    it('rejects a VP signed by a key other than the credential subject',
      async function() {
        const result = await verify(await buildVpToken({
          issuer: x509Issuer, holder, presenter: attacker
        }));
        expect(result.verified).to.be(false);
        expect(result.errors).to.eql([HOLDER_MISMATCH_ERROR]);
      });
  });
});
