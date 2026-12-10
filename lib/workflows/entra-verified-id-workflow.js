/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {
  allowAnyCA,
  extractCertsFromX5C
} from '../../common/x509.js';
import {
  createId,
  getValidJson,
  isValidJson,
  isValidJwt,
  logUtils,
  unenvelopeJwtVp,
  verifyUtils
} from '../../common/utils.js';
import {auditUtils} from '../../common/audit.js';
import {BaseWorkflowService} from './base.js';
import {config} from '@bedrock/core';
import {database} from '../database.js';
import {findWorkflow} from '../resolveClient.js';
import {getVcTokensForVpToken} from '../../common/audit.js';
import {logger} from '../logger.js';
import {msalUtils} from '../../common/utils.js';
import {resolveExchangeExpires} from './base.js';
import {sendCallback} from '../callback.js';

// Microsoft Entra Verified ID Workflow Middleware

// Domain of values for requestStatus property in verification callback request
const VerificationStatus = {
  RequestRetrieved: 'request_retrieved',
  PresentationVerified: 'presentation_verified',
  PresentationError: 'presentation_error'
};

// Exchange states that may still receive an Entra verification callback.
// 'complete' and 'invalid' are terminal: a callback naming an exchange
// already in one of those states is a duplicate or a replay, not a step
// in an in-progress verification.
const CALLBACK_ELIGIBLE_STATES = new Set(['pending', 'active']);

