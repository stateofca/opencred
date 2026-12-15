/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import * as bedrock from '@bedrock/core';
import cors from 'cors';
import {dirname} from 'node:path';
import {express} from '@bedrock/express';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import swaggerJsdoc from 'swagger-jsdoc';
import swaggerUi from 'swagger-ui-express';

import {
  attachClientByQuery, attachClientByWorkflowId, findWorkflow
} from './resolveClient.js';
import {
  buildExchangeResultToken,
  buildNewExchangeContextData,
  newExchangeContext,
  resolveSuccessViewFields,
  scrubExchangeForPartialScope,
  verifyExchangeResultToken
} from './workflows/common.js';
import {
  buildVersionInfo, getConfig, getExchangeStatus, initiateExchange
} from './api.js';
import {
  didConfigurationDocument, didWebDocument
} from './didWeb.js';
import {
  exchangeCodeForToken, jwksEndpoint, openIdConfiguration,
  validateOidcLoginMiddleware
} from './oidc.js';
import {auditPresentation} from './audit.js';
import {classifyDcApiErrorReason} from '../common/dcApiErrorReason.js';
import {getAuthFunction} from './auth.js';
import {getWorkflowService} from './workflows/get-workflow-service.js';
import {isDcApiProfile} from './workflows/common/dc-api-envelope.js';
import {logger} from './logger.js';
import {logUtils} from '../common/utils.js';
import {readPendingRequests} from
  './workflows/common/dc-api-pending-requests.js';
import {sanitizeDcApiOutcome} from './dcApiOutcomeFields.js';

const routes = {
  apiDocs: '/api-docs',
  config: '/config/app.json',
  version: '/version',
  didWeb: '/.well-known/did.json',
  didConfig: '/.well-known/did-configuration.json',
  jwks: '/.well-known/jwks.json',
  openIdConfig: '/.well-known/openid-configuration',
  verificationContext: '/context/verification',
  loginContext: '/context/login',
  continuationContext: '/context/continue',
  token: '/token',
  auditPresentation: '/audit-presentation',
  createExchange: '/workflows/:workflowId/exchanges',
  exchangeDetail: '/workflows/:workflowId/exchanges/:exchangeId',
  resetExchange: '/workflows/:workflowId/exchanges/:exchangeId/reset',
  interactions: '/interactions/:exchangeId',
  exchangeProtocols: '/workflows/:workflowId/exchanges/:exchangeId/protocols',

  // OID4VP Endpoints:
  authorizationRequest: '/workflows/:workflowId/exchanges/' +
    ':exchangeId/openid/client/authorization/request',
  authorizationResponse: '/workflows/:workflowId/exchanges/' +
    ':exchangeId/openid/client/authorization/response',
  exchangeEvents: '/workflows/:workflowId/exchanges/:exchangeId/events',

  // Entra Verified ID Endpoints:
  verificationCallback: '/verification/callback'
};

const __dirname = dirname(fileURLToPath(import.meta.url));

const pkg = JSON.parse(fs.readFileSync(`${__dirname}/../package.json`));

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'OpenCred',
      version: pkg.version
    },
    components: {
      securitySchemes: {
        basic: {
          type: 'http',
          scheme: 'basic'
        },
        bearer: {
          type: 'http',
          scheme: 'bearer'
        }
      }
    }
  },
  apis: [`${__dirname}/http.js`] // files containing annotations as above
};
const openapiSpecification = swaggerJsdoc(options);

bedrock.events.on('bedrock-express.configure.bodyParser', app => {
  app.use(express.json({limit: '200kb'}));
  app.use(
    express.urlencoded({
      limit: '200kb',
      extended: true
    })
  );
  // Handle body-parser JSON syntax errors (invalid JSON) with 400
  app.use((err, req, res, next) => {
    if(err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      res.status(400).json({message: 'Invalid JSON in request body'});
      return;
    }
    next(err);
  });
});

/**
 * Handlers for client-reported exchange events, keyed by the request
 * `type`. The keys are the sole source of truth for valid event types:
 * a request whose `type` has no entry here is rejected with 400. Each
 * handler forwards the relevant fields to the appropriate `logUtils`
 * builder. New event types are added by adding an entry here; the
 * middleware body does not change.
 *
 * Reported today: DC API outcomes (including `dcapi_flow_error` for a
 * failed envelope fetch or response submit), interaction-picker funnel events
 * (opened / method-selected / dismissed), and client-observed exchange
 * expiry. The shape is intentionally generic so other exchange events can
 * be added later.
 */
