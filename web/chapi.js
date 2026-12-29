/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {config} from '@bedrock/web';

const recommendedHandlerOrigins = [
  'https://demo.1keep.com/'
];

/**
 * Gets credentials using CHAPI.
 *
 * @param {object} options - The options to use.
 * @param {object} options.protocols - The protocol URLs to use (vcapi, OID4VP).
 * @returns {Promise} - A promise that resolves after CHAPI has received
 * the credentials.
 */
export async function getCredentials({protocols}) {
  if(Object.keys(protocols).length === 0) {
    throw new Error(`protocols is a required field`);
  }
  if(!config.options?.exchangeProtocols?.includes('chapi')) {
    throw new Error('CHAPI is disabled for this deployment.');
  }

  // Loading the polyfill creates the cross-origin mediator frame.
  const polyfill = await import('credential-handler-polyfill');
  await polyfill.loadOnce();

  const options = {
    VerifiablePresentation: {},
    recommendedHandlerOrigins,
    protocols
  };
  return navigator.credentials.get({
    web: options
  });
}
