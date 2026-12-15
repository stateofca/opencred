/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import * as z from 'zod';
import {
  dcApiProtocolForProfile,
  PROFILE_DC_API_PROTOCOL
} from '../lib/workflows/common/dc-api-envelope.js';
import crypto from 'node:crypto';
import {identifyProfile} from '../lib/workflows/common/identify-profile.js';
import {logger} from '../lib/logger.js';
import {PROFILES_LIST} from '../common/profiles.js';
import {
  staticInteractionMethodsForProfile
} from '../common/wallets/exchange-options.js';

// Preset configurations
import {
  preset as iso18013Preset
} from '../common/presets/Iso18013DriversLicenseCredential.js';

const presets = {
  [iso18013Preset.preset]: iso18013Preset
};

// Workflow types enum
export const WorkflowType = {
  VcApi: 'vc-api',
  Native: 'native',
  MicrosoftEntraVerifiedId: 'microsoft-entra-verified-id'
};

export const WorkFlowTypes = Object.values(WorkflowType);

// The OID4VP request profiles a deployment or workflow may select. The global
// `options.OID4VPdefault` and the per-workflow `oid4vpProfile` override share
// this set so a workflow accepts exactly the profiles the deployment does.
export const OID4VP_PROFILE_VALUES = [
  'OID4VP-draft18', 'OID4VP-combined', 'OID4VP-1.0'
];

// Image schema
export const ImgSchema = z.object({
  id: z.string(),
  alt: z.string().optional(),
  height: z.string().optional(),
  width: z.string().optional(),
  href: z.string().optional()
});

