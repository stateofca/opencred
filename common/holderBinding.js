/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

// Holder binding: a presentation is only valid if it is signed by the party
// the credential was issued to. Pure functions; callers pass in the verified
// VP signer and the verified VC.

export const HOLDER_MISMATCH_ERROR =
  'Presentation signer does not match credential subject';
export const NO_SUBJECT_ERROR = 'Credential has no subject identifier';

const KEY_MEMBERS = ['kty', 'crv', 'x', 'y', 'n', 'e'];

const didOf = id => typeof id === 'string' ? id.split('#')[0] : null;

function jwkFromDidJwk(did) {
  if(!did?.startsWith('did:jwk:')) {
    return null;
  }
  try {
    return JSON.parse(
      Buffer.from(did.slice('did:jwk:'.length), 'base64url').toString());
  } catch {
    return null;
  }
}

function sameKey(a, b) {
  if(!a || !b || !a.kty) {
    return false;
  }
  return KEY_MEMBERS.every(member => a[member] === b[member]);
}

/**
 * Collects the subject identifiers a credential names: the VC-JWT `sub`
 * claim and every `credentialSubject.id`.
 *
 * @param {object} options - Options.
 * @param {object} [options.vcPayload] - The decoded VC-JWT payload.
 * @param {object} [options.vc] - The verified credential.
 * @returns {Array<string>} Distinct subject identifiers, possibly empty.
 */
export function credentialSubjectIds({vcPayload, vc} = {}) {
  const subjects = [vc?.credentialSubject ?? []].flat();
  const ids = [vcPayload?.sub, ...subjects.map(subject => subject?.id)]
    .filter(id => typeof id === 'string' && id.length > 0);
  return [...new Set(ids)];
}

/**
 * Checks that the verified signer of a presentation is a subject of the
 * credential it presents. A signer matches a subject when their DIDs are
 * equal (ignoring any key fragment), or when the subject is a `did:jwk`
 * that embeds the signer's public key.
 *
 * @param {object} options - Options.
 * @param {Array<string>} options.subjectIds - From `credentialSubjectIds`.
 * @param {string} [options.signerDid] - The verified VP issuer.
 * @param {object} [options.signerJwk] - The verified VP signing key.
 * @returns {{bound: boolean, error?: string}} The result.
 */
export function checkHolderBinding({subjectIds, signerDid, signerJwk}) {
  if(!subjectIds?.length) {
    return {bound: false, error: NO_SUBJECT_ERROR};
  }
  const signer = didOf(signerDid);
  const bound = subjectIds.some(id => {
    const subject = didOf(id);
    if(signer && subject === signer) {
      return true;
    }
    return sameKey(jwkFromDidJwk(subject), signerJwk);
  });
  return bound ? {bound: true} : {bound: false, error: HOLDER_MISMATCH_ERROR};
}