const EXCHANGE_EVENT_HANDLERS = {
  dcapi_cancelled: (
    {clientId, exchangeId, profile, profiles, requestGroupId, errorName,
      outcome, userAgent}) =>
    logUtils.presentationDcApiCancelled(
      {clientId, exchangeId, profile, profiles, requestGroupId, errorName,
        outcome, userAgent}),
  dcapi_timeout: (
    {clientId, exchangeId, profile, profiles, requestGroupId, timeoutMs,
      outcome, userAgent}) =>
    logUtils.presentationDcApiTimeout(
      {clientId, exchangeId, profile, profiles, requestGroupId, timeoutMs,
        outcome, userAgent}),
  // The raw `errorMessage` is classified into a coarse `dcApiErrorReason`
  // bucket here. It reaches the log only inside `outcome.diagnostics`, which
  // `sanitizeDcApiOutcome` adds solely when `options.dcApiDiagnostics` is on.
  dcapi_error: (
    {clientId, exchangeId, profile, profiles, requestGroupId, errorName,
      errorMessage, outcome, userAgent}) =>
    logUtils.presentationDcApiError(
      {clientId, exchangeId, profile, profiles, requestGroupId, errorName,
        dcApiErrorReason: classifyDcApiErrorReason(errorMessage), outcome,
        userAgent}),
  dcapi_flow_error: (
    {clientId, exchangeId, profile, profiles, requestGroupId, errorName,
      outcome, userAgent}) =>
    logUtils.presentationDcApiFlowError(
      {clientId, exchangeId, profile, profiles, requestGroupId, errorName,
        outcome, userAgent}),
  interaction_picker_opened: ({clientId, exchangeId, method, userAgent}) =>
    logUtils.presentationInteractionPickerOpened(
      {clientId, exchangeId, method, userAgent}),
  interaction_method_selected: (
    {clientId, exchangeId, fromMethod, toMethod, userAgent}) =>
    logUtils.presentationInteractionMethodSelected(
      {clientId, exchangeId, fromMethod, toMethod, userAgent}),
  interaction_picker_dismissed: ({clientId, exchangeId, method, userAgent}) =>
    logUtils.presentationInteractionPickerDismissed(
      {clientId, exchangeId, method, userAgent}),
  exchange_expired: ({clientId, exchangeId, userAgent}) =>
    logUtils.exchangeExpired({clientId, exchangeId, userAgent})
};

/**
 * Logs a client-reported exchange event that never reaches the server
 * through any other route — currently DC API outcomes
 * (`navigator.credentials.get` cancellation, error, or client-side
 * timeout). Best-effort telemetry only; does not touch exchange state or
 * run verification. The event `type` selects a handler from
 * `EXCHANGE_EVENT_HANDLERS`; an unknown or missing `type` is rejected.
 *
 * @param {object} req - Express request object; `req.exchange` and
 *   `req.workflow` are populated by `getExchangeMiddleware`.
 * @param {object} res - Express response object.
 */
export function exchangeEventMiddleware(req, res) {
  const {type} = req.body ?? {};
  const handler = EXCHANGE_EVENT_HANDLERS[type];
  if(!handler) {
    res.status(400).send({message: 'Invalid or missing "type"'});
    return;
  }

  const userAgent = req.headers?.['user-agent'];
  const clientId = req.workflow?.clientId;
  const exchangeId = req.exchange?.id;

  // A DC API outcome reported here means the platform sheet closed without any
  // wallet answering, so the honest subject is the whole set of profiles that
  // was offered rather than any one of them. The set is client-supplied, so it
  // is filtered to known DC API profile identifiers: this endpoint is
  // bearer-authenticated but the body is still untrusted, and arbitrary client
  // text must not reach the logs.
  const profiles = _knownDcApiProfiles(req.body?.profiles);

  // Derived server-side rather than taken from the body: the client never sees
  // `requestGroupId`, since pending requests are scrubbed from any exchange it
  // can read.
  const requestGroupId =
    readPendingRequests({exchange: req.exchange})[0]?.requestGroupId;

  // DC API outcomes carry timing, browser context, and raw error text. Only
  // the validated subset is logged, and raw text only when the deployment
  // opts in via `options.dcApiDiagnostics`.
  const outcome = type.startsWith('dcapi_') ?
    sanitizeDcApiOutcome({
      body: req.body,
      userAgent,
      diagnosticsEnabled: bedrock.config.opencred.options?.dcApiDiagnostics ===
        true
    }) : undefined;

  handler({
    ...req.body,
    profiles,
    requestGroupId,
    clientId,
    exchangeId,
    userAgent,
    outcome
  });

  res.sendStatus(204);
}