// Brand schema
const DEFAULT_BRAND = {
  cta: '#006847',
  primary: '#008f5a',
  header: '#004225'
};
export const BrandSchema = z.object({
  cta: z.string().regex(/^#[0-9A-Fa-f]{6}$/)
    .optional().default(DEFAULT_BRAND.cta),
  primary: z.string().regex(/^#[0-9A-Fa-f]{6}$/)
    .optional().default(DEFAULT_BRAND.primary),
  header: z.string().regex(/^#[0-9A-Fa-f]{6}$/)
    .optional().default(DEFAULT_BRAND.header),
  primaryLogo: z.union([z.string(), ImgSchema]).optional(),
  secondaryLogo: z.union([z.string(), ImgSchema]).optional(),
  primaryLink: z.string().optional(),
  secondaryLink: z.string().optional(),
  homeLink: z.string().optional(),
  backgroundImage: z.url().optional(),
  showQuerySummary: z.boolean().default(true)
});

const redirectUriSchema = z.union([
  z.url(),
  z.array(z.url()).min(1)
]).transform(uri => {
  const list = Array.isArray(uri) ? uri : [uri];
  return [...new Set(list)];
});

const OpenIdConnectSchema = z.object({
  redirectUri: redirectUriSchema,
  claims: z.array(z.object({
    name: z.string(),
    path: z.string(),
    format: z.enum(['ldp_vc', 'mso_mdoc']).default('ldp_vc')
  })).default([]),
  idTokenExpirySeconds: z.number().default(3600),
  // Reject exchange creation without a non-empty string nonce.
  requireNonce: z.boolean().default(false),
  // Reject exchange creation without an S256 code_challenge, and reject at
  // /token any code whose exchange has none.
  requirePkce: z.boolean().default(false)
});

// Curates the callback request body. When unset on the callback, the legacy
// payload (full exchange variables) is sent for backwards compatibility.
export const CallbackBodySchema = z.object({
  // allowlist of exchange variable names to include in the callback body;
  // omitted or [] => no plain variables are sent
  variables: z.array(z.string()).default([]),
  // include the raw submitted vp_token at the top level of the payload
  vpToken: z.boolean().default(false),
  // include the verified verifiablePresentation object at the top level
  verifiablePresentation: z.boolean().default(false),
  // include the credential(s) extracted from the presentation at the top level
  verifiableCredential: z.boolean().default(false)
});

export const CallbackSchema = z.object({
  url: z.url(),
  headersVariable: z.string().optional(),
  // static headers sent with callback, none if unset
  headers: z.record(z.string(), z.string()).optional(),
  // curate the callback request body; unset => legacy full-variables payload
  body: CallbackBodySchema.optional(),
  oauth: z.object({
    issuer: z.string(),
    tokenUrl: z.url(),
    clientId: z.string(),
    clientSecret: z.string(),
    scope: z.array(z.string()).default([])
  }).optional()
});

// DCQL Claims Query schema
export const DcqlClaimsSchema = z.object({
  id: z.string(),
  path: z.array(z.string()).min(1), // non-empty array of path pointers
  values: z.array(z.union([z.string(), z.number(), z.boolean()]))
    .min(1).optional()
});

// DCQL Credential Query meta schema for jwt_vc_json format
export const DcqlCredentialMetaSchema = z.object({
  // array of arrays of type strings
  type_values: z.array(z.array(z.string())).min(1)
});

// DCQL Credential Query schema
export const DcqlCredentialQuerySchema = z.object({
  // alphanumeric, underscore, or hyphen
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  // Supported credential formats
  format: z.enum(['jwt_vc_json', 'ldp_vc']),
  multiple: z.boolean().default(false),
  require_cryptographic_holder_binding: z.boolean().default(true),
  meta: DcqlCredentialMetaSchema.optional(),
  claims: z.array(DcqlClaimsSchema).min(1).optional()
  // TODO: claim_sets processing
  // claim_sets: z.array(z.array(z.string())).min(1).optional()
}).refine(() => {
  // claim_sets MUST NOT be present if claims is absent
  // if(data.claim_sets && !data.claims) {
  //   return false;
  // }
  return true;
}, {
  message: 'claim_sets cannot be present without claims'
});

// DCQL Credential Set Query schema
export const DcqlCredentialSetQuerySchema = z.object({
  // non-empty array of arrays of credential IDs
  options: z.array(z.array(z.string()).min(1)).min(1),
  required: z.boolean().default(true)
});

// DCQL Query schema
export const DcqlQuerySchema = z.object({
  credentials: z.array(DcqlCredentialQuerySchema).min(1) // non-empty array
  // TODO: credential_sets processing
  // credential_sets: z.array(DcqlCredentialSetQuerySchema).min(1).optional()
});

// OpenCred Query format schema
export const OpenCredQuerySchema = z.array(z.object({
  type: z.array(z.string()).optional(),
  context: z.array(z.string()).optional(),
  fields: z.record(z.string(), z.array(z.string())).optional(),
  fieldsToRetain: z.record(z.string(), z.array(z.string())).optional(),
  format: z.array(
    z.enum(['jwt_vc_json', 'ldp_vc', 'mso_mdoc'])).default(['ldp_vc'])
})).min(1);

// Query by Example schema for lightweight VC queries
export const QueryByExampleSchema = z.object({
  '@context': z.array(z.string()).min(1),
  type: z.array(z.string()).min(1)
});

export const availableWallets = [
  'cadmv-android', 'cadmv-ios', 'lcw', 'google-wallet', 'apple-wallet',
  'vcalm-interaction'];

// UI-facing interaction methods a connection option may name. These are the
// picker-entry methods (`computeExchangeOptions` emits these on each entry's
// `method`), not the lower-level `INTERACTION_METHODS_LIST` (`qr`/`link`/...):
// a picker entry is keyed on `qr-and-link` / `qr-and-copy`, which is the pair a
// declaration selects.
export const CONNECTION_OPTION_METHODS = [
  'dcapi', 'qr-and-link', 'qr-and-copy', 'chapi'];

// Base Workflow schema
export const BaseWorkflowSchema = z.object({
  clientId: z.string(), // Used to identify the workflow
  clientSecret: z.string(), // To authenticate exchange API requests

  // Legacy fallback identifier for URL-path resolution
  workflowId: z.string().regex(/^[a-zA-Z0-9_-]+$/).optional(),

  configFrom: z.string().optional(), // Used to reference a different workflow
  name: z.string().optional(),
  description: z.string().optional(),
  brand: BrandSchema.optional(),
  caStore: z.boolean().default(true), // If false, cert/x5c checks are skipped

  // By default, experimental DC API is disabled
  dcApiEnabled: z.boolean().default(false),

  // Whether the Interaction URL (qr-and-copy) profile is a default
  // (locked-on) picker option. When undefined here, inherits from
  // options.interactEnabled (global default: true).
  interactEnabled: z.boolean().optional(),

  // Whether the connection-option picker entrypoint (the "other ways to
  // connect" control that lets a user browse and switch between connection
  // options) is offered. When undefined here, inherits from
  // options.connectionPickerEnabled (global default: true), which preserves
  // today's behaviour: the entrypoint shows whenever more than one option
  // exists. When false, the entrypoint is never offered even with several
  // viable options; the user stays on the current option and the "try another
  // way" error-recovery fallback is unaffected. Deliberately independent of
  // `connectionOptions`: the two are set and reversed separately.
  connectionPickerEnabled: z.boolean().optional(),

  // Per-workflow override for the deprecated TWDIW StatusList2021 handler.
  // When undefined, inherits options.twdiwStatusList2021Enabled (global
  // default: false). Set true only on workflows that consume TWDIW VCs.
  twdiwStatusList2021Enabled: z.boolean().optional(),

  // Per-workflow override: accept a holder's jwk_jcs-pub did:key whose embedded
  // JWK is in a non-canonical member order. When undefined, inherits
  // options.acceptNonCanonicalJwkJcsPub (global default: false), which keeps
  // strict one-key-one-DID resolution. Set true only on workflows that must
  // interoperate with a wallet that serializes JWK members non-canonically;
  // coordinate validity is still enforced. Scoped to holder-key resolution
  // during presentation verification, not issuer trust.
  acceptNonCanonicalJwkJcsPub: z.boolean().optional(),

  // Per-workflow override for the OID4VP request profile OpenCred sends. When
  // undefined, inherits options.OID4VPdefault (global default:
  // 'OID4VP-combined'). Accepts the same set of profiles as the deployment-wide
  // option. Lets several workflows serve wallets that require different
  // profiles from one deployment.
  oid4vpProfile: z.enum(OID4VP_PROFILE_VALUES).optional(),

  wallets: z.array(z.enum(availableWallets)).optional(),

  // Wallet launch buttons for the DC API interaction method. Each button
  // requests all of its `profiles` together in a single
  // `navigator.credentials.get()` call, so that e.g. Google Wallet answers the
  // `google-wallet` request while Apple Wallet answers `apple-wallet` and the
  // CA DMV wallet — which reads either format — may answer either.
  //
  // OPTIONAL. When absent, the UI derives one button per enabled compatible
  // wallet, which is the pre-existing behavior.
  //
  // Profile order is significant: it is the order of the DC API `requests`
  // array, which may determine which handler the OS offers first and which
  // format a wallet that reads several formats answers with.
  //
  // Two profiles that emit the same DC API protocol identifier may not share a
  // button — see `validateDcApiButtons`.
  dcApiButtons: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    label: z.string().optional(),
    labelKey: z.string().optional(),
    // Optional desktop-specific i18n label key. On a desktop browser the DC API
    // launch resolves to a cross-device QR flow, so a workflow can label the
    // button accordingly (e.g. "Generate QR Code to Scan") while `labelKey`
    // stays the mobile same-device label. When unset, the button uses
    // `labelKey` on every device.
    desktopLabelKey: z.string().optional(),
    profiles: z.array(z.string()).min(1)
  }).refine(b => b.label !== undefined || b.labelKey !== undefined, {
    message: 'dcApiButtons entry requires `label` or `labelKey`'
  })).optional(),

  // Ordered declaration of the connection options offered for this workflow.
  // Each entry names one picker entry by its interaction `method` and,
  // optionally, its `profile` — the pair a picker entry is keyed on. It SELECTS
  // AND ORDERS the derived options rather than replacing them: an unconfigured
  // workflow derives exactly as before, and a declared entry that is not viable
  // on the current device or exchange is simply absent, so the next declared
  // entry is promoted. Nothing here changes what renders yet — that is the next
  // issue; this delivers the config surface and its load-time validation.
  //
  // `profile` is omitted for a method's aggregate entry — notably the DC API
  // all-wallets aggregator, whose derived entry carries `profile: null`; a
  // non-`dcapi` method must name its profile. `label`/`labelKey` override the
  // option's own label and `destinationLabel`/`destinationLabelKey` name it as
  // a switch-link destination, each key-first with a literal fallback.
  //
  // Statically impossible entries fail config load — see
  // `validateConnectionOptions`; wallet/format/device viability stays derived.
  connectionOptions: z.array(z.object({
    method: z.enum(CONNECTION_OPTION_METHODS),
    profile: z.string().optional(),
    label: z.string().optional(),
    labelKey: z.string().optional(),
    destinationLabel: z.string().optional(),
    destinationLabelKey: z.string().optional()
  })).optional(),

  // The wallets promoted by the install invitation (the "suggested apps" block
  // at the bottom of the exchange page). PROMOTION IS SEPARATE FROM ENABLEMENT:
  // a workflow may enable a wallet that ships preinstalled on the device and
  // still not want to advertise it, so this is its own list rather than the
  // enabled `wallets` set. When absent, the invitation promotes what it shows
  // today — every enabled wallet with a storefront for the current platform.
  // When present, only these wallet identifiers are promoted, still filtered to
  // the platform's storefront. An identifier with no storefront for the current
  // platform simply contributes no row.
  promotedWallets: z.array(z.enum(availableWallets)).optional(),

  oidc: OpenIdConnectSchema.optional(),
  callback: CallbackSchema.optional(),
  translations: z.record(z.string(), z.record(z.string(), z.string()))
    .optional(), // Override default text labels in the UI
  trustedCredentialIssuers: z.array(z.string()).optional(),
  untrustedVariableAllowList: z.array(z.string()).default([]),
  // Values pulled from exchange variables (e.g. a callback response) to display
  // on the success view. `path` is a JSONPath into exchange.variables. Provide
  // a literal `label` and/or an i18n `labelKey` (at least one). The frontend
  // prefers `labelKey` when it resolves in the current locale, else `label`.
  // Present-only: unresolved paths are skipped.
  successViewFields: z.array(z.object({
    path: z.string(),
    label: z.string().optional(),
    labelKey: z.string().optional()
  }).refine(f => f.label !== undefined || f.labelKey !== undefined, {
    message: 'each successViewFields entry requires a label or labelKey'
  })).default([]),
  public: z.boolean().default(false)
});

