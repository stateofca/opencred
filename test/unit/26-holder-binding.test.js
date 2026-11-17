/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {
  checkHolderBinding,
  credentialSubjectIds
} from '../../common/holderBinding.js';
import base64url from 'base64url';
import expect from 'expect.js';

const jwk = {kty: 'EC', crv: 'P-256', x: 'xValue', y: 'yValue'};
const didJwk = key => `did:jwk:${base64url.encode(JSON.stringify(key))}`;
const holder = didJwk(jwk);
const other = didJwk({...jwk, x: 'otherX'});

describe('credentialSubjectIds', () => {
  it('collects the JWT `sub` claim', () => {
    expect(credentialSubjectIds({vcPayload: {sub: holder}})).to.eql([holder]);
  });

  it('collects `credentialSubject.id` from an object or an array', () => {
    expect(credentialSubjectIds({
      vc: {credentialSubject: {id: holder}}
    })).to.eql([holder]);
    expect(credentialSubjectIds({
      vc: {credentialSubject: [{id: holder}, {id: other}]}
    })).to.eql([holder, other]);
  });

  it('de-duplicates `sub` and `credentialSubject.id`', () => {
    expect(credentialSubjectIds({
      vcPayload: {sub: holder}, vc: {credentialSubject: {id: holder}}
    })).to.eql([holder]);
  });

  it('returns an empty list when the credential names no subject', () => {
    expect(credentialSubjectIds({
      vcPayload: {}, vc: {credentialSubject: {name: 'x'}}
    })).to.eql([]);
  });
});

describe('checkHolderBinding', () => {
  it('binds when the signer DID equals the subject DID', () => {
    expect(checkHolderBinding({
      subjectIds: [holder], signerDid: holder
    })).to.eql({bound: true});
  });

  it('ignores a key fragment on either side', () => {
    expect(checkHolderBinding({
      subjectIds: [`${holder}#0`], signerDid: `${holder}#0`
    }).bound).to.be(true);
    expect(checkHolderBinding({
      subjectIds: [holder], signerDid: `${holder}#0`
    }).bound).to.be(true);
  });

  it('binds a did:jwk subject to a signer holding the same key', () => {
    // Same key, different JSON member order, so the DID strings differ.
    const reordered = didJwk(
      {y: 'yValue', x: 'xValue', crv: 'P-256', kty: 'EC'});
    expect(reordered).to.not.be(holder);
    expect(checkHolderBinding({
      subjectIds: [reordered], signerDid: holder, signerJwk: jwk
    }).bound).to.be(true);
  });

  it('rejects a signer that is not the subject', () => {
    expect(checkHolderBinding({
      subjectIds: [holder], signerDid: other,
      signerJwk: {...jwk, x: 'otherX'}
    })).to.eql({
      bound: false,
      error: 'Presentation signer does not match credential subject'
    });
  });

  it('rejects a credential with no subject identifier', () => {
    expect(checkHolderBinding({
      subjectIds: [], signerDid: holder, signerJwk: jwk
    })).to.eql({
      bound: false,
      error: 'Credential has no subject identifier'
    });
  });

  it('rejects when the signer is unknown', () => {
    expect(checkHolderBinding({
      subjectIds: [holder]
    }).bound).to.be(false);
  });
});
