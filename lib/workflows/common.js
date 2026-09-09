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

// Top-level exchange fields safe to show a holder of only the public
// interaction link: identifiers, timing, and the ways to continue the
// interaction. Never the database access token or any other field not
// named here — a new field on `formatExchange`'s result is private by
// default until added to this list.
const PARTIAL_SCOPE_FIELDS = [
  'id', 'vcapi', 'OID4VP', 'ttl', 'createdAt', 'expires', 'workflowId',
  'state', 'protocols', 'dcApi', 'QR'
];

// `exchange.variables` entries safe to show: the procedure the exchange was
// created for, and the operator-configured callback response that
// `successViewFields` reads from (see `sendCallback` in `lib/callback.js`).
// Everything else a workflow or profile handler puts on `variables` — pending
// DC API request material (ephemeral private keys, device requests), the
// OIDC/OID4VP authorization request, and similar response-verification
// state — stays server-side.
const PARTIAL_SCOPE_VARIABLE_FIELDS = ['procedurePath', 'callbackResponse'];

/**
 * Builds the exchange view a holder of only the public interaction link may
 * see (a token with `scope: 'exchange:partial'`). The result is built from an
 * explicit allowlist of display fields, rather than by deleting known-bad
 * ones, so a raw exchange record, OIDC authorization code outside the login
 * procedure, bearer token, or decryption key can never reach this view by
 * omission.
 *
 * @param {object} exchange - Formatted exchange (output of
 *   `BaseWorkflowService#formatExchange`) or a raw stored exchange.
 * @returns {object} The limited view.
 */
export function scrubExchangeForPartialScope(exchange) {
  if(!exchange) {
    return exchange;
  }
  const scrubbed = {};
  for(const field of PARTIAL_SCOPE_FIELDS) {
    if(field in exchange) {
      scrubbed[field] = exchange[field];
    }
  }

  const variables = {};
  for(const field of PARTIAL_SCOPE_VARIABLE_FIELDS) {
    if(exchange.variables && field in exchange.variables) {
      variables[field] = exchange.variables[field];
    }
  }
  const results = {};
  for(const [step, result] of Object.entries(
    exchange.variables?.results ?? {})) {
    results[step] = {};
    if(Array.isArray(result?.errors)) {
      results[step].errors = result.errors;
    }
    if(typeof result?.errorCode === 'string') {
      results[step].errorCode = result.errorCode;
    }
  }
  variables.results = results;
  scrubbed.variables = variables;

  // The OIDC authorization code (and the state it is paired with) is read
  // only by the login procedure's own browser-side redirect to the relying
  // party (see `LoginView.vue`); no other procedure reads it, so it is
  // withheld everywhere else, along with the nonce and redirect URI, which
  // are never read from `exchangeData` at all.
  if(exchange.variables?.procedurePath === 'login') {
    scrubbed.oidc = {
      code: exchange.oidc?.code ?? null,
      state: exchange.oidc?.state
    };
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
    oidc: {
      code: await createId(),
      state: exchange.oidc?.state,
      nonce: exchange.oidc?.nonce,
      ...(exchange.oidc?.redirectUri ?
        {redirectUri: exchange.oidc.redirectUri} : {})
    },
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