export const PresetWorkflowSchema = z.object({
  ...BaseWorkflowSchema.shape,
  type: z.literal('preset'),
  preset: z.string() // The name of the built-inpreset to use
}).transform(data => {
  return {
    ...data,
    ...presets[data.preset]?.workflow ?? {}
  };
});

// VC API Workflow schema
export const VcApiWorkflowSchema = z.object({
  ...BaseWorkflowSchema.shape,
  type: z.literal('vc-api'),
  capability: z.string().optional(), // authenticate exchange zCAP API requests
  clientSecret: z.string().optional(), // zcap secret
  baseUrl: z.url().optional(), // May be included in capability
  verifiablePresentationRequest: z.string()
});

/**
 * Validate a workflow's `dcApiButtons` against the DC API protocol map, adding
 * issues to a zod refinement context.
 *
 * Two checks:
 *
 * 1. Every profile must be a DC API profile. A profile that produces a signed
 *    JAR JWT rather than a DC API wire envelope cannot be one element of a
 *    multi-profile request.
 * 2. No two profiles in one button may emit the same DC API protocol
 *    identifier. This is what makes response routing deterministic: a wallet
 *    response identifies its request by protocol, so two pending requests
 *    sharing a protocol would be ambiguous. Such a button is also redundant by
 *    construction — one request already reaches every wallet that reads that
 *    format.
 *
 * Profiles are resolved through `identifyProfile` **before** the protocol
 * lookup, because `identifyProfile` redirects: `cadmv-android` and
 * `18013-7-Annex-D` both become `18013-7-Annex-D-spruceid` when
 * `dcApiNamespaceQuery` is set, and the Annex C lane likewise. Validating raw
 * configured names would let a colliding pair through whenever a redirect
 * collapses two distinct names onto one handler.
 *
 * Errors report the **configured** profile name, mentioning the resolved name
 * only when it differs. `identifyProfile` silently falls back to the default
 * OID4VP profile for an unrecognized profile, so a typo surfaces here as "not a
 * DC API profile"; naming only the resolved profile would make that
 * unintelligible.
 *
 * @param {object} options - Options.
 * @param {object} options.workflow - Workflow config being validated; supplies
 *   `dcApiButtons` and the `dcApiNamespaceQuery` that steers redirects.
 * @param {object} options.ctx - Zod refinement context.
 * @returns {void}
 */
export function validateDcApiButtons({workflow, ctx}) {
  const buttons = workflow?.dcApiButtons;
  if(!Array.isArray(buttons) || buttons.length === 0) {
    return;
  }

  const seenIds = new Set();
  buttons.forEach((button, index) => {
    if(seenIds.has(button.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `dcApiButtons["${button.id}"]: duplicate id`,
        path: ['dcApiButtons', index, 'id']
      });
    }
    seenIds.add(button.id);

    // profile -> the configured names that resolved to it
    const byProtocol = new Map();
    for(const configured of button.profiles) {
      const {profile: resolved} = identifyProfile({
        profile: configured,
        workflow
      });
      const protocol = dcApiProtocolForProfile({profile: resolved});
      const shown = resolved === configured ?
        `"${configured}"` : `"${configured}" (resolved to "${resolved}")`;

      if(protocol === null) {
        ctx.addIssue({
          code: 'custom',
          message:
            `dcApiButtons["${button.id}"]: profile ${shown} is not a DC API ` +
            'profile, so it cannot be part of a DC API button. DC API ' +
            'profiles are: ' +
            `${Object.keys(PROFILE_DC_API_PROTOCOL).join(', ')}.`,
          path: ['dcApiButtons', index, 'profiles']
        });
        continue;
      }

      const collision = byProtocol.get(protocol);
      if(collision !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message:
            `dcApiButtons["${button.id}"]: profiles "${collision}" and ` +
            `"${configured}" both use DC API protocol "${protocol}". A ` +
            'button must not request the same wire format twice — one ' +
            'request already reaches every wallet that reads that format.',
          path: ['dcApiButtons', index, 'profiles']
        });
        continue;
      }
      byProtocol.set(protocol, configured);
    }
  });
}

