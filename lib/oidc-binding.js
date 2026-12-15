/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import crypto from 'node:crypto';

/**
 * Code challenge methods accepted at authorization (RFC 7636). `plain` is
 * deliberately excluded: it offers no protection if the authorization
 * request is observed.
 */
export const SUPPORTED_CODE_CHALLENGE_METHODS = ['S256'];

// An S256 challenge is the unpadded base64url encoding of a SHA-256 digest,
// which is always exactly 43 characters.
const S256_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
// RFC 7636 section 4.1: 43 to 128 characters from the unreserved set.
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;

function _error(error, description) {
  return {error, error_description: description};
}

/**
 * Validate the nonce and PKCE parameters of a request that creates an
 * exchange, according to the workflow's `oidc.requireNonce` and
 * `oidc.requirePkce` settings.
 *
 * A PKCE challenge is validated whenever one is supplied, even when the
 * workflow does not require PKCE, so any client that opts in is held to it
 * at the token endpoint.
 *
 * @param {object} options - Options hashmap.
 * @param {object} [options.workflow] - Workflow the exchange is created for.
 * @param {*} [options.nonce] - The `nonce` request parameter.
 * @param {*} [options.codeChallenge] - The `code_challenge` parameter.
 * @param {*} [options.codeChallengeMethod] - The `code_challenge_method`
 *   parameter.
 * @returns {{error: object}|{pkce: object|null}} An OAuth error body to send
 *   with a 400 status, or the PKCE binding to store on the exchange (null
 *   when the client sent no challenge).
 */
export function resolveAuthorizationBinding({
  workflow, nonce, codeChallenge, codeChallengeMethod
} = {}) {
  if(workflow?.oidc?.requireNonce &&
    (typeof nonce !== 'string' || nonce.length === 0)) {
    return {error: _error('invalid_request',
      'nonce is required for this client and must be a non-empty string')};
  }

  if(codeChallenge === undefined && codeChallengeMethod === undefined) {
    if(workflow?.oidc?.requirePkce) {
      return {error: _error('invalid_request',
        'code_challenge is required for this client')};
    }
    return {pkce: null};
  }
  if(!SUPPORTED_CODE_CHALLENGE_METHODS.includes(codeChallengeMethod)) {
    return {error: _error('invalid_request',
      'code_challenge_method must be "S256"')};
  }
  if(typeof codeChallenge !== 'string' ||
    !S256_CHALLENGE_PATTERN.test(codeChallenge)) {
    return {error: _error('invalid_request',
      'code_challenge must be a base64url-encoded SHA-256 digest')};
  }
  return {pkce: {codeChallenge, codeChallengeMethod}};
}

/**
 * Compute the S256 code challenge for a code verifier (RFC 7636 4.2).
 *
 * @param {string} codeVerifier - The code verifier.
 * @returns {string} Unpadded base64url SHA-256 digest of the verifier.
 */
export function computeS256Challenge(codeVerifier) {
  return crypto.createHash('sha256').update(codeVerifier, 'ascii')
    .digest('base64url');
}

/**
 * Check the `code_verifier` sent to the token endpoint against the PKCE
 * binding stored on the exchange.
 *
 * Rejects a verifier when the exchange has no challenge, so a client cannot
 * downgrade to a flow without PKCE (RFC 9700 section 2.1.1), and rejects any
 * exchange without a challenge when the workflow requires PKCE.
 *
 * @param {object} options - Options hashmap.
 * @param {object} options.exchange - Exchange the code belongs to.
 * @param {object} [options.workflow] - Workflow of the authenticated client.
 * @param {*} [options.codeVerifier] - The `code_verifier` parameter.
 * @returns {object|null} An OAuth error body to send with a 400 status, or
 *   null when the verifier is acceptable.
 */
export function verifyCodeVerifier({exchange, workflow, codeVerifier} = {}) {
  const pkce = exchange?.pkce;
  if(!pkce?.codeChallenge) {
    if(workflow?.oidc?.requirePkce) {
      return _error('invalid_grant',
        'code was not issued with a code_challenge');
    }
    if(codeVerifier !== undefined) {
      return _error('invalid_grant',
        'code_verifier supplied but the authorization request had no ' +
        'code_challenge');
    }
    return null;
  }

  if(codeVerifier === undefined) {
    return _error('invalid_request', 'code_verifier is required');
  }
  if(typeof codeVerifier !== 'string' ||
    !CODE_VERIFIER_PATTERN.test(codeVerifier)) {
    return _error('invalid_request', 'code_verifier is malformed');
  }
  if(pkce.codeChallengeMethod !== 'S256') {
    return _error('invalid_grant', 'Unsupported code_challenge_method');
  }
  const expected = Buffer.from(pkce.codeChallenge);
  const actual = Buffer.from(computeS256Challenge(codeVerifier));
  if(expected.length !== actual.length ||
    !crypto.timingSafeEqual(expected, actual)) {
    return _error('invalid_grant', 'code_verifier does not match');
  }
  return null;
}
