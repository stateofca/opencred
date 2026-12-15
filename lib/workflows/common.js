import {importPKCS8, importSPKI, jwtVerify, SignJWT} from 'jose';
import {config} from '@bedrock/core';
import {createId} from '../../common/utils.js';
import {domainToDidWeb} from '../didWeb.js';
import {isDcApiAvailable} from '../../common/dcapi.js';
import {JSONPath} from 'jsonpath-plus';
import {logger} from '../logger.js';
import QRCode from 'qrcode';
import {resolveContextRedirectUri} from '../redirect-uri.js';

/**
 * Resolves which protocol URL to use for QR code generation based on query
 * parameters and exchange data.
 *
 * @param {object} query - Request query parameters.
 * @param {object} exchangeData - Formatted exchange data with protocols.
 * @returns {{protocolKey: string, url: string}|null} Protocol key and URL,
 *   or null if no QR should be included.
 */
export function resolveQrProtocol(query, exchangeData) {
  // qr=false explicitly disables QR
  if(query.qr === 'false') {
    return null;
  }

  // If qr is set and is not 'true' or 'false', treat it as a protocol name
  if(query.qr && query.qr !== '' && query.qr !== 'true' &&
    query.qr !== 'false') {
    const protocolKey = query.qr;
    // Try protocols object first, then top-level exchangeData fields
    const url = exchangeData.protocols?.[protocolKey] ||
      exchangeData[protocolKey];
    if(url && typeof url === 'string') {
      return {protocolKey, url};
    }
    // Invalid/unsupported protocol - return null
    return null;
  }

  // Legacy behavior: use qr param or includeQRByDefault
  if(exchangeData.OID4VP && (query.qr === 'true' ||
    (query.qr !== 'false' &&
      config.opencred.options.includeQRByDefault))) {
    return {protocolKey: 'OID4VP', url: exchangeData.OID4VP};
  }

  return null;
}

/**
 * Builds the context object for an exchange. Used by newExchangeContext and
 * continuationContext.
 *
 * @param {object} exchange - Formatted exchange (with OID4VP, etc.).
 * @param {object} workflow - Workflow config.
 * @param {object} [query] - Request query (for qr param).
 * @returns {Promise<object>} Context object.
 */
export async function buildNewExchangeContextData(
  exchange, workflow, query = {}) {
  const qrResult = resolveQrProtocol(query, exchange);

  const exchangeData = {
    ...exchange,
    ...(qrResult ? {
      QR: await QRCode.toDataURL(qrResult.url)
    } : {})
  };

  const dcApiEnabled = isDcApiAvailable(config.opencred) &&
    (workflow.dcApiEnabled !== undefined ?
      workflow.dcApiEnabled === true :
      config.opencred.options.dcApiEnabled === true);

  const interactEnabled =
    workflow.interactEnabled !== undefined ?
      workflow.interactEnabled !== false :
      config.opencred.options.interactEnabled !== false;

  const connectionPickerEnabled =
    workflow.connectionPickerEnabled !== undefined ?
      workflow.connectionPickerEnabled !== false :
      config.opencred.options.connectionPickerEnabled !== false;

  const options = {
    ...config.opencred.options,
    dcApiEnabled,
    interactEnabled,
    connectionPickerEnabled,
    wallets: workflow.wallets ?? config.opencred.options.wallets,
    // Resolve the workflow's own OID4VP profile over the deployment default so
    // the frontend, which reads options.OID4VPdefault to pick the default
    // profile, honours a per-workflow override without a separate field.
    OID4VPdefault: workflow.oid4vpProfile ??
      config.opencred.options.OID4VPdefault
  };

  const contextRedirectUri = workflow.oidc ?
    resolveContextRedirectUri({workflow, exchange}) :
    undefined;

  return {
    step: 'default',
    workflow: {
      clientId: workflow.clientId,
      name: workflow.name,
      brand: workflow.brand,
      type: workflow.type,
      query: workflow.query,
      translations: workflow.translations,
      dcApiEnabled,
      interactEnabled,
      connectionPickerEnabled,
      // Drives the DC API launch buttons. Non-sensitive: button ids, labels,
      // and profile names. Absent when unconfigured, in which case the UI
      // derives one button per enabled compatible wallet.
      ...(workflow.dcApiButtons ? {dcApiButtons: workflow.dcApiButtons} : {}),
      // Selects and orders the connection options the browser assembles from
      // this exchange. Non-sensitive: interaction methods, profile names, and
      // presentation labels. Absent when unconfigured, in which case the UI
      // shows the derived options in their derived order.
      ...(workflow.connectionOptions ?
        {connectionOptions: workflow.connectionOptions} : {}),
      // The wallets the install invitation promotes. Non-sensitive: wallet
      // identifiers. Absent when unconfigured, in which case the invitation
      // promotes every enabled wallet with a storefront, exactly as before.
      ...(workflow.promotedWallets ?
        {promotedWallets: workflow.promotedWallets} : {}),
      ...(contextRedirectUri ?
        {oidc: {redirectUri: contextRedirectUri}} : {})
    },
    options,
    exchangeData
  };
}