/**
 * Validate a workflow's `connectionOptions` against what it can statically
 * offer, adding issues to a zod refinement context.
 *
 * Connection options SELECT AND ORDER the derived picker entries; they never
 * replace derivation. So validation here catches only the static impossibility
 * issue 003 settled on — the mistyped or incoherent declaration that could
 * never match a derived option and would therefore silently vanish, the exact
 * fallback-with-no-fallback failure this validation exists to prevent:
 *
 * 1. A profile the workflow does not enable — read as a profile the platform
 *    does not know at all. A typo surfaces here rather than silently dropping
 *    an option.
 * 2. A method that profile does not offer, per
 *    `staticInteractionMethodsForProfile`.
 *
 * What is NOT checked here is deliberately left to derivation (issue 003 §5),
 * matching the same bargain the `dcApiButtons` validation struck: whether the
 * workflow's query formats reach the profile, whether the exchange offers it,
 * whether a wallet answers it, whether this device can run the method, whether
 * a `walletCertificates` entry exists. A declared entry non-viable for any of
 * those reasons is absent from what derivation produced and the next entry is
 * promoted — no config error. Notably a coherent method/profile pair whose
 * format the workflow's query does not request is a skip, not a failure,
 * exactly as a `dcApiButtons` profile with no matching format is silently
 * skipped.
 *
 * A `dcapi` entry may omit `profile` (it selects the DC API aggregator, whose
 * derived entry carries `profile: null`); any other method must name one.
 *
 * @param {object} options - Options.
 * @param {object} options.workflow - Workflow config being validated; supplies
 *   `connectionOptions`.
 * @param {object} options.ctx - Zod refinement context.
 * @returns {void}
 */
export function validateConnectionOptions({workflow, ctx}) {
  const options = workflow?.connectionOptions;
  if(!Array.isArray(options) || options.length === 0) {
    return;
  }

  options.forEach((option, index) => {
    const {method, profile} = option;

    // The DC API aggregator entry names no profile (its derived entry's
    // `profile` is null). Every other method's picker entry is keyed on a
    // profile, so it must name one.
    if(profile === undefined) {
      if(method !== 'dcapi') {
        ctx.addIssue({
          code: 'custom',
          message:
            `connectionOptions[${index}]: method "${method}" requires a ` +
            '`profile`; only the `dcapi` aggregator entry may omit it.',
          path: ['connectionOptions', index, 'profile']
        });
      }
      return;
    }

    // 1. A profile no picker entry can ever key on — a typo or a profile the
    // platform does not know.
    if(!PROFILES_LIST.includes(profile)) {
      ctx.addIssue({
        code: 'custom',
        message:
          `connectionOptions[${index}]: profile "${profile}" is not a known ` +
          `profile. Known profiles are: ${PROFILES_LIST.join(', ')}.`,
        path: ['connectionOptions', index, 'profile']
      });
      return;
    }

    // 2. A method the profile does not offer.
    const methods = staticInteractionMethodsForProfile(profile);
    if(!methods.includes(method)) {
      const offered = methods.join(', ') || 'none';
      ctx.addIssue({
        code: 'custom',
        message:
          `connectionOptions[${index}]: profile "${profile}" does not offer ` +
          `the "${method}" interaction method. It offers: ${offered}.`,
        path: ['connectionOptions', index, 'method']
      });
    }
  });
}

// Native Workflow schema
export const NativeWorkflowSchema = z.object({
  ...BaseWorkflowSchema.shape,
  type: z.literal('native'),

  // Most versatile format for multi-format conversion
  query: OpenCredQuerySchema.default([]),

  // DC API namespace query for mso_mdoc format w/spruceid handler
  dcApiNamespaceQuery: z.record(z.string(), z.array(z.string())).optional(),

  // OID4VP 1.0 DCQL format (optional override)
  dcql_query: DcqlQuerySchema.optional(),

  // Presentation Exchange verifiablePresentationRequest format
  // (optional override)
  verifiablePresentationRequest: z.string().optional()
}).transform(data => {
  // If dcApiNamespaceQuery is present, transform it to query format to
  // support rendering (dcApiNamespaceQuery has higher precedence)
  if(data.dcApiNamespaceQuery) {
    return {
      ...data,
      query: [{
        fields: data.dcApiNamespaceQuery,
        format: ['mso_mdoc']
      }]
    };
  }
  return data;
}).refine(data => {
  // Ensure query has at least 1 element after transformation
  return data.query && data.query.length >= 1;
}, {
  message: 'query must have at least 1 element',
  path: ['query']
}).superRefine((data, ctx) => {
  // Validated here rather than on BaseWorkflowSchema because the profile
  // redirects depend on `dcApiNamespaceQuery`, which is native-only. The DC API
  // interaction itself is native-only too (see
  // `NativeWorkflowService.authorizationRequestMiddleware`).
  validateDcApiButtons({workflow: data, ctx});
  // Native-only too: the picker and its derived options — the thing a
  // connection-options declaration selects and orders — are a native-workflow
  // concern, and the `query` its format check reads is native-only. Validated
  // after the transform above so a `dcApiNamespaceQuery`-derived query is in
  // place.
  validateConnectionOptions({workflow: data, ctx});
});

// Entra Workflow schema
export const EntraWorkflowSchema = z.object({
  ...BaseWorkflowSchema.shape,
  type: z.literal('microsoft-entra-verified-id'),
  acceptedCredentialType: z.string(),
  credentialVerificationPurpose: z.string().optional(),
  allowRevokedCredentials: z.boolean().default(false),
  validateLinkedDomain: z.boolean().default(false),
  apiBaseUrl: z.url(),
  apiLoginBaseUrl: z.url(),
  apiTenantId: z.string(),
  apiClientId: z.string(),
  apiClientSecret: z.string(),
  verifierDid: z.string(),
  verifierName: z.string()
});

// Union of all workflow types
export const WorkflowSchema = z.discriminatedUnion('type', [
  PresetWorkflowSchema,
  VcApiWorkflowSchema,
  NativeWorkflowSchema,
  EntraWorkflowSchema
]);

export const availableExchangeProtocols = ['openid4vp', 'chapi'];

