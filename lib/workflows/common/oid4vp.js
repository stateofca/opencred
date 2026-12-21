import {arrayOf} from '../../../common/utils.js';
import {config} from '@bedrock/core';
import {createId} from '../../../common/utils.js';
import {domainToDidWeb} from '../../../common/didWeb.js';

/** Typ header value for OID4VP authorization request JWTs (JAR/RFC9101). */
export const OID4VP_AUTHZ_REQ_JWT_TYP = 'oauth-authz-req+jwt';

/**
 * Canonical IRI for the W3C VCDM base type `VerifiableCredential`. Both v1
 * (`https://www.w3.org/2018/credentials/v1`) and v2
 * (`https://www.w3.org/ns/credentials/v2`) JSON-LD contexts expand
 * `VerifiableCredential` to this IRI, so it is emitted as a module-level
 * constant rather than re-expanded at authorization-request build time.
 */
export const VC_BASE_IRI =
  'https://www.w3.org/2018/credentials#VerifiableCredential';

const supportedVcFormats = {
  jwt_vc_json: {
    alg: ['ES256']
  },
  ldp_vc: {
    proof_type: ['DataIntegrityProof', 'ecdsa-rdfc-2019'], // Deprecated
    proof_type_values: ['DataIntegrityProof'],
    cryptosuite_values: ['ecdsa-rdfc-2019']
  }
};

/**
 * Create field filter from values.
 *
 * @param {Array} values - Array of values for the field filter.
 * @returns {object} - Field filter object with type and allOf array.
 */
const createFieldFilter = values => {
  const uniqueValues = [...new Set(values)];
  const allOf = uniqueValues.map(value => ({
    contains: {
      type: typeof value === 'string' ? 'string' :
        typeof value === 'number' ? 'number' :
          typeof value === 'boolean' ? 'boolean' : 'string',
      const: value
    }
  }));

  return {
    type: 'array',
    allOf
  };
};

/**
 * Construct legacy input_descriptors from compact query format.
 *
 * @param {object} options - Options object.
 * @param {object} options.query - Query object w/ format, type, context,
 *   fields.
 * @param {string} options.description - Description text for input descriptor.
 * @returns {Promise<object>} - Input descriptor object with id, format,
 *   purpose (optional), and constraints.
 */
const inputDescriptorsFromQuery = async ({query, description}) => {
  const fields = [];

  // Determine which formats to support (default to ldp_vc)
  const formats = query.format || ['ldp_vc'];
  const hasJwtFormat = formats.includes('jwt_vc_json');

  // Build format object based on requested formats
  const formatObject = {};
  if(hasJwtFormat && supportedVcFormats.jwt_vc_json) {
    formatObject.jwt_vc_json = supportedVcFormats.jwt_vc_json;
  }
  if((formats.includes('ldp_vc') || formats.includes('mso_mdoc')) &&
    supportedVcFormats.ldp_vc) {
    formatObject.ldp_vc = supportedVcFormats.ldp_vc;
  }

  // Add type field if query.type exists and has items
  if(query.type && arrayOf(query.type).length > 0) {
    // Determine paths based on format
    const typePaths = hasJwtFormat ?
      ['$[\'type\']', '$[\'vc\'][\'type\']'] :
      ['$[\'type\']'];

    fields.push({
      path: typePaths,
      filter: createFieldFilter(arrayOf(query.type))
    });
  }

  // Add context field if query.context exists and has items
  if(query.context && arrayOf(query.context).length > 0) {
    // Determine paths based on format
    const contextPaths = hasJwtFormat ?
      ['$[\'@context\']', '$[\'vc\'][\'@context\']'] :
      ['$[\'@context\']'];

    fields.push({
      path: contextPaths,
      filter: createFieldFilter(arrayOf(query.context))
    });
  }

  // Add fields from query.fields if it exists
  if(query.fields && typeof query.fields === 'object') {
    for(const [fieldKey, fieldValues] of Object.entries(query.fields)) {
      if(Array.isArray(fieldValues) && fieldValues.length > 0) {
        // Determine path based on format and field key
        let fieldPath;
        if(hasJwtFormat) {
          // For JWT format, use both paths
          fieldPath = [`$['vc']['${fieldKey}']`, `$['${fieldKey}']`];
        } else {
          // For LDP format, use single path
          fieldPath = [`$['${fieldKey}']`];
        }

        fields.push({
          path: fieldPath,
          filter: createFieldFilter(fieldValues)
        });
      }
    }
  }

  const inputDescriptors = {
    id: await createId(),
    format: formatObject,
    ...(description ? {purpose: description} : {}),
    constraints: {
      fields
    }
  };
  return inputDescriptors;
};