// Cap on how many profiles one reported outcome may name. A DC API button
// requests a handful at most; the bound simply keeps a malformed or hostile
// body from writing an unbounded array into the logs.
const MAX_REPORTED_PROFILES = 10;

function _knownDcApiProfiles(value) {
  if(!Array.isArray(value)) {
    return undefined;
  }
  const known = value
    .filter(profile => isDcApiProfile({profile}))
    .slice(0, MAX_REPORTED_PROFILES);
  return known.length > 0 ? known : undefined;
}

bedrock.events.on('bedrock-express.configure.routes', app => {
  // Raw client text in the logs must never be on unnoticed.
  if(bedrock.config.opencred.options?.dcApiDiagnostics === true) {
    logger.warning(
      'options.dcApiDiagnostics is enabled: DC API outcome events log raw ' +
      'client error text and User-Agent strings. Do not enable in production.');
  }

  app.use(cors());
  app.use(
    routes.apiDocs, swaggerUi.serve, swaggerUi.setup(openapiSpecification));

  app.get(routes.didWeb, didWebDocument);
  app.get(routes.didConfig, didConfigurationDocument);
  app.get(routes.jwks, jwksEndpoint);
  app.get(routes.openIdConfig, openIdConfiguration);
  app.get(routes.config, getConfig);

  /**
   * @openapi
   * /version:
   *   get:
   *     summary: Returns the running service's name and version.
   *     tags:
   *       - Meta
   *     operationId: Version
   *     description:
   *       A public endpoint that reports the service identity so operators and
   *       automated clients can determine which release is running. Independent
   *       of any workflow; it takes no parameters.
   *     responses:
   *       "200":
   *         description: The service name and version.
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 name:
   *                   type: string
   *                   nullable: true
   *                 version:
   *                   type: string
   *                   nullable: true
   */
  app.get(routes.version, (req, res) => res.json(buildVersionInfo(pkg)));

  const baseWorkflowService = getWorkflowService({});

  const continuationContextHandler = async (req, res) => {
    const token = req.query.exchange_token;
    if(!token) {
      res.status(400).json({message: 'Missing exchange_token'});
      return;
    }
    let payload;
    try {
      payload = await verifyExchangeResultToken(token);
    } catch {
      res.status(401).json({message: 'Invalid or expired exchange_token'});
      return;
    }
    const {exchangeId, workflowId, procedurePath, scope} = payload;
    const exchange = await baseWorkflowService.getExchange({
      id: exchangeId,
      allowExpired: false
    });
    if(!exchange) {
      res.status(404).json({message: 'Exchange not found'});
      return;
    }
    if(exchange.workflowId !== workflowId) {
      res.status(404).json({message: 'Exchange not found'});
      return;
    }
    const storedPath = exchange.variables?.procedurePath ?? 'verification';
    if(storedPath !== procedurePath) {
      res.status(404).json({message: 'Exchange not found'});
      return;
    }
    const workflow = findWorkflow(
      bedrock.config.opencred.workflows ?? [], workflowId);
    if(!workflow) {
      res.status(404).json({message: 'Workflow not found'});
      return;
    }
    const workflowService = getWorkflowService({type: workflow.type});
    let formattedExchange = await workflowService.formatExchange({
      exchange,
      workflow
    });
    formattedExchange = {...formattedExchange, variables: exchange.variables};
    if(scope === 'exchange:partial') {
      formattedExchange = scrubExchangeForPartialScope(formattedExchange);
    }
    const context = await buildNewExchangeContextData(
      formattedExchange, workflow, req.query);
    context.exchangeData.successViewFields = resolveSuccessViewFields({
      workflow, exchange: formattedExchange
    });
    res.json({...context, autoRedirectToClient: false});
  };

  app.get(routes.continuationContext, continuationContextHandler);

  /**
   * Middleware that dynamically selects and calls the appropriate workflow
   * service's getOrCreateExchangeMiddleware based on RP type.
   *
   * @param {object} req - Express request object.
   * @param {object} res - Express response object.
   * @param {Function} next - Express next function.
   * @returns {Promise<void>} - Promise that resolves when middleware completes.
   */
  const getOrCreateExchangeMiddleware = async (req, res, next) => {
    const workflow = req.workflow;
    if(!workflow || !workflow.type) {
      return next();
    }
    const workflowService = getWorkflowService({type: workflow.type});
    return workflowService.getOrCreateExchangeMiddleware(req, res, next);
  };

  /**
   * Middleware that dynamically selects and calls the appropriate workflow
   * service's createExchangeMiddleware based on RP type.
   *
   * @param {object} req - Express request object.
   * @param {object} res - Express response object.
   * @param {Function} next - Express next function.
   * @returns {Promise<void>} - Promise that resolves when middleware completes.
   */
  const createExchangeMiddleware = async (req, res, next) => {
    const workflow = req.workflow;
    if(!workflow || !workflow.type) {
      return next();
    }
    const workflowService = getWorkflowService({type: workflow.type});
    return workflowService.createExchangeMiddleware(req, res, next);
  };

  /**
   * Middleware that dynamically selects and calls the appropriate workflow
   * service's resetExchangeMiddleware based on RP type.
   *
   * @param {object} req - Express request object.
   * @param {object} res - Express response object.
   * @param {Function} next - Express next function.
   * @returns {Promise<void>} - Promise that resolves when middleware completes.
   */
  const resetExchangeMiddleware = async (req, res, next) => {
    const workflow = req.workflow;
    if(!workflow || !workflow.type) {
      return next();
    }
    const workflowService = getWorkflowService({type: workflow.type});
    return workflowService.resetExchangeMiddleware(req, res, next);
  };

  const setProcedurePath = path => (req, res, next) => {
    req.procedurePath = path;
    next();
  };

  /**
   * OIDC Endpoints: GET /context/login, POST /token.
   */

  /**
   * @openapi
   * /context/login:
   *   get:
   *     summary: Initiates an OIDC Login to get claims from a Verifiable
   *       credential in a wallet.
   *     tags:
   *       - OIDC
   *     operationId: OpenID Connect Login
   *     description:
   *       A client may redirect a user to this endpoint to initiate an exchange
   *       where they may present a credential from their wallet.
   *     parameters:
   *       - name: client_id
   *         description: The identifier of the relying party
   *         in: query
   *         required: true
   *         schema:
   *           type: string
   *       - name: redirect_uri
   *         description: The redirect URI to return the user to after getting
   *          their credential. (URL-encoded string.)
   *         required: true
   *         in: query
   *         schema:
   *           type: string
   *       - name: scope
   *         description: The scope of the request. Must be exactly "openid".
   *         required: true
   *         in: query
   *         schema:
   *           type: string
   *           enum: [openid]
   *       - name: state
   *         description: An opaque value used by the client to maintain state.
   *         required: false
   *         in: query
   *         schema:
   *           type: string
   *       - name: nonce
   *         description: Value echoed into the id_token. Required, as a
   *           non-empty string, when the workflow sets oidc.requireNonce.
   *         required: false
   *         in: query
   *         schema:
   *           type: string
   *       - name: code_challenge
   *         description: PKCE S256 challenge, the base64url SHA-256 digest of
   *           the code_verifier later sent to /token. Required when the
   *           workflow sets oidc.requirePkce.
   *         required: false
   *         in: query
   *         schema:
   *           type: string
   *       - name: code_challenge_method
   *         description: Must be "S256" when code_challenge is present.
   *         required: false
   *         in: query
   *         schema:
   *           type: string
   *           enum: [S256]
   *       - name: response_type
   *         description: The response type. Must be exactly "code".
   *         required: true
   *         in: query
   *         schema:
   *           type: string
   *           enum: [code]
   *     responses:
   *       "200":
   *         description: Information about the exchange.
   *         content:
   *           text/html:
   *             description: HTML page with QR code and CHAPI button.
   *       "400":
   *         description: Request is malformed.
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 message:
   *                   type: string
   *       "500":
   *         description: Internal server error.
   */
  app.get(routes.loginContext,
    attachClientByQuery,
    validateOidcLoginMiddleware,
    setProcedurePath('login'),
    getOrCreateExchangeMiddleware,
    newExchangeContext
  );

  /**
   * @openapi
   * /token:
   *   post:
   *     summary: Completes an OIDC login flow by exchanging code for id_token.
   *     tags:
   *       - OIDC
   *     operationId: OpenID Connect Token
   *     description:
   *       A client can use this endpoint to get VC-based user info from a
   *       wallet after the user has completed the wallet exchange and returned
   *       to the client with a code.
   *     requestBody:
   *       content:
   *         'application/x-www-form-urlencoded':
   *           schema:
   *             type: object
   *             properties:
   *               client_id:
   *                 description: The identifier of the workflow
   *                 type: string
   *                 required: true
   *               client_secret:
   *                 description: The secret of the relying party
   *                 type: string
   *                 required: true
   *               code:
   *                 description: A random code that identifies this transaction
   *                 type: string
   *                 required: true
   *               grant_type:
   *                 description: Grant type must be "authorization_code".
   *                 type: string
   *                 required: true
   *                 enum: [authorization_code]
   *               code_verifier:
   *                 description: PKCE verifier. Required when the
   *                   authorization request sent a code_challenge, and must
   *                   be absent when it did not.
   *                 type: string
   *     responses:
   *       "200":
   *         description: An access token response. access_token is not usable,
   *           but the id_token contains claims about the user.
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 access_token:
   *                   description: Not used, but present for OAuth2 compliance.
   *                   type: string
   *                 id_token:
   *                   description: A signed JWT with claims about the user.
   *                   type: string
   *                 expires_in:
   *                   description: not used, but present for OAuth2 compliance.
   *                   type: number
   *                 token_type:
   *                   description: Always "Bearer", access token is not used.
   *                   type: string
   *       "400":
   *         description: Request is malformed.
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 message:
   *                   type: string
   *       "500":
   *         description: Internal server error.
   */
  app.post(routes.token,
    getAuthFunction({basic: true, bearer: false, body: true}),
    exchangeCodeForToken
  );

  /**
   * Verification Endpoints: GET /context/verification.
   */

  /**
   * @openapi
   * /context/verification:
   *   get:
   *     summary: Initiates a verification exchange for a Verifiable
   *       credential in a wallet.
   *     operationId: OpenID Connect Login
   *     description:
   *       A client may redirect a user to this endpoint to initiate an exchange
   *       where they may present a credential from their wallet.
   *     parameters:
   *       - name: client_id
   *         description: The identifier of the relying party
   *         in: query
   *         required: true
   *         schema:
   *           type: string
   *       - name: redirect_uri
   *         description: The redirect URI to return the user to after getting
   *          their credential. (URL-encoded string.)
   *         required: true
   *         in: query
   *         schema:
   *           type: string
   *       - name: scope
   *         description: The scope of the request. Must be exactly "openid".
   *         required: true
   *         in: query
   *         schema:
   *           type: string
   *           enum: [openid]
   *       - name: state
   *         description: An opaque value used by the client to maintain state.
   *         required: false
   *         in: query
   *         schema:
   *           type: string
   *       - name: response_type
   *         description: The response type. Must be exactly "code".
   *         required: true
   *         in: query
   *         schema:
   *           type: string
   *           enum: [code]
   *     responses:
   *       "200":
   *         description: Information about the exchange.
   *         content:
   *           text/html:
   *             description: HTML page with QR code and CHAPI button.
   *       "400":
   *         description: Request is malformed.
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 message:
   *                   type: string
   *       "500":
   *         description: Internal server error.
   */
  app.get(routes.verificationContext,
    attachClientByQuery,
    setProcedurePath('verification'),
    getOrCreateExchangeMiddleware,
    newExchangeContext
  );

  /**
   * VC API / VCALM HTTP API Endpoints:
   * - POST /workflows/{workflowId}/exchanges (initiate an exchange)
   * - GET /workflows/{workflowId}/exchanges/{exchangeId} (get exchange status)
   * - POST /audit-presentation (audit VP token)
   * - GET /interactions/:exchangeId (interaction URL)
   * - GET /workflows/:workflowId/exchanges/:exchangeId/protocols (protocols).
   */

  /**
   * @openapi
   * /workflows/{workflowId}/exchanges:
   *   post:
   *    summary: Initiates an exchange.
   *    tags:
   *     - Exchanges
   *    security:
   *     - basic: []
   *    operationId: initiateExchange
   *    description:
   *      A client can use this endpoint to initiate an exchange of a particular
   *      workflow.
   *    parameters:
   *      - name: workflowId
   *        description: An identifier for a workflow.
   *        in: path
   *        required: true
   *        schema:
   *          type: string
   *          minimum: 3
   *          pattern: "^[a-zA-Z0-9-]+$"
   *      - name: qr
   *        description: Parameter to control QR code inclusion. Use 'false' to
   *          disable QR, 'true' to include QR for OID4VP (default behavior
   *          when includeQRByDefault is true), or a protocol name to generate
   *          QR for a specific protocol. Valid protocol values include
   *          'interact', 'OID4VP', 'OID4VP-draft18', 'OID4VP-1.0', 'vcapi',
   *          and workflow-specific protocols like '18013-7-Annex-D'.
   *        in: query
   *        required: false
   *        schema:
   *          type: string
   *    responses:
   *      "200":
   *        description: Information about the exchange.
   *        content:
   *          application/json:
   *            schema:
   *              type: object
   *              properties:
   *               exchangeId:
   *                type: string
   *               expires:
   *                type: string
   *                format: date-time
   *                description: XML Schema dateTimeStamp (UTC, Z suffix)
   *                  when the exchange expires, e.g. 2026-05-20T13:20:00Z.
   *                  Refreshed when the exchange TTL is extended.
   *               ttl:
   *                type: integer
   *                deprecated: true
   *                description: Deprecated. Configured TTL in seconds at
   *                  creation. Prefer `expires` for remaining time. Retained
   *                  for backward compatibility.
   *               OID4VP:
   *                type: string
   *               QR:
   *                type: string
   *                description: Base64-encoded data URI of QR code image when
   *                  requested via 'qr' parameter.
   *               vcapi:
   *                type: string
   *      "400":
   *        description: Request is malformed.
   *        content:
   *          application/json:
   *            schema:
   *             type: object
   *             properties:
   *              message:
   *               type: string
   *      "500":
   *        description: Internal server error.
   */
  app.post(routes.createExchange,
    attachClientByWorkflowId,
    getAuthFunction({basic: true, bearer: true, body: false}),
    createExchangeMiddleware,
    initiateExchange
  );

  /**
   * @openapi
   * /workflows/{workflowId}/exchanges/{exchangeId}:
   *   get:
   *    summary: Retrieves an exchange.
   *    tags:
   *     - Exchanges
   *    security:
   *     - bearer: []
   *    operationId: getExchange
   *    description:
   *      A client can use this endpoint to retrieve the state and relevant data
   *      of an exchange of a particular workflow.
   *    parameters:
   *      - name: workflowId
   *        description: An identifier for a workflow.
   *        in: path
   *        required: true
   *        schema:
   *          type: string
   *          minimum: 3
   *          pattern: "^[a-zA-Z0-9-]+$"
   *      - name: exchangeId
   *        description: An identifier for an exchange.
   *        in: path
   *        required: true
   *        schema:
   *          type: string
   *          minimum: 3
   *          pattern: "^[a-zA-Z0-9-]+$"
   *    responses:
   *      "200":
   *        description: Information about the exchange.
   *        content:
   *          application/json:
   *            schema:
   *              type: object
   *              properties:
   *               exchange:
   *                type: object
   *                properties:
   *                 expires:
   *                  type: string
   *                  format: date-time
   *                  description: XML Schema dateTimeStamp (UTC, Z suffix)
   *                    when the exchange expires, e.g. 2026-05-20T13:20:00Z.
   *                    Refreshed when the exchange TTL is extended.
   *                 ttl:
   *                  type: integer
   *                  deprecated: true
   *                  description: Deprecated. Configured TTL in seconds at
   *                    creation. Prefer `expires` for remaining time.
   *                    Retained for backward compatibility.
   *      "400":
   *        description: Request is malformed.
   *        content:
   *          application/json:
   *            schema:
   *             type: object
   *             properties:
   *              message:
   *               type: string
   *      "500":
   *        description: Internal server error.
   */
  app.get(routes.exchangeDetail,
    attachClientByWorkflowId,
    getAuthFunction({basic: true, bearer: true, body: false}),
    baseWorkflowService.getExchangeMiddleware.bind(baseWorkflowService),
    getExchangeStatus
  );

  // POST /workflows/:workflowId/exchanges/:exchangeId (submit presentation)
  app.post(routes.exchangeDetail,
    attachClientByWorkflowId,
    baseWorkflowService.createGetExchangeMiddleware({allowExpired: false}),
    getWorkflowService({type: 'native'}).
      participateInExchangeMiddleware.bind(
        getWorkflowService({type: 'native'}))
  );

  // POST /workflows/:workflowId/exchanges/:exchangeId/reset
  app.post(routes.resetExchange,
    attachClientByWorkflowId,
    getAuthFunction({basic: true, bearer: true, body: false}),
    baseWorkflowService.getExchangeMiddleware.bind(baseWorkflowService),
    resetExchangeMiddleware
  );

  // GET /interactions/:exchangeId and
  // GET /workflows/:workflowId/exchanges/:exchangeId/protocols
  // Public endpoint to get protocol URLs for an exchange
  const getProtocols = async (req, res) => {
    const exchange = req.exchange;
    if(!exchange) {
      res.status(404).send({message: 'Exchange not found'});
      return;
    }

    // Look up workflow from exchange workflowId if not already set
    let workflow = req.workflow;
    if(!workflow && exchange.workflowId) {
      workflow = findWorkflow(
        bedrock.config.opencred.workflows ?? [], exchange.workflowId
      );
    }
    if(!workflow) {
      res.status(404).send({message: 'Workflow not found'});
      return;
    }

    const workflowService = getWorkflowService({type: workflow.type});
    const protocols = workflowService.getProtocols({exchange});

    res.send({protocols});
  };

  // Content negotiation for interaction URL: redirect browser requests to
  // verification UI with exchange_token; return JSON for wallets/APIs.
  const interactionUrlHandler = async (req, res, next) => {
    const exchange = req.exchange;
    if(!exchange) {
      res.status(404).send({message: 'Exchange not found'});
      return;
    }

    const accept = req.get('Accept') || '';
    const wantsJson = accept.includes('application/json');
    const wantsHtml = accept.includes('text/html') && !wantsJson;

    if(wantsHtml) {
      let workflow = req.workflow;
      if(!workflow && exchange.workflowId) {
        workflow = findWorkflow(
          bedrock.config.opencred.workflows ?? [], exchange.workflowId
        );
      }
      if(!workflow) {
        res.status(404).send({message: 'Workflow not found'});
        return;
      }
      try {
        const token = await buildExchangeResultToken({
          exchangeId: exchange.id,
          workflowId: exchange.workflowId,
          procedurePath: 'verification',
          scope: 'exchange:partial'
        });
        const redirectUrl = `/verification?exchange_token=${encodeURIComponent(
          token)}`;
        res.redirect(302, redirectUrl);
        return;
      } catch(err) {
        return next(err);
      }
    }

    return getProtocols(req, res);
  };

  app.get(routes.interactions,
    baseWorkflowService.getExchangeMiddleware.bind(baseWorkflowService),
    interactionUrlHandler
  );

  app.get(routes.exchangeProtocols,
    attachClientByWorkflowId,
    baseWorkflowService.getExchangeMiddleware.bind(baseWorkflowService),
    getProtocols
  );

  /* OID4VP Endpoints:
  - GET /workflows/:workflowId/exchanges/:exchangeId/openid
      /client/authorization/request
  - POST /workflows/:workflowId/exchanges/:exchangeId/openid
      /client/authorization/request (OID4VP 1.0 Section 5.10)
  - POST /workflows/:workflowId/exchanges/:exchangeId/openid
      /client/authorization/response
  */
  // GET /workflows/:workflowId/
  //  exchanges/:exchangeId/openid/client/
  app.get(routes.authorizationRequest,
    attachClientByWorkflowId,
    baseWorkflowService.getExchangeMiddleware.bind(baseWorkflowService),
    getWorkflowService({type: 'native'}).
      authorizationRequestMiddleware.bind(
        getWorkflowService({type: 'native'}))
  );

  // POST /workflows/:workflowId/
  //  exchanges/:exchangeId/openid/client/authorization/request
  app.post(routes.authorizationRequest,
    attachClientByWorkflowId,
    baseWorkflowService.getExchangeMiddleware.bind(baseWorkflowService),
    getWorkflowService({type: 'native'}).
      authorizationRequestMiddleware.bind(
        getWorkflowService({type: 'native'}))
  );

  // POST /workflows/:workflowId/
  //   exchanges/:exchangeId/openid/client/authorization/response
  app.post(routes.authorizationResponse,
    attachClientByWorkflowId,
    baseWorkflowService.getExchangeMiddleware.bind(baseWorkflowService),
    getWorkflowService({type: 'native'}).
      authorizationResponseMiddleware.bind(
        getWorkflowService({type: 'native'}))
  );

  // POST /workflows/:workflowId/exchanges/:exchangeId/events
  app.post(routes.exchangeEvents,
    attachClientByWorkflowId,
    baseWorkflowService.getExchangeMiddleware.bind(baseWorkflowService),
    getAuthFunction({basic: false, bearer: true, body: false}),
    exchangeEventMiddleware
  );

  /* Entra Verified ID Endpoint: */
  // POST /verification/callback
  app.post(routes.verificationCallback,
    getWorkflowService({type: 'microsoft-entra-verified-id'}).
      verificationCallbackMiddleware.bind(
        getWorkflowService({type: 'microsoft-entra-verified-id'}))
  );

  /**
   * @openapi
   * /audit-presentation:
   *   post:
   *    summary: Audits presentation presented in the past.
   *    tags:
   *     - Audit
   *    security:
   *     - basic: []
   *    operationId: auditPresentation
   *    description:
   *      A client can use this endpoint to audit a presentation
   *      presented in the past.
   *    requestBody:
   *      content:
   *        'application/json':
   *          schema:
   *            oneOf:
   *              - type: object
   *                properties:
   *                  vpToken:
   *                    description: A VP token in JWT format
   *                    type: string
   *                    required: true
   *                  fields:
   *                    description: A mapping from VP token paths to
   *                      expected values submitted by the user
   *                    type: object
   *                    required: false
   *                  reCaptchaToken:
   *                    description: A reCAPTCHA token
   *                    type: string
   *                    required: false
   *              - type: object
   *                properties:
   *                  vpToken:
   *                    description: A VP token in Data Integrity format
   *                    type: object
   *                    required: true
   *                  fields:
   *                    description: A mapping from VP token paths to
   *                      expected values submitted by the user
   *                    type: object
   *                    required: false
   *                  reCaptchaToken:
   *                    description: A reCAPTCHA token
   *                    type: string
   *                    required: false
   *    responses:
   *      "200":
   *        description: Success.
   *        content:
   *          application/json:
   *            schema:
   *              type: object
   *              properties:
   *                verified:
   *                  type: boolean
   *                matches:
   *                  type: object
   *                message:
   *                  type: string
   *      "400":
   *        description: Faulty audit request.
   *        content:
   *          application/json:
   *            schema:
   *              type: object
   *              properties:
   *                verified:
   *                  type: boolean
   *                matches:
   *                  type: object
   *                message:
   *                  type: string
   *      "500":
   *        description: Unknown error.
   *        content:
   *          application/json:
   *            schema:
   *              type: object
   *              properties:
   *                verified:
   *                  type: boolean
   *                matches:
   *                  type: object
   *                message:
   *                  type: string
   *      "501":
   *        description: Unsupported audit feature.
   *        content:
   *          application/json:
   *            schema:
   *              type: object
   *              properties:
   *                verified:
   *                  type: boolean
   *                matches:
   *                  type: object
   *                message:
   *                  type: string
   */
  app.post(routes.auditPresentation, auditPresentation);
});
