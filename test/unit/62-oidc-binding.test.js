/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {
  computeS256Challenge, resolveAuthorizationBinding, verifyCodeVerifier
} from '../../lib/oidc-binding.js';
import expect from 'expect.js';

// RFC 7636 Appendix B test vector.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const OTHER_VERIFIER = 'Z'.repeat(43);

const optionalWorkflow = {clientId: 'rp', oidc: {}};
const idgWorkflow = {
  clientId: 'idg', oidc: {requireNonce: true, requirePkce: true}
};
const validPkce = {codeChallenge: CHALLENGE, codeChallengeMethod: 'S256'};

describe('computeS256Challenge', () => {
  it('matches the RFC 7636 Appendix B test vector', () => {
    expect(computeS256Challenge(VERIFIER)).to.equal(CHALLENGE);
  });
});

describe('resolveAuthorizationBinding: nonce', () => {
  for(const [label, nonce] of [
    ['missing', undefined],
    ['empty', ''],
    ['an array', ['a', 'b']],
    ['an object', {a: 'b'}]
  ]) {
    it(`rejects a nonce that is ${label} when required`, () => {
      const {error} = resolveAuthorizationBinding({
        workflow: idgWorkflow, nonce, ...validPkce
      });
      expect(error.error).to.equal('invalid_request');
      expect(error.error_description).to.contain('nonce');
    });
  }

  it('accepts a non-empty string nonce when required', () => {
    const result = resolveAuthorizationBinding({
      workflow: idgWorkflow, nonce: 'n-0S6_WzA2Mj', ...validPkce
    });
    expect(result.error).to.be(undefined);
  });

  it('leaves the nonce optional for other workflows', () => {
    const result = resolveAuthorizationBinding({workflow: optionalWorkflow});
    expect(result).to.eql({pkce: null});
  });
});

describe('resolveAuthorizationBinding: PKCE', () => {
  it('returns the binding for a valid S256 challenge', () => {
    const result = resolveAuthorizationBinding({
      workflow: optionalWorkflow, ...validPkce
    });
    expect(result).to.eql({pkce: validPkce});
  });

  it('rejects a missing challenge when the workflow requires PKCE', () => {
    const {error} = resolveAuthorizationBinding({
      workflow: idgWorkflow, nonce: 'n'
    });
    expect(error.error_description).to.equal(
      'code_challenge is required for this client');
  });

  for(const [label, params] of [
    ['the plain method', {codeChallenge: CHALLENGE,
      codeChallengeMethod: 'plain'}],
    ['no method', {codeChallenge: CHALLENGE}],
    ['a method but no challenge', {codeChallengeMethod: 'S256'}],
    ['a short challenge', {codeChallenge: CHALLENGE.slice(1),
      codeChallengeMethod: 'S256'}],
    ['padding in the challenge', {codeChallenge: CHALLENGE.slice(1) + '=',
      codeChallengeMethod: 'S256'}],
    ['an array challenge', {codeChallenge: [CHALLENGE, CHALLENGE],
      codeChallengeMethod: 'S256'}]
  ]) {
    it(`rejects ${label} even when PKCE is optional`, () => {
      const {error} = resolveAuthorizationBinding({
        workflow: optionalWorkflow, ...params
      });
      expect(error.error).to.equal('invalid_request');
    });
  }
});

describe('verifyCodeVerifier', () => {
  const exchange = {id: 'a', pkce: validPkce};

  it('accepts the verifier that produced the stored challenge', () => {
    expect(verifyCodeVerifier({
      exchange, workflow: idgWorkflow, codeVerifier: VERIFIER
    })).to.be(null);
  });

  it('rejects a verifier issued for a different exchange', () => {
    const other = {
      id: 'b',
      pkce: {
        codeChallenge: computeS256Challenge(OTHER_VERIFIER),
        codeChallengeMethod: 'S256'
      }
    };
    const error = verifyCodeVerifier({
      exchange: other, workflow: idgWorkflow, codeVerifier: VERIFIER
    });
    expect(error.error).to.equal('invalid_grant');
  });

  it('rejects a missing verifier', () => {
    const error = verifyCodeVerifier({exchange, workflow: optionalWorkflow});
    expect(error).to.eql({
      error: 'invalid_request',
      error_description: 'code_verifier is required'
    });
  });

  for(const [label, codeVerifier] of [
    ['too short', VERIFIER.slice(1)],
    ['too long', 'a'.repeat(129)],
    ['outside the unreserved set', VERIFIER.slice(1) + '+'],
    ['not a string', [VERIFIER]]
  ]) {
    it(`rejects a verifier that is ${label}`, () => {
      const error = verifyCodeVerifier({
        exchange, workflow: optionalWorkflow, codeVerifier
      });
      expect(error.error).to.equal('invalid_request');
    });
  }

  it('rejects an exchange without a challenge when PKCE is required', () => {
    const error = verifyCodeVerifier({
      exchange: {id: 'a'}, workflow: idgWorkflow, codeVerifier: VERIFIER
    });
    expect(error.error).to.equal('invalid_grant');
  });

  it('rejects a verifier for an exchange that had no challenge', () => {
    const error = verifyCodeVerifier({
      exchange: {id: 'a'}, workflow: optionalWorkflow, codeVerifier: VERIFIER
    });
    expect(error.error).to.equal('invalid_grant');
  });

  it('allows no PKCE at all when the workflow does not require it', () => {
    expect(verifyCodeVerifier({
      exchange: {id: 'a'}, workflow: optionalWorkflow
    })).to.be(null);
  });
});