/**
 * Check if a query item should be excluded from OID4VP-draft18 input
 * descriptors. Mso_mdoc-only query items are excluded because CA DMV wallet
 * doesn't support mso_mdoc format in draft-18 input_descriptors. Mso_mdoc is
 * served via DC API / dcql_query for OID4VP 1.0 and Annex profiles..
 *
 * @param {object} q - Query item from workflow.query.
 * @returns {boolean} - True if query should be excluded from draft-18.
 */
const isExcludedFromDraft18 = q => {
  const formats = q.format || ['ldp_vc'];
  const hasVcFormat = formats.includes('jwt_vc_json') || formats.includes(
    'ldp_vc');
  return !hasVcFormat;
};

/**
 * Get the workflow query items represented by the input descriptors, in order.
 *
 * @param {object} options - Options object.
 * @param {object} options.workflow - The workflow configuration.
 * @param {string} [options.profile] - OID4VP profile.
 * @returns {Array} - Query items represented by the input descriptors.
 */
export function getInputDescriptorQueries({workflow, profile}) {
  const {query} = workflow;
  // Draft 18 excludes mdoc-only queries; other profiles retain query order.
  return profile === 'OID4VP-draft18' ?
    query.filter(q => !isExcludedFromDraft18(q)) : query;
}

/**
 * Get input descriptors for presentation definition.
 * Transforms from query format (query is required in workflow config).
 *
 * @param {object} options - Options object.
 * @param {object} options.workflow - The workflow configuration object.
 * @param {string} [options.profile] - OID4VP profile (e.g. 'OID4VP-draft18').
 *   When 'OID4VP-draft18', mso_mdoc-only query items are excluded.
 * @returns {Promise<Array>} - Array of input descriptor objects.
 */
export const getInputDescriptors = async ({workflow, profile}) => {
  const filteredQuery = getInputDescriptorQueries({workflow, profile});

  // Transform from query (query is now required, checked via config-utils)
  return Promise.all(filteredQuery.map(async q => {
    return inputDescriptorsFromQuery({
      query: q, description: workflow.description
    });
  }));
};

/**
 * Construct and clean a single query item for DCQL credential query with
 * default-filled `type`, `context`, `fields`, and `format`, to emit per-value
 * DCQL claims.
 *
 * @param {object} queryItem - A single item from the workflow.query array.
 * @param {Array<string>} [queryItem.type] - Compact type names.
 * @param {Array<string>} [queryItem.context] - JSON-LD context URLs.
 * @param {object} [queryItem.fields] - Field constraints.
 * @param {Array<string>} [queryItem.format] - Credential formats.
 * @returns {object} - Normalized query item with `contextUrls`,
 *   `otherTypes` (non-`VerifiableCredential` compact types), and
 *   `fieldTypes` (compact types from `fields.type`).
 */
function resolveQueryItem(queryItem) {
  const {
    type = [], context = [], fields, format = ['ldp_vc']
  } = queryItem;
  const contextUrls = Array.isArray(context) ? context : [];
  const types = Array.isArray(type) ? type : [];
  const otherTypes = types.filter(t => t !== 'VerifiableCredential');
  const fieldTypes = (fields?.type && Array.isArray(fields.type)) ?
    fields.type : [];
  return {
    ...queryItem, type, context, fields, format,
    contextUrls, otherTypes, fieldTypes
  };
}

/**
 * Build mso_mdoc credential queries from namespace fields.
 *
 * All mso_mdoc namespaces (e.g. `org.iso.18013.5.1` and its AAMVA
 * sub-namespace `org.iso.18013.5.1.aamva`) belong to the SAME mDL doctype,
 * so this emits a SINGLE credential whose claims span every requested
 * namespace. Emitting one credential per namespace produced a duplicate
 * `id: '0'` and a bogus `doctype_value` (e.g. `org.iso.18013.5.1.aamva.mDL`)
 * that wallets reject.
 *
 * @param {object} options - Options object.
 * @param {object} options.fields - Namespace-to-field-names mapping.
 * @returns {Array<object>} - Array with a single mso_mdoc credential query
 *   (or empty when no fields are requested).
 */
