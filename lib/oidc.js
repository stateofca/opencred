/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import crypto from 'node:crypto';

import {
  getRegisteredRedirectUris, isAllowedRedirectUri
} from './redirect-uri.js';
import {
  SUPPORTED_CODE_CHALLENGE_METHODS, verifyCodeVerifier
} from './oidc-binding.js';
import {config} from '@bedrock/core';
import {database} from './database.js';
import {jwtFromExchange} from '../common/oidc.js';
import {logger} from './logger.js';
import {resolveExchangeExpires} from './workflows/base.js';

/**
 * Middleware for OIDC that validates requests prior to more in-depth
 * processing. Validates redirect_uri and scope parameters.
 *
 * @param {object} req - Express request object.
 * @param {object} res - Express response object.
 * @param {Function} next - Express next middleware function.
 */
export const validateOidcLoginMiddleware = async (req, res, next) => {
  // Validate Redirect URI is permitted
  if(!req.query.redirect_uri) {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: 'redirect_uri is required'
    });
    return;
  } else if(!isAllowedRedirectUri({
    workflow: req.workflow,
    redirectUri: req.query.redirect_uri
  })) {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: 'Unknown redirect_uri'
    });
    return;
  }

  // Validate scope is openid only.
  if(!req.query.scope) {
    res.status(400).send({
      error: 'invalid_scope',
      error_description: 'scope is required'
    });
    return;
  } else if(req.query.scope !== 'openid') {
    res.status(400).send({
      error: 'invalid_scope',
      error_description: 'scope must be "openid"'
    });
    return;
  }

  next();
};

/**
 * Check whether an exchange's authorization code may still be redeemed.
 * A missing or unparseable `expires` is treated as expired so a code is
 * never redeemable without a known deadline.
 *
 * @param {object} options - Options hashmap.
 * @param {object} options.exchange - Exchange document.
 * @param {Date} options.now - Current time.
 * @returns {boolean} True when the exchange has a valid, future expiry.
 */
export function isExchangeUnexpired({exchange, now}) {
  const expires = resolveExchangeExpires({exchange});
  return expires !== null && expires.getTime() > now.getTime();
}

/**
 * Atomically consume an authorization code. The update only matches while
 * the exchange still holds this code, is complete, and has not expired, so
 * a concurrent redemption or an expiry between validation and consumption
 * leaves the code unconsumed and the caller must not issue a token. Legacy
 * workflows with no registered URI may only consume an unbound code.
 *
 * @param {object} options - Options hashmap.
 * @param {object} options.exchange - Exchange document read during
 *   validation.
 * @param {string} options.code - Authorization code being redeemed.
 * @param {string} [options.redirectUri] - Redirect URI, when configured.
 * @param {Date} options.now - Current time.
 * @returns {Promise<boolean>} True when this call consumed the code.
 */
export async function consumeAuthorizationCode(
  {exchange, code, redirectUri, now}
) {
  const result = await database.collections.Exchanges.updateOne({
    id: exchange.id,
    'oidc.code': code,
    'oidc.redirectUri': redirectUri === undefined ?
      {$exists: false} : redirectUri,
    state: 'complete',
    expires: {$gt: now}
  }, {
    $set: {
      'oidc.code': null
    }
  });
  return result.modifiedCount === 1;
}