/** Options schema with validation to clamp time ranges as appropriate. */
export const OptionsSchema = z.object({
  exchangeProtocols: z.array(z.enum(availableExchangeProtocols))
    .default(['openid4vp', 'chapi']),
  wallets: z.array(z.enum(availableWallets))
    .default(['cadmv-android', 'cadmv-ios', 'lcw']),
  recordExpiresDurationMs: z.number()
    .default(24 * 60 * 60 * 1000) // 1 day in milliseconds
    .transform(val => Math.floor(Math.max(
      Math.min(val, 24 * 60 * 60 * 1000 * 30), // Max 30 days
      60000 // Min 1 minute
    ))),
  exchangeTtlSeconds: z.number()
    .default(900) // 15 minutes in seconds
    .transform(val => Math.floor(Math.min(
      Math.max(val, 10), // Min 10 seconds
      900 // Max 900 seconds
    ))),
  exchangeTtlDisplayThresholdSeconds: z.number()
    .default(60) // 1 minute
    .transform(val => Math.floor(Math.min(
      Math.max(val, 0), // Min 0 seconds (timer never shows when 0)
      900 // Max matches exchangeTtlSeconds upper bound
    ))),
  includeQRByDefault: z.boolean().default(true),

  // Default visibility of the Interaction URL (qr-and-copy) interaction method
  // in the exchange picker. default true. When false, method is available
  // only via the advanced-settings.
  interactEnabled: z.boolean().default(true),

  // Default for whether the connection-option picker entrypoint is offered.
  // default true, which preserves today's behaviour (the entrypoint shows
  // whenever more than one connection option exists). A workflow may override
  // via its own `connectionPickerEnabled`.
  connectionPickerEnabled: z.boolean().default(true),

  // Show the wallet launch button on desktop qr-and-link screens. Default
  // false: desktop users only see the QR code. Enable as a debugging
  // affordance — the launch link exposes the openid4vp:// request URL via
  // right-click / copy link.
  oid4vpDisplayLinkOnDesktop: z.boolean().default(false),

  OID4VPdefault: z.enum(OID4VP_PROFILE_VALUES).default('OID4VP-combined'),
  workflowListingEnabled: z.boolean().default(false),
  // Enables the non-standard, deprecated TWDIW StatusList2021 credential-
  // status handler (a JWT status-list envelope verified against a jku-
  // published key). Off by default; standard flows reject a
  // StatusList2021Entry as an unsupported status type.
  twdiwStatusList2021Enabled: z.boolean().default(false),
  // Deployment-wide default for accepting a holder's jwk_jcs-pub did:key whose
  // embedded JWK is in a non-canonical member order. Off by default: strict
  // one-key-one-DID resolution, so a non-canonically-ordered did:key is
  // rejected. A workflow may opt in via its own acceptNonCanonicalJwkJcsPub.
  acceptNonCanonicalJwkJcsPub: z.boolean().default(false),
  debug: z.boolean().default(false),
  // Log each verified mdoc's Document Signer certificate and the caStore root
  // it chains to, to learn whether wallets are provisioned through distinct
  // signing certificates. Off by default. A Document Signer certificate
  // normally covers many holders; confirm that per issuer before enabling.
  mdocIssuerCertificateLogging: z.boolean().default(false),

  // Log raw client text on DC API outcome events: the platform error message
  // and cause, and the full User-Agent, under a `diagnostics` key. Default
  // false, which logs only bucketed, hashed, and validated fields. Enable only
  // on a diagnostic deployment (e.g. UAT) that must see unmapped platform
  // error strings; never in production.
  dcApiDiagnostics: z.boolean().default(false),

  // Experimental request-shaping knobs for the google-wallet (x509_hash)
  // profile, used to debug Google Wallet DC API rejection. Defaults
  // preserve the encrypted dc_api.jwt behavior.
  googleWalletRequest: z.object({
    omitState: z.boolean().default(false),
    omitCredentialSets: z.boolean().default(false),
    responseMode: z.enum(['dc_api.jwt', 'dc_api']).default('dc_api.jwt')
  }).default({})
}).transform(data => {
  // exchangeTtlSeconds cannot exceed recordExpiresDurationMs
  const maxExchangeTtl = Math.min(900, data.recordExpiresDurationMs / 1000);
  const clampedTtl = Math.min(data.exchangeTtlSeconds, maxExchangeTtl);
  return {
    ...data,
    exchangeTtlSeconds: clampedTtl,
    exchangeTtlDisplayThresholdSeconds: Math.min(
      data.exchangeTtlDisplayThresholdSeconds, clampedTtl
    )
  };
});

// Audit field schema
export const AuditFieldSchema = z.object({
  type: z.enum(['text', 'number', 'date', 'dropdown']),
  id: z.string(),
  name: z.string(),
  path: z.string(),
  required: z.boolean(),
  options: z.record(z.string(), z.any()).optional()
});

// Audit configuration schema
export const AuditSchema = z.object({
  enable: z.boolean().default(false),
  types: z.array(z.union(
    [
      z.object({
        preset: z.enum(Object.keys(presets))
      }),
      z.object({
        name: z.string(),
        fields: z.array(AuditFieldSchema)
      })
    ]
  )).optional()
}).transform(data => {
  if(!data.enable) {
    return {enable: false};
  }
  // load preset audit configs
  return {
    ...data,
    types: data.types.map(
      t => t.preset ? presets[t.preset]?.auditConfig : t)
  };
}).refine(data => {
  if(data.enable === false) {
    return true;
  }
  for(const type of data.types) {
    if(!type.fields) {
      continue;
    }
    const paths = type.fields.map(f => f.path);
    const sortedPaths = paths.sort();
    const hasUniquePaths = sortedPaths.every(
      (currentPath, currentIndex) =>
        currentIndex === 0 || currentPath !== sortedPaths[currentIndex - 1]
    );
    if(!hasUniquePaths) {
      return false;
    }
  }
  return true;
}, {
  message: 'Each field in "audit.types[].fields" must have a unique "path".'
});

// reCAPTCHA schema with conditional validation
export const ReCaptchaSchema = z.object({
  enable: z.boolean().default(false),
  version: z.number().refine(val => val === 2 || val === 3).optional(),
  siteKey: z.string().optional(),
  secretKey: z.string().optional(),
  pages: z.array(z.string()).default([])
}).refine(data => {
  // If enable is true, version, siteKey, and secretKey are required
  if(data.enable) {
    return data.version !== undefined &&
           data.siteKey !== undefined &&
           data.secretKey !== undefined;
  }
  return true;
}, {
  message: 'When reCaptcha.enable is true, version, siteKey, and ' +
    'secretKey are required'
});