function buildMsoMdocCredentials({fields}) {
  const namespaces = Object.entries(fields).filter(
    ([, fieldNames]) => Array.isArray(fieldNames) && fieldNames.length > 0);
  const claims = namespaces.flatMap(([namespace, fieldNames]) =>
    fieldNames.map(fieldName => ({
      intent_to_retain: true,
      path: [namespace, fieldName]
    })));

  if(claims.length === 0) {
    return [];
  }

  // `doctype_value` is "<base mDL namespace>.mDL". The base namespace is the
  // shortest requested key (sub-namespaces such as `.aamva` are longer),
  // e.g. `org.iso.18013.5.1` -> `org.iso.18013.5.1.mDL`.
  const baseNamespace = namespaces
    .map(([namespace]) => namespace)
    .reduce((a, b) => (a.length <= b.length ? a : b));

  return [{
    id: '0',
    format: 'mso_mdoc',
    meta: {
      doctype_value: `${baseNamespace}.mDL`
    },
    claims
  }];
}

/**
 * Returns the OID4VP 1.0 claims path pointer (Section 7.1) for the
 * `@context` claim on a DCQL credential query. `null` selects every element
 * of the `@context` array. For W3C VC formats the pointer starts at the
 * credential root (Appendix B.1.2), so `jwt_vc_json` and `ldp_vc` use the
 * same pointer.
 *
 * @returns {Array<string|null>} - Claims path pointer.
 */
function _contextClaimPath() {
  return ['@context', null];
}

/**
 * Returns the OID4VP 1.0 claims path pointer (Section 7.1) for the `type`
 * claim on a DCQL credential query. `null` selects every element of the
 * `type` array. For W3C VC formats the pointer starts at the credential root
 * (Appendix B.1.2), so `jwt_vc_json` and `ldp_vc` use the same pointer.
 *
 * @returns {Array<string|null>} - Claims path pointer.
 */
function _typeClaimPath() {
  return ['type', null];
}

/**
 * Build a jwt_vc_json or ldp_vc DCQL credential query. `meta.type_values`
 * always carries only the W3C VCDM base type IRI. Each required JSON-LD context
 * URL, non-base compact type, and `fields.type` compact value becomes its own
 * claim with a single-value `values` array on a claims path pointer.
 *
 * @param {object} options - Options object.
 * @param {string} options.format - Credential format
 *   (`jwt_vc_json` | `ldp_vc`).
 * @param {Array<string>} options.contextUrls - JSON-LD context URLs to
 *   require as claims.
 * @param {Array<string>} options.otherTypes - Non-base compact types to
 *   require as claims.
 * @param {Array<string>} options.fieldTypes - Compact types from
 *   `fields.type` to require as claims.
 * @returns {Promise<object>} - DCQL credential query object.
 */
async function buildVcCredential({
  format, contextUrls, otherTypes, fieldTypes
}) {
  const claims = [
    ...contextUrls.map(url => ({path: _contextClaimPath(), values: [url]})),
    ...otherTypes.map(t => ({path: _typeClaimPath(), values: [t]})),
    ...fieldTypes.map(t => ({path: _typeClaimPath(), values: [t]}))
  ];

  const credentialQuery = {
    id: await createId(),
    format,
    meta: {
      type_values: [[VC_BASE_IRI]] // Yes, an array of string arrays.
    }
  };

  if(claims.length > 0) {
    credentialQuery.claims = claims;
  }

  return credentialQuery;
}

/**
 * Build DCQL credential query objects for a resolved query item.
 *
 * @param {object} resolved - Query item normalized by `resolveQueryItem`.
 * @returns {Promise<Array<object>>} - Array of DCQL credential queries.
 */