/**
 * Scrubs credential data from exchange for partial scope (exchange:partial).
 * Removes verifiablePresentation and vpToken from each result step but
 * preserves errors.
 *
 * @param {object} exchange - The exchange object.
 * @returns {object} A copy of the exchange with credential data scrubbed.
 */
export function scrubExchangeForPartialScope(exchange) {
  if(!exchange?.variables?.results) {
    return exchange;
  }
  const scrubbed = {...exchange};
  scrubbed.variables = {...exchange.variables};
  scrubbed.variables.results = {};
  for(const [step, result] of Object.entries(exchange.variables.results)) {
    scrubbed.variables.results[step] = {};
    if(Array.isArray(result.errors)) {
      scrubbed.variables.results[step].errors = result.errors;
    }
  }
  return scrubbed;
}

/**
 * Resolves configured success-view field paths against exchange variables.
 * Present-only: entries whose path does not resolve to a defined value are
 * skipped. Resolve against the exchange AS SENT (post-scrub) so a misconfigured
 * path cannot bypass partial-scope scrubbing. `label`/`labelKey` are passed
 * through untouched (no server-side i18n); the frontend chooses which to show.
 *
 * @param {object} options - Options.
 * @param {object} options.workflow - Workflow config (with successViewFields).
 * @param {object} options.exchange - Exchange (with variables) being returned.
 * @returns {Array<{label?: string, labelKey?: string, value: *}>} Resolved
 *   rows.
 */
export function resolveSuccessViewFields({workflow, exchange}) {
  const fields = workflow?.successViewFields ?? [];
  const variables = exchange?.variables ?? {};
  const rows = [];
  for(const {path, label, labelKey} of fields) {
    const jsonPath = path.startsWith('$') ? path : `$.${path}`;
    const values = JSONPath({path: jsonPath, json: variables});
    if(values && values.length > 0 && values[0] !== undefined &&
      values[0] !== null && values[0] !== '') {
      const row = {value: values[0]};
      if(label !== undefined) {
        row.label = label;
      }
      if(labelKey !== undefined) {
        row.labelKey = labelKey;
      }
      rows.push(row);
    }
  }
  return rows;
}

export const newExchangeContext = async (req, res) => {
  if(!req.exchange) {
    res.status(404).send('Exchange not found');
    return;
  }
  try {
    const context = await buildNewExchangeContextData(
      req.exchange, req.workflow, req.query);
    res.send(context);
    return;
  } catch(error) {
    logger.error(error.message, {error});
    res.status(500).send('Error rendering page');
    return;
  }
};

/**
 * Build the `oidc` record of a completed exchange: a new authorization code
 * plus the state, nonce, and redirect URI of the authorization request. Every
 * path that completes an exchange uses this. When a workflow registers a
 * redirect URI, `/token` requires the code to retain that binding.
 *
 * @param {object} [oidc] - The exchange's current `oidc` record.
 * @returns {Promise<object>} The `oidc` record to store.
 */