// DID Web schema
export const DidWebSchema = z.object({
  mainEnabled: z.boolean().default(false),
  linkageEnabled: z.boolean().default(false),
  mainDocument: z.preprocess(
    val => typeof val === 'string' ? JSON.parse(val) : val,
    z.record(z.string(), z.unknown())
  ).optional(),
  linkageDocument: z.preprocess(
    val => typeof val === 'string' ? JSON.parse(val) : val,
    z.record(z.string(), z.unknown())
  ).optional()
});

// Signing key schema
export const SigningKeySchema = z.object({
  type: z.enum(['ES256', 'RS256']),
  id: z.string().optional(),
  purpose: z.array(z.string()).refine(val => val.length > 0, {
    message: 'Purpose must be an array of at least one string'
  }),
  privateKeyPem: z.string(),
  // Optional: derived from certificatePem when omitted (see
  // fillPublicKeysFromCertificates). Required only when no certificate is
  // supplied, since there is then nothing to derive it from.
  publicKeyPem: z.string().optional(),
  certificatePem: z.string().optional()
});

/** Base fields shared by all wallet-certificate entries. */
const WalletCertificateBase = z.object({
  id: z.string().min(1),
  type: z.enum(['ES256']),
  privateKeyPem: z.string(),
  // Optional: derived from certificatePem when omitted (see
  // fillPublicKeysFromCertificates). certificatePem is always required here,
  // so a wallet entry always has something to derive from.
  publicKeyPem: z.string().optional(),
  certificatePem: z.string(),
  displayName: z.string().optional()
});

export const AppleWalletCertificateSchema = WalletCertificateBase.extend({
  wallet: z.literal('apple-wallet'),
  apple: z.object({}).optional()
});

export const GoogleWalletCertificateSchema = WalletCertificateBase.extend({
  wallet: z.literal('google-wallet'),
  // Google-Wallet-specific settings. `rpMetadataBytes` is the
  // Base64URL-encoded CBOR relying-party metadata Google requires in
  // client_metadata.gw_rp_metadata_bytes (stored verbatim).
  google: z.object({
    rpMetadataBytes: z.string().optional()
  }).optional()
});

export const WalletCertificateSchema = z.discriminatedUnion('wallet', [
  AppleWalletCertificateSchema,
  GoogleWalletCertificateSchema
]);

const FontSourceSchema = z.object({
  woff: z.url(),
  woff2: z.url()
});

const FontUrlsSchema = z.object({
  regular: FontSourceSchema,
  italic: FontSourceSchema,
  bold: FontSourceSchema,
  boldItalic: FontSourceSchema,
  extraBoldItalic: FontSourceSchema
});

// Main OpenCred configuration schema
export const OpenCredConfigSchema = z.object({
  options: OptionsSchema.optional(),
  workflows: z.array(WorkflowSchema),
  defaultLanguage: z.string().optional(),
  translations: z.record(z.string(), z.record(z.string(), z.string()))
    .optional(),
  customTranslateScript: z.string().optional(),
  defaultBrand: BrandSchema.default(DEFAULT_BRAND),
  fontUrls: FontUrlsSchema.optional(),
  didWeb: DidWebSchema.default({mainEnabled: true, linkageEnabled: false}),
  signingKeys: z.array(SigningKeySchema).default([]),
  trustedCredentialIssuers: z.array(z.string()).optional(),
  caStore: z.array(z.object({pem: z.string()})).default([])
    .transform(arr => arr.map(item => item.pem)),
  walletCertificates: z.array(WalletCertificateSchema).default([]),
  reCaptcha: ReCaptchaSchema.default({
    enable: false,
    pages: []
  }),
  audit: AuditSchema.default({enable: false})
}).transform(data => {
  // A certificate already embeds its public key, so publicKeyPem is optional:
  // fill it in from certificatePem for any entry that omits it, before any
  // downstream code (or validateWalletCertificates) reads it.
  fillPublicKeysFromCertificates(data.signingKeys, 'signingKeys');
  fillPublicKeysFromCertificates(data.walletCertificates, 'walletCertificates');
  validateSigningKeys(data.signingKeys);
  validateWalletCertificates(data.walletCertificates);
  // Ensure options is populated with field-level defaults from OptionsSchema
  // Parse through OptionsSchema to apply defaults for any missing fields
  return {
    ...data,
    options: data.options !== undefined ?
      OptionsSchema.parse(data.options) :
      OptionsSchema.parse({})
  };
});

/**
 * Fields from a parent workflow that configFrom is allowed to inherit.
 * Only base/shared fields — type-specific fields (query, protocol settings)
 * are never inherited.
 */
export const INHERITABLE_FIELDS = [
  'name',
  'description',
  'brand',
  'caStore',
  'dcApiEnabled',
  'interactEnabled',
  'connectionPickerEnabled',
  'acceptNonCanonicalJwkJcsPub',
  'oid4vpProfile',
  'wallets',
  'dcApiButtons',
  'connectionOptions',
  'promotedWallets',
  'oidc',
  'callback',
  'translations',
  'trustedCredentialIssuers',
  'untrustedVariableAllowList',
  'successViewFields',
  'public',
  'clientSecret'
];

/**
 * Resolve configFrom inheritance for a workflow. Returns only the
 * inheritable base fields from the referenced parent workflow.
 *
 * Constraints:
 * - Parent must exist in the workflows array.
 * - Parent must not itself use configFrom (max 1 level of inheritance).
 *
 * @param {object} options - Options object.
 * @param {object} options.workflow - The child workflow with configFrom set.
 * @param {Array} options.workflows - Array of all workflow configurations.
 * @returns {object} - Object containing only inheritable fields from parent.
 */
export const resolveConfigFrom = ({workflow, workflows}) => {
  const parent = workflows.find(r => r.clientId === workflow.configFrom);
  if(!parent) {
    const error = new Error(
      `[${workflow.clientId}]: configFrom "${workflow.configFrom}" not found`
    );
    logger.error(error.message);
    throw error;
  }

  if(parent.configFrom) {
    const error = new Error(
      `[${workflow.clientId}]: configFrom target "${parent.clientId}" itself ` +
      `uses configFrom — only 1 level of inheritance is allowed`
    );
    logger.error(error.message);
    throw error;
  }

  logger.info(
    `[${workflow.clientId}]: inheriting base config from ` +
    `"${parent.clientId}"`
  );

  if(parent.type && workflow.type && parent.type !== workflow.type) {
    logger.info(
      `[${workflow.clientId}]: cross-type configFrom inheritance ` +
      `(parent: ${parent.type}, child: ${workflow.type})`
    );
  }

  // Pick only inheritable fields from the parent
  const inherited = {};
  for(const field of INHERITABLE_FIELDS) {
    if(field in parent) {
      inherited[field] = parent[field];
    }
  }

  return inherited;
};