async function buildCredentialQueries(resolved) {
  const {
    format: formats, fields, contextUrls, otherTypes, fieldTypes
  } = resolved;
  const credentials = [];

  for(const format of formats) {
    if(format === 'mso_mdoc' && fields) {
      credentials.push(...buildMsoMdocCredentials({fields}));
    } else if(format === 'mso_mdoc') {
      continue;
    } else {
      credentials.push(
        await buildVcCredential({
          format, contextUrls, otherTypes, fieldTypes
        })
      );
    }
  }

  return credentials;
}

/**
 * Get DCQL query for authorization request.
 * Uses dcql_query override if present, otherwise transforms from query.
 *
 * @param {object} options - Options object.
 * @param {object} options.workflow - The workflow configuration.
 * @param {string} options.profile - The OID4VP profile.
 * @returns {Promise<object>} - Object with dcql_query property, or
 *   empty object.
 */
export const getDcqlQuery = async ({workflow, profile}) => {
  if(profile === 'OID4VP-draft18') {
    return {};
  }

  const {dcql_query, query} = workflow;

  if(dcql_query) {
    return {dcql_query};
  }

  const resolved = query.map(resolveQueryItem);
  const credentials = (
    await Promise.all(resolved.map(buildCredentialQueries))
  ).flat();

  return {dcql_query: {credentials}};
};

// Templates define which components are active for each profile
const TEMPLATES = {
  'OID4VP-draft18': {
    vp_formats: true,
    vp_formats_supported: false,
    presentation_definition: true,
    dcql_query: false
  },
  'OID4VP-1.0': {
    vp_formats: false,
    vp_formats_supported: true,
    presentation_definition: false,
    dcql_query: true
  },
  'OID4VP-combined': {
    vp_formats: true,
    vp_formats_supported: true,
    presentation_definition: true,
    dcql_query: true
  },
  'OID4VP-HAIP-1.0': {
    vp_formats: false,
    vp_formats_supported: true,
    presentation_definition: false,
    dcql_query: true
  }
};

/**
 * Returns vp_formats object or empty object based on profile.
 *
 * @param {object} options - Options object.
 * @param {string} options.profile - The OID4VP profile name.
 * @returns {object} - Object with vp_formats property or empty object.
 */
export const getVpFormats = ({profile}) => {
  const template = TEMPLATES[profile];
  if(!template || !template.vp_formats) {
    return {};
  }
  // Standard / draft-18 path stays inline rather than using OID4VP 1.0
  // handlers with breaking changes.
  return {
    // Draft 18 format: vp_formats with jwt_vp_json and ldp_vp keys
    vp_formats: {
      jwt_vp_json: {
        alg: ['ES256'], // TODO: alg is removed in 1.0
        alg_values: ['ES256']
      },
      ldp_vp: {
        proof_type: ['ecdsa-rdfc-2019']
      }
    }
  };
};

/**
 * Returns vp_formats_supported object or empty object based on profile.
 *
 * @param {object} options - Options object.
 * @param {string} options.profile - The OID4VP profile name.
 * @returns {object} - Object with vp_formats_supported property or
 *   empty object.
 */
export const getVpFormatsSupported = ({profile}) => {
  const template = TEMPLATES[profile];
  if(!template || !template.vp_formats_supported) {
    return {};
  }
  // Standard / draft-18 path stays inline rather than using OID4VP 1.0
  // handlers with breaking changes.
  const formats = {
    // OID4VP 1.0 format: vp_formats_supported with jwt_vc_json and ldp_vc keys
    jwt_vc_json: {
      alg_values: ['ES256']
    },
    ldp_vc: {
      proof_type_values: ['ecdsa-rdfc-2019']
    }
  };

  // Add mso_mdoc format for HAIP profile
  if(profile === 'OID4VP-HAIP-1.0') {
    formats.mso_mdoc = {
      alg: ['ES256']
    };
  }

  return {
    vp_formats_supported: formats
  };
};

/**
 * Returns base client_metadata merged with vp format properties.
 *
 * @param {object} options - Options object.
 * @param {string} options.profile - The OID4VP profile name.
 * @returns {object} - Object with client_metadata property.
 */