export async function issueAuthorizationCode(oidc) {
  return {
    code: await createId(),
    state: oidc?.state,
    nonce: oidc?.nonce,
    ...(oidc?.redirectUri ? {redirectUri: oidc.redirectUri} : {})
  };
}

/**
 * Handles a verified presentation by creating an updated exchange.
 *
 * @param {object} options - Options for handling verified presentation.
 * @param {object} options.exchange - The current exchange.
 * @param {object} options.verifiablePresentation - The verified presentation.
 * @param {string|object} options.vpToken - The VP token.
 * @returns {Promise<object>} The updated exchange object.
 */
export async function handleVerifiedPresentation({
  exchange,
  verifiablePresentation,
  vpToken
}) {
  const updatedExchange = {
    ...exchange,
    sequence: exchange.sequence + 1,
    updatedAt: new Date(),
    state: 'complete',
    oidc: await issueAuthorizationCode(exchange.oidc),
    variables: {
      ...(exchange.variables ?? {}),
      results: {
        [exchange.step]: {
          verifiablePresentation,
          vpToken
        }
      }
    }
  };
  return updatedExchange;
}

/**
 * Builds a signed JWT that serves as a capability token for viewing exchange
 * results. Used in the redirect_uri returned to the wallet after presentation.
 *
 * @param {object} options - Options for building the token.
 * @param {string} options.exchangeId - The exchange ID.
 * @param {string} options.workflowId - The workflow ID.
 * @param {string} options.procedurePath - The procedure path ('login' or
 *   'verification').
 * @param {string} [options.scope] - Optional scope (e.g. 'exchange:partial')
 *   for limited permissions.
 * @returns {Promise<string>} The signed JWT.
 * @remarks Uses the first signing key whose purpose includes `access_token`
 *   (exchange-capability JWT; not the OIDC `id_token` purpose).
 */
export async function buildExchangeResultToken({
  exchangeId,
  workflowId,
  procedurePath,
  scope
}) {
  const signingKey = config.opencred.signingKeys
    .find(k => k.purpose?.includes('access_token'));
  if(!signingKey) {
    throw new Error('No signing key with access_token purpose found');
  }
  const ttlSeconds = config.opencred?.options?.exchangeTtlSeconds ?? 900;
  const privateKey = await importPKCS8(
    signingKey.privateKeyPem, signingKey.type);
  const baseUri = config.server?.baseUri || 'https://example.com';
  const kid = `${domainToDidWeb(baseUri)}#${signingKey.id}`;
  const payload = {
    exchangeId,
    workflowId,
    procedurePath
  };
  if(scope) {
    payload.scope = scope;
  }
  const jwt = await new SignJWT(payload)
    .setProtectedHeader({
      alg: signingKey.type,
      kid,
      typ: 'JWT'
    })
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(privateKey);
  return jwt;
}

/**
 * Verifies an exchange result token and returns the payload.
 *
 * @param {string} token - The JWT to verify.
 * @returns {Promise<{exchangeId: string, workflowId: string,
 *   procedurePath: string, scope?: string}>} The decoded payload.
 * @throws {Error} If the token is invalid or expired.
 */
export async function verifyExchangeResultToken(token) {
  const signingKey = config.opencred.signingKeys
    .find(k => k.purpose?.includes('access_token'));
  if(!signingKey) {
    throw new Error('No signing key with access_token purpose found');
  }
  const publicKey = await importSPKI(
    signingKey.publicKeyPem, signingKey.type);
  const {payload} = await jwtVerify(token, publicKey);
  const {exchangeId, workflowId, procedurePath, scope} = payload;
  if(!exchangeId || !workflowId || !procedurePath) {
    throw new Error('Invalid exchange result token: missing required claims');
  }
  const result = {exchangeId, workflowId, procedurePath};
  if(scope) {
    result.scope = scope;
  }
  return result;
}