/**
 * Deep-merge translations from parent and child at the per-locale level.
 * Each locale is shallow-merged: child keys override parent keys within the
 * same locale; parent-only keys are preserved. Locales absent on the child
 * are inherited wholesale from the parent.
 *
 * @param {object|undefined} parentTranslations - Parent translations object.
 * @param {object|undefined} childTranslations - Child translations object.
 * @returns {object|undefined} - Merged translations, or undefined if both
 *   inputs are falsy.
 */
export const mergeTranslations = (parentTranslations, childTranslations) => {
  if(!parentTranslations && !childTranslations) {
    return undefined;
  }
  if(!parentTranslations) {
    return childTranslations;
  }
  if(!childTranslations) {
    return parentTranslations;
  }

  const merged = {...parentTranslations};
  for(const locale of Object.keys(childTranslations)) {
    merged[locale] = {
      ...(parentTranslations[locale] ?? {}),
      ...childTranslations[locale]
    };
  }
  return merged;
};

const withRootIssuers = ({opencred, workflow}) => {
  if(workflow.trustedCredentialIssuers !== undefined ||
    !Array.isArray(opencred.trustedCredentialIssuers)) {
    return workflow;
  }
  return {
    ...workflow,
    trustedCredentialIssuers: [...opencred.trustedCredentialIssuers]
  };
};

/**
 * Populate workflow with defaults from root brand and configFrom parent.
 *
 * When configFrom is set, only base/shared fields are inherited from the
 * parent workflow. Type-specific fields (query, dcql_query, etc.) are never
 * inherited — the child must always provide its own type and credential
 * request configuration.
 *
 * A workflow that omits trustedCredentialIssuers, after configFrom
 * inheritance, falls back to the root-level list. An explicit [] opts out.
 *
 * @param {object} options - Options object.
 * @param {object} options.opencred - The opencred configuration object.
 * @param {Array} options.workflows - Array of workflow configurations.
 * @param {object} options.workflow - The workflow configuration to populate.
 * @returns {object} - Workflow configuration object with defaults applied.
 */
export const applyWorkflowDefaults = ({opencred, workflows, workflow}) => {
  const baseBrand = {...DEFAULT_BRAND, ...(opencred.defaultBrand ?? {})};

  if(workflow.configFrom) {
    if(typeof workflow.configFrom !== 'string') {
      const error = new Error(
        `[${workflow.clientId}]: configFrom must be a string`
      );
      logger.error(error.message);
      throw error;
    }

    const inherited = resolveConfigFrom({workflow, workflows});

    // Brand merge: baseBrand → parent brand → child brand
    const parentBrand = inherited.brand ?
      {...baseBrand, ...inherited.brand} : baseBrand;
    const mergedBrand = {...parentBrand, ...(workflow.brand ?? {})};

    // Translations merge: parent.<locale> → child.<locale> (per-key)
    const mergedTranslations = mergeTranslations(
      inherited.translations, workflow.translations
    );

    return withRootIssuers({opencred, workflow: {
      ...inherited,
      ...workflow,
      brand: mergedBrand,
      ...(mergedTranslations && {translations: mergedTranslations})
    }});
  }

  // No configFrom: merge base brand with workflow's brand overrides
  const mergedBrand = {...baseBrand, ...(workflow.brand ?? {})};
  return withRootIssuers({opencred, workflow: {
    ...workflow,
    brand: mergedBrand
  }});
};

/**
 * Fill in publicKeyPem from certificatePem for any entry that omits it.
 *
 * A certificate already embeds its public key, so requiring the operator to
 * paste publicKeyPem separately is redundant — and a redundant field can be
 * filled with a value that does not belong to the certificate. When an entry
 * supplies a certificatePem but no publicKeyPem, derive the latter from the
 * former. An entry with neither has nothing to derive from and is a hard
 * configuration error.
 *
 * An explicitly supplied publicKeyPem is left untouched, so existing
 * configurations are unaffected.
 *
 * @param {Array} entries - SigningKeys or walletCertificates entries.
 * @param {string} label - Config key name, for error messages.
 */
export function fillPublicKeysFromCertificates(entries, label) {
  for(const entry of entries) {
    if(entry.publicKeyPem) {
      continue;
    }
    const id = entry.id ?? entry.type;
    if(!entry.certificatePem) {
      throw new Error(
        `${label}[${id}]: publicKeyPem is required when no ` +
        `certificatePem is provided`
      );
    }
    try {
      const cert = new crypto.X509Certificate(entry.certificatePem);
      entry.publicKeyPem = cert.publicKey.export({type: 'spki', format: 'pem'});
    } catch(err) {
      throw new Error(
        `${label}[${id}]: unable to derive publicKeyPem from ` +
        `certificatePem: ${err.message}`,
        {cause: err}
      );
    }
  }
}

/**
 * Warn when a signing key does not match its certificate.
 *
 * A signing key may carry a certificatePem (used in the x5c header of
 * authorization-request JARs). When it does, the key must be the certificate's
 * key pair: the private key — and the public key, whether the operator supplied
 * it or it was derived — must equal the certificate's embedded public key. A
 * mismatch means signatures produced with the key will not verify against the
 * certificate the deployment presents, which is the shape of the production
 * incident this check exists to catch.
 *
 * Warn-only (never throws): a key/certificate mismatch should surface loudly at
 * startup but must not take a running deployment down. Signing keys with no
 * certificatePem have nothing to check against and are skipped.
 *
 * @param {Array} entries - Parsed signingKeys entries.
 */