export const getClientMetadata = ({profile}) => {
  // Standard / draft-18 path assembles client_metadata inline. It has
  // jwt_vp_json / ldp_vp / jwt_vc_json / ldp_vc and
  // subject_syntax_types_supported, which buildClientMetadata in
  // ./client-metadata.js does not produce (that helper is mdoc-focused for
  // Annex C/D and HAIP). This path is stable; revisit only if the standard
  // / draft-18 client_metadata shape needs to change.
  const baseMetadata = {
    client_name: 'OpenCred Verifier',
    subject_syntax_types_supported: [
      'did:jwk', 'did:key', 'did:web'
    ]
  };

  const metadata = {
    ...baseMetadata,
    ...getVpFormats({profile}),
    ...getVpFormatsSupported({profile})
  };

  // Add HAIP-specific requirements
  if(profile === 'OID4VP-HAIP-1.0') {
    // HAIP requires encrypted responses
    metadata.encrypted_response_enc_values_supported = ['A128GCM', 'A256GCM'];
  }

  return {
    client_metadata: metadata
  };
};

/**
 * Returns presentation_definition object or empty object based on profile.
 *
 * @param {object} options - Options object.
 * @param {object} options.workflow - The workflow configuration object.
 * @param {object} options.exchange - The exchange object.
 * @param {string} options.domain - The domain for the authorization request.
 * @param {string} options.url - The URL path for the authorization request.
 * @param {string} options.profile - The OID4VP profile name.
 * @returns {Promise<object>} - Object with presentation_definition property
 *   or empty object.
 */
export const getPresentationDefinition = async ({
  workflow, exchange, domain, url, profile
}) => {
  const template = TEMPLATES[profile];
  if(!template || !template.presentation_definition) {
    return {};
  }

  return {
    presentation_definition: {
      id: await createId(),
      input_descriptors: await getInputDescriptors({
        workflow, exchange, domain, url, profile})
    }
  };
};

/**
 * Generate authorization request for standard OID4VP profiles.
 *
 * @param {object} options - Options object.
 * @param {object} options.workflow - The workflow configuration object.
 * @param {object} options.exchange - The exchange object.
 * @param {string} options.domain - The domain for the authorization request.
 * @param {string} options.url - The URL path for the authorization request.
 * @param {string} options.profile - The OID4VP profile name.
 * @param {string} options.responseMode - Response mode (e.g. 'direct_post'
 *   'dc_api', 'dc_api.jwt', etc.).
 * @returns {Promise<object>} - Authorization request object for OID4VP.
 * @deprecated Use profile-specific handlers from lib/workflows/profiles/
 * This function is kept for backward compatibility with tests.
 */
export const getAuthorizationRequest = async ({
  workflow, exchange, domain, url, profile, responseMode: responseModeParam
} = {}) => {
  // If no profile provided, use the workflow's own profile, else the system
  // default from config.
  let resolvedProfile = profile;
  if(!resolvedProfile) {
    resolvedProfile = workflow?.oid4vpProfile ||
      config.opencred?.options?.OID4VPdefault ||
      'OID4VP-combined';
  }

  // Map legacy 'OID4VP' to 'OID4VP-combined' to match default behavior
  if(resolvedProfile === 'OID4VP') {
    resolvedProfile = 'OID4VP-combined';
  }

  // Ensure profile is valid, default to combined if not
  if(!TEMPLATES[resolvedProfile]) {
    resolvedProfile = 'OID4VP-combined';
  }

  // Determine response_mode based on responseMode parameter
  // Default to 'direct_post' for backward compatibility
  let responseMode = 'direct_post';
  if(responseModeParam === 'dc_api' || responseModeParam === 'dc_api.jwt') {
    responseMode = responseModeParam;
  }

  // Compose authorization request from component functions
  const [
    presentationDefinition,
    dcqlQueryComponent,
    clientMetadata
  ] = await Promise.all([
    getPresentationDefinition({
      workflow, exchange, domain, url, profile: resolvedProfile}),
    getDcqlQuery({
      workflow, profile: resolvedProfile}),
    getClientMetadata({profile: resolvedProfile})
  ]);

  const authorizationRequest = {
    response_type: 'vp_token',
    response_mode: responseMode,
    client_id: domainToDidWeb(domain),
    client_id_scheme: 'did',
    nonce: exchange.challenge,
    response_uri: `${domain}${url.replace('request', 'response')}`,
    state: await createId(),
    ...presentationDefinition,
    ...dcqlQueryComponent,
    ...clientMetadata
  };

  return authorizationRequest;
};