export const exchangeCodeForToken = async (req, res) => {
  // Client ID and Secret should be validated by ResolveClientMiddleware
  const workflow = req.workflow;
  if(!workflow) {
    res.status(500).send(
      {message: 'Unexpected server error. No registered client attached.'}
    );
    return;
  }

  // Validate code is present
  if(!req.body.code || typeof req.body.code !== 'string') {
    res.status(400).send({message: 'code is required'});
    return;
  }

  // Validate grant type
  if(!req.body.grant_type) {
    res.status(400).send({message: 'grant_type is required'});
    return;
  } else if(req.body.grant_type !== 'authorization_code') {
    res.status(400).send(
      {
        error: 'unsupported_grant_type',
        error_description: 'Invalid grant_type. Use authorization_code'}
    );
    return;
  }

  // A client with one registered URI may omit it at the token endpoint. Use
  // that URI only when unambiguous; the exchange must still be bound to it.
  // A workflow with no registered URI retains its legacy unbound-code path.
  const registered = getRegisteredRedirectUris({workflow});
  let redirectUri = req.body.redirect_uri;
  if(redirectUri === undefined && registered.length === 1) {
    [redirectUri] = registered;
  }
  const legacyUnbound = registered.length === 0 && redirectUri === undefined;
  if(!legacyUnbound &&
    (typeof redirectUri !== 'string' || !redirectUri)) {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: 'redirect_uri is required'
    });
    return;
  }

  // Look up exchange by code and validate that it is for this RP.
  const exchange = await database.collections.Exchanges.findOne({
    'oidc.code': req.body.code
  });
  if(!exchange) {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: 'Invalid code'
    });
    return;
  } else if(exchange.workflowId !== workflow.clientId) {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: 'Invalid code or client_id'
    });
    return;
  } else if(exchange.state !== 'complete') {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: `Invalid code: Exchange status ${exchange.state}`
    });
    return;
  } else if(legacyUnbound ? exchange.oidc?.redirectUri !== undefined :
    exchange.oidc?.redirectUri !== redirectUri ||
    !isAllowedRedirectUri({workflow, redirectUri})) {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: 'redirect_uri does not match the authorization request'
    });
    return;
  }

  const pkceError = verifyCodeVerifier({
    exchange, workflow, codeVerifier: req.body.code_verifier
  });
  if(pkceError) {
    res.status(400).send(pkceError);
    return;
  }

  // Exchange records outlive `expires` until `recordExpiresAt` cleanup, so
  // finding the code is not proof it is still redeemable.
  const now = new Date();
  if(!isExchangeUnexpired({exchange, now})) {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: 'Invalid code: Exchange expired'
    });
    return;
  }

  // Consume the code only if the exchange still holds this code, is
  // complete, and is bound to this redirect URI. A concurrent redemption or
  // a change after the read above leaves nothing to modify.
  const consumed = await consumeAuthorizationCode({
    exchange, code: req.body.code, redirectUri, now
  });
  if(!consumed) {
    res.status(400).send({
      error: 'invalid_grant',
      error_description: 'Invalid code'
    });
    return;
  }

  try {
    const jwt_string = await jwtFromExchange(exchange, workflow);
    const token = {
      access_token: 'NONE',
      token_type: 'Bearer',
      expires_in: 3600,
      id_token: jwt_string
    };
    res.send(token);
    return;
  } catch(error) {
    logger.error(error.message, {error});
    res.status(500).send({
      error: 'server_error',
      error_description: 'Error creating JWT: ' + error.message
    });
    return;
  }
};

export const jwksEndpoint = async (req, res) => {
  const jwks = config.opencred.signingKeys.filter(
    key => key.purpose.includes('id_token')
  ).map(key => {
    const rehydratedKey = crypto.createPublicKey({
      key: key.publicKeyPem,
      format: 'pem',
      type: 'spki'
    });
    const jwkFormat = rehydratedKey.export({format: 'jwk', type: 'public'});
    return {
      kid: key.id,
      ...jwkFormat
    };
  });

  res.send({
    keys: jwks
  });
};

export const openIdConfiguration = async (req, res) => {
  const {server: {baseUri}} = config;

  const id_token_signing_alg_values_supported = config.opencred.signingKeys
    .filter(
      key => key.purpose.includes('id_token')
    ).map(k => k.type);
  const info = {
    issuer: baseUri,
    authorization_endpoint: `${baseUri}/login`,
    token_endpoint: `${baseUri}/token`,
    jwks_uri: `${baseUri}/.well-known/jwks.json`,

    grant_types_supported: ['authorization_code'],
    response_types_supported: ['code', 'code id_token'],
    scopes_supported: ['openid'],
    subject_types_supported: ['public'],
    token_endpoint_auth_methods_supported: [
      'client_secret_basic',
      'client_secret_post'
    ],
    code_challenge_methods_supported: SUPPORTED_CODE_CHALLENGE_METHODS,
    id_token_signing_alg_values_supported,

    request_parameter_supported: false,
    request_uri_parameter_supported: false,
    request_object_signing_alg_values_supported: ['none'],
    display_values_supported: ['page', 'touch'],
    claim_types_supported: ['normal'],
    claims_parameter_supported: false,
    service_documentation: 'https://github.com/stateofca/opencred',
    ui_locales_supported: Object.keys(config.opencred.translations)
  };

  res.send(info);
};