export function validateSigningKeys(entries) {
  for(const entry of entries) {
    if(!entry.certificatePem) {
      continue;
    }
    const label = entry.id ?? entry.type;

    let certPublicDer;
    try {
      const cert = new crypto.X509Certificate(entry.certificatePem);
      certPublicDer = cert.publicKey.export({type: 'spki', format: 'der'});
    } catch(err) {
      logger.warning(
        `signingKeys[${label}]: unable to parse certificatePem: ` +
        err.message
      );
      continue;
    }

    // publicKeyPem ↔ cert (warn only). Trivially true when publicKeyPem was
    // derived from the certificate; meaningful when the operator supplied it.
    try {
      const providedDer = crypto.createPublicKey(entry.publicKeyPem).export(
        {type: 'spki', format: 'der'}
      );
      if(!certPublicDer.equals(providedDer)) {
        logger.warning(
          `signingKeys[${label}]: publicKeyPem does not match the ` +
          `certificate's public key`
        );
      }
    } catch(err) {
      logger.warning(
        `signingKeys[${label}]: unable to compare publicKeyPem to the ` +
        `certificate: ${err.message}`
      );
    }

    // privateKeyPem ↔ cert (warn only). Catches a private/public key pair that
    // matches itself but does not belong to the certificate.
    try {
      const derivedDer = crypto.createPublicKey(
        crypto.createPrivateKey(entry.privateKeyPem)
      ).export({type: 'spki', format: 'der'});
      if(!certPublicDer.equals(derivedDer)) {
        logger.warning(
          `signingKeys[${label}]: privateKeyPem does not correspond to the ` +
          `certificate's public key; JARs signed with this key will not ` +
          `verify against the certificate`
        );
      }
    } catch(err) {
      logger.warning(
        `signingKeys[${label}]: unable to derive public key from ` +
        `privateKeyPem: ${err.message}`
      );
    }
  }
}

/**
 * Validate wallet-certificate entries post-zod-parse.
 *
 * Hard-fails (throws) on:
 * - duplicate `id` across entries
 * - unparseable `privateKeyPem` or `certificatePem`.
 *
 * Warns (via logger, continues) on:
 * - leaf cert SPKI does not match `publicKeyPem`
 * - notBefore is future / notAfter is past (according to the leaf cert)
 * - private key does not match the leaf cert's public key.
 *
 * @param {Array} entries - Parsed walletCertificates entries.
 */
export function validateWalletCertificates(entries) {
  const seenIds = new Set();
  for(const entry of entries) {
    if(seenIds.has(entry.id)) {
      throw new Error(
        `walletCertificates: duplicate id "${entry.id}"`
      );
    }
    seenIds.add(entry.id);

    let privateKeyObj;
    try {
      privateKeyObj = crypto.createPrivateKey(entry.privateKeyPem);
    } catch(err) {
      throw new Error(
        `walletCertificates[${entry.id}]: invalid privateKeyPem: ` +
        err.message,
        {cause: err}
      );
    }

    let cert;
    try {
      cert = new crypto.X509Certificate(entry.certificatePem);
    } catch(err) {
      throw new Error(
        `walletCertificates[${entry.id}]: invalid certificatePem: ` +
        err.message,
        {cause: err}
      );
    }

    // SPKI ↔ publicKeyPem match (warn only).
    try {
      const certSpkiDer = cert.publicKey.export({
        type: 'spki', format: 'der'
      });
      const publicKeyObj = crypto.createPublicKey(entry.publicKeyPem);
      const providedSpkiDer = publicKeyObj.export({
        type: 'spki', format: 'der'
      });
      if(!certSpkiDer.equals(providedSpkiDer)) {
        logger.warning(
          `walletCertificates[${entry.id}]: leaf cert SPKI does not ` +
          `match publicKeyPem; wallets that verify the signature ` +
          `against the cert public key will reject signed requests`
        );
      }
    } catch(err) {
      logger.warning(
        `walletCertificates[${entry.id}]: unable to compare SPKI ` +
        `vs publicKeyPem: ${err.message}`
      );
    }

    // notBefore / notAfter bounds (warn only).
    const now = Date.now();
    const notBefore = Date.parse(cert.validFrom);
    const notAfter = Date.parse(cert.validTo);
    if(Number.isFinite(notBefore) && notBefore > now) {
      logger.warning(
        `walletCertificates[${entry.id}]: notBefore ` +
        `${cert.validFrom} is in the future`
      );
    }
    if(Number.isFinite(notAfter) && notAfter < now) {
      logger.warning(
        `walletCertificates[${entry.id}]: notAfter ` +
        `${cert.validTo} is in the past; wallet will reject the cert`
      );
    }

    // Private-key-matches-cert: derive public key from private key and
    // compare to cert.publicKey. This is stronger than the publicKeyPem
    // check above but is still warn-only (avoid hard-failing on config
    // mismatch per Q17).
    try {
      const derivedPublicDer = crypto.createPublicKey(privateKeyObj).export(
        {type: 'spki', format: 'der'}
      );
      const certPublicDer = cert.publicKey.export(
        {type: 'spki', format: 'der'}
      );
      if(!derivedPublicDer.equals(certPublicDer)) {
        logger.warning(
          `walletCertificates[${entry.id}]: privateKeyPem does not ` +
          `correspond to the leaf cert's public key; ReaderAuth ` +
          `signatures produced with this entry will not verify`
        );
      }
    } catch(err) {
      logger.warning(
        `walletCertificates[${entry.id}]: unable to derive public ` +
        `key from privateKeyPem: ${err.message}`
      );
    }

    // Google Wallet requires relying-party branding metadata in the
    // authorization request (client_metadata.gw_rp_metadata_bytes).
    // Warn-only: a missing/invalid value should not block startup.
    if(entry.wallet === 'google-wallet') {
      const rpMetadataBytes = entry.google?.rpMetadataBytes;
      if(!rpMetadataBytes) {
        logger.warning(
          `walletCertificates[${entry.id}]: google.rpMetadataBytes is ` +
          `not set; Google Wallet requires client_metadata.` +
          `gw_rp_metadata_bytes and may reject requests without it`
        );
      } else if(!_isBase64Url(rpMetadataBytes)) {
        logger.warning(
          `walletCertificates[${entry.id}]: google.rpMetadataBytes is ` +
          `not valid Base64URL; Google Wallet will reject the request`
        );
      }
    }
  }
}

/**
 * Lightweight Base64URL check (no padding). Does not decode CBOR.
 *
 * @param {string} value - Candidate Base64URL string.
 * @returns {boolean} True when the value is a non-empty Base64URL string.
 */
function _isBase64Url(value) {
  return typeof value === 'string' && value.length > 0 &&
    /^[A-Za-z0-9_-]+$/.test(value);
}