function logEntraCallbackInvocation({
  requestId, verificationStatus, errorDetails
}) {
  logger.info('Entra callback received', {
    service: 'Entra',
    requestId,
    verificationStatus,
    errorDetails: errorDetails ? errorDetails : null
  });
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Checks the callback's Authorization header against the per-exchange
 * secret issued when the Entra presentation request was created. A native
 * or VC API exchange never sets `apiAccessToken`, so requiring it to be a
 * nonempty string first keeps a missing stored secret from ever being
 * compared against the caller-supplied header: that comparison would
 * otherwise be deterministic, since an absent header reads as the literal
 * string "Bearer undefined", which would match an equally missing secret.
 *
 * @param {object} exchange - The stored exchange document.
 * @param {string|undefined} accessToken - The request's Authorization
 *   header value.
 * @returns {boolean} True when the callback is authorized.
 */
function isAuthorizedEntraCallback(exchange, accessToken) {
  if(!isNonEmptyString(exchange.apiAccessToken)) {
    return false;
  }
  return accessToken === `Bearer ${exchange.apiAccessToken}`;
}

/**
 * Checks whether an exchange may still accept a verification callback.
 *
 * @param {object} exchange - The stored exchange document.
 * @returns {{status: number, message: string}|null} A rejection to send,
 *   or null when the exchange is eligible.
 */
function getEntraCallbackRejection(exchange) {
  const expires = resolveExchangeExpires({exchange});
  if(expires && Date.now() > expires.getTime()) {
    return {status: 410, message: 'Exchange has expired'};
  }
  if(!CALLBACK_ELIGIBLE_STATES.has(exchange.state)) {
    return {status: 409, message: 'Exchange is no longer active'};
  }
  return null;
}

export class EntraVerifiedIdWorkflowService extends BaseWorkflowService {
  getProtocols({exchange, workflow} = {}) {
    return {
      ...super.getProtocols({exchange, workflow}),
      OID4VP: `${exchange.OID4VP}`,
      // No news yet that they've updated to 1.0
      'OID4VP-draft18': exchange.OID4VP
    };
  }

  async createWorkflowSpecificExchange(trustedVariables, untrustedVariables) {
    const {workflow} = trustedVariables;
    if(workflow?.type !== 'microsoft-entra-verified-id') {
      return;
    }

    const acceptedIssuers = workflow.trustedCredentialIssuers?.length > 0 ?
      workflow.trustedCredentialIssuers : undefined;

    const baseUri = config.server.baseUri;
    const apiAccessToken = await createId();

    const verificationPayload = {
      includeQRCode: false,
      includeReceipt: true,
      authority: workflow.verifierDid,
      registration: {
        clientName: workflow.verifierName
      },
      callback: {
        url: `${baseUri}/verification/callback`,
        state: await createId(), // Unused
        headers: {
          Authorization: `Bearer ${apiAccessToken}`
        }
      },
      requestedCredentials: [
        {
          type: workflow.acceptedCredentialType,
          purpose: workflow.credentialVerificationPurpose ??
            'To check permission to access resources',
          acceptedIssuers,
          configuration: {
            validation: {
              allowRevoked: !!workflow.allowRevokedCredentials,
              validateLinkedDomain: !!workflow.validateLinkedDomain
            }
          }
        }
      ]
    };

    let response;
    try {
      const msalClient = msalUtils.getMsalClient(workflow);
      response = await msalUtils.makeHttpPostRequest({
        msalClient,
        url: `${
          workflow.apiBaseUrl}/verifiableCredentials/createPresentationRequest`,
        data: verificationPayload
      });
    } catch(e) {
      // Case: 500 error:
      logger.error(e);
      throw new Error('Unable to create exchange with Entra', {cause: e});
    }

    // Case: 400 error:
    const {data} = response;
    if(data.error) {
      const {requestId, error} = data;
      const {code: outerCode, message: outerMessage, innererror} = error;
      const {code: innerCode, message: innerMessage, target} = innererror;
      throw new Error(
        `Request ID - ${requestId}\n    ` +
        `[${outerCode}] ${outerMessage}\n    ` +
        `[${innerCode}${target ? ' - ' + target : ''}] ${innerMessage}\n`
      );
    }

    // Case: 200 OK:
    const {requestId, url, expiry} = data;

    const now = Date.now();
    const duration = config.opencred.options.recordExpiresDurationMs;

    const ttl = Math.floor(
      Math.min(duration / 1000, (expiry * 1000 - now) / 1000));

    const ex = await this.initExchange(
      {...trustedVariables, ttl}, untrustedVariables);

    ex.id = requestId; // Replace generated ID with Entra ID
    // Has odd side effect of using a different string format for these IDs.

    ex.apiAccessToken = apiAccessToken; // Attach callback auth token

    await database.collections.Exchanges.insertOne(ex);

    const queryString = url.split('?')[1] ?? '';
    const requestUri = new URLSearchParams(queryString).get('request_uri');
    ex.OID4VP = `openid4vp://?request_uri=${
      requestUri}&client_id=${workflow.verifierDid}`;
    return this.formatExchange({exchange: ex, workflow});
  }

  async verificationCallbackMiddleware(req, res) {
    // NOTE: Since we do not receive the state back from
    // the immediate credential verification response,
    // we were not able to correlate it with an exchange.
    // Hence, we cannot use this and instead use requestId.
    const requestId = req.body?.requestId;
    const verificationStatus = req.body?.requestStatus;
    const receipt = req.body?.receipt;
    const verificationError = req.body?.error;
    const accessToken = req.headers.authorization;

    // A non-string requestId (e.g. an object) must never reach a Mongo
    // query built from it.
    if(!isNonEmptyString(requestId)) {
      const errorMessage = 'Missing required request parameter: "requestId"';
      logger.error(errorMessage, {error: new Error(errorMessage)});
      logUtils.presentationError('unknown', 'unknown', errorMessage);
      res.status(400).send(
        {message: errorMessage});
      return;
    }

    logEntraCallbackInvocation({
      requestId,
      verificationStatus,
      errorDetails: verificationError
    });

    const exchange = await database.collections.Exchanges.findOne(
      {id: requestId},
      {projection: {_id: 0}}
    );
    if(!exchange) {
      const errorMessage = 'Could not find exchange';
      logger.error(errorMessage, {error: new Error(errorMessage)});
      logUtils.presentationError('unknown', 'unknown', errorMessage);
      res.status(404).send({message: errorMessage});
      return;
    }

    const workflow = findWorkflow(
      config.opencred.workflows, exchange.workflowId
    );
    if(!workflow) {
      const errorMessage = 'Could not find workflow configuration';
      logger.error(errorMessage, {error: new Error(errorMessage)});
      logUtils.presentationError('unknown', exchange.id, errorMessage);
      res.status(404).send({message: errorMessage});
      return;
    }

    // Only exchanges created by this service ever carry a callback secret.
    // Treating any other workflow type as not-found (instead of, say, a 403)
    // keeps this endpoint from confirming that a guessed request ID belongs
    // to a native or VC API exchange.
    if(workflow.type !== 'microsoft-entra-verified-id') {
      const errorMessage = 'Could not find exchange';
      logUtils.presentationError(workflow.clientId, exchange.id,
        'Entra callback received for a non-Entra workflow');
      res.status(404).send({message: errorMessage});
      return;
    }

    if(!isAuthorizedEntraCallback(exchange, accessToken)) {
      const errorMessage = accessToken ?
        'Invalid access token' : 'Authorization header is required';
      logUtils.presentationError(workflow.clientId, exchange.id, errorMessage);
      res.status(401).send({message: errorMessage});
      return;
    }

    const rejection = getEntraCallbackRejection(exchange);
    if(rejection) {
      logUtils.presentationError(workflow.clientId, exchange.id,
        rejection.message);
      res.status(rejection.status).send({message: rejection.message});
      return;
    }

    const evaluation = await this.evaluateVerificationResult({
      verificationStatus, verificationError, receipt, workflow
    });

    await this.commitCallbackResult({res, exchange, workflow, ...evaluation});
  }

  /**
   * Evaluates an Entra verification callback's reported status and, for a
   * verified presentation, the VP/VC tokens it carries.
   *
   * @param {object} options - Options hashmap.
   * @param {string} options.verificationStatus - Entra's requestStatus
   *   value.
   * @param {object} [options.verificationError] - Entra's reported error,
   *   if any.
   * @param {object} [options.receipt] - Entra's presentation receipt.
   * @param {object} options.workflow - The exchange's workflow
   *   configuration.
   * @returns {Promise<{exchangeState: string, errors: Array<string>,
   *   results: object, vpToken: string|object|undefined}>} The resulting
   *   exchange state, any errors, the exchange results to store, and the
   *   raw VP token (for audit logging).
   */
  async evaluateVerificationResult({
    verificationStatus, verificationError, receipt, workflow
  }) {
    let exchangeState;
    let errors = [];
    const results = {};

    if(verificationError) {
      const errorMessage =
        'Entra error: ' + (verificationError.message ?? 'Unknown error');
      errors.push(errorMessage);
      logger.error(errorMessage, {error: new Error(errorMessage)});
    }

    const vpToken = receipt?.vp_token;
    switch(verificationStatus) {
      case VerificationStatus.RequestRetrieved:
        exchangeState = 'active';
        break;
      case VerificationStatus.PresentationVerified:
        exchangeState = 'complete';
        if(isValidJson(vpToken)) {
          const vp = getValidJson(vpToken);
          if(!vp) {
            exchangeState = 'invalid';
            errors.push('Unable to extract VP from JWT token');
          }
          results.default = {
            verifiablePresentation: vp,
            vpToken
          };
        } else if(isValidJwt(vpToken)) {
          const vp = unenvelopeJwtVp(vpToken);
          if(!vp) {
            exchangeState = 'invalid';
            errors.push('Unable to extract VP from JWT token');
          }
          results.default = {
            verifiablePresentation: vp,
            vpToken
          };
          const vcTokens = getVcTokensForVpToken(vpToken);
          for(const vcToken of vcTokens) {
            const vcResult = await verifyUtils.verifyCredentialJWT(vcToken);

            if(!vcResult.verified) {
              exchangeState = 'invalid';
              errors = errors.concat(vcResult.errors);
            } else {
              // Allow explicit bypass of CA check
              if(!allowAnyCA(workflow)) {
                const certs = await extractCertsFromX5C(
                  vcResult.signer.publicKeyJwk
                );

                if(certs) {
                  // This will fail if the certificate is not in the CA store
                  // or if CA store is not configured correctly (e.g., empty)
                  const certResult = await verifyUtils.verifyx509JWT(certs);
                  if(!certResult.verified) {
                    exchangeState = 'invalid';
                    errors = errors.concat(certResult.errors);
                  }
                } else {
                  // Fail if x5c is missing or invalid
                  exchangeState = 'invalid';
                  errors.push(
                    'Invalid certificate in x5c claim'
                  );
                }
              }
            }
          }
        } else {
          exchangeState = 'invalid';
          errors.push('Invalid VP token format');
        }
        break;
      case VerificationStatus.PresentationError:
        exchangeState = 'invalid';
        if(!verificationError) {
          const errorMessage =
            'Entra error: received unknown presentation error';
          errors.push(errorMessage);
          logger.error(errorMessage, {error: new Error(errorMessage)});
        }
        break;
      default:
        exchangeState = 'invalid';
        errors.push(`Invalid verification status: "${verificationStatus}"`);
    }

    if(errors.length > 0) {
      exchangeState = 'invalid';
      results.default = {errors};
    }

    return {exchangeState, errors, results, vpToken};
  }

  /**
   * Commits an evaluated callback result to the exchange and, for a
   * newly-completed exchange, delivers the relying party callback.
   *
   * The write is an optimistic-concurrency compare-and-swap against the
   * exchange's state as read at the start of the request: a duplicate or
   * concurrently-racing callback for the same requestId will lose that
   * match and is rejected before any further side effect, including
   * delivering a callback to the relying party. The relying-party callback
   * is only ever sent after that write has committed, so a crash between
   * the two never leaves the relying party believing a presentation
   * completed when the stored exchange does not reflect it.
   *
   * @param {object} options - Options hashmap.
   * @param {object} options.res - Express response object.
   * @param {object} options.exchange - The exchange document as read
   *   before evaluation (its `state` is the expected prior state).
   * @param {object} options.workflow - The exchange's workflow
   *   configuration.
   * @param {string} options.exchangeState - The newly-evaluated state.
   * @param {Array<string>} options.errors - Errors collected during
   *   evaluation.
   * @param {object} options.results - Exchange results to store.
   * @param {string|object} [options.vpToken] - The raw VP token, for audit
   *   logging on success.
   * @returns {Promise<void>} Resolves once a response has been sent.
   */
  async commitCallbackResult({
    res, exchange, workflow, exchangeState, errors, results, vpToken
  }) {
    const now = Date.now();
    const updatedExchange = {
      ...exchange,
      state: exchangeState,
      variables: {
        ...exchange.variables,
        results
      },
      ...(exchangeState === 'complete' ?
        {'oidc.code': await createId()} : {}),
      updatedAt: new Date(now)
    };

    const {matchedCount} = await database.collections.Exchanges.replaceOne(
      {id: exchange.id, state: exchange.state}, updatedExchange
    );
    if(!matchedCount) {
      const errorMessage = 'Exchange state already changed';
      logUtils.presentationError(workflow.clientId, exchange.id, errorMessage);
      res.status(409).send({message: errorMessage});
      return;
    }

    if(exchangeState === 'active') {
      // `entra` names the workflow that started the presentation; it is an
      // event-stream value, not a registered profile identifier.
      logUtils.presentationStart(workflow.clientId, exchange.id, ['entra']);
    }
    if(exchangeState === 'complete') {
      const callbackSuccess = await sendCallback(
        workflow,
        updatedExchange
      );
      if(!callbackSuccess) {
        const errorMessage = 'Callback failed to send.';
        const failedErrors = [...errors, errorMessage];
        const failedExchange = {
          ...updatedExchange,
          state: 'invalid',
          variables: {
            ...updatedExchange.variables,
            results: {
              ...updatedExchange.variables.results,
              default: {
                ...updatedExchange.variables.results.default,
                errors: failedErrors
              }
            }
          }
        };
        await database.collections.Exchanges.replaceOne(
          {id: exchange.id, state: 'complete'}, failedExchange
        );
        logUtils.presentationError(
          workflow.clientId, exchange.id, failedErrors.join(', '));
        // It's ok if wallet interaction is recorded as a success
        res.status(204).send({message: 'Success'});
        return;
      }
      logUtils.presentationSuccess(workflow.clientId, exchange.id);
      if(config.opencred.audit.enable) {
        await auditUtils.updateIssuerDidDocumentHistory(vpToken);
      }
    }

    if(errors.length > 0) {
      logUtils.presentationError(
        workflow.clientId, exchange.id, errors.join(', '));
    }

    res.status(exchangeState === 'invalid' ? 400 : 200)
      .send({message: exchangeState === 'invalid' ?
        errors.join(', ') : 'Success'});
  }
}
