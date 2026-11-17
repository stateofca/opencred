/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {config} from '@bedrock/core';
import expect from 'expect.js';
import {generateCertificateChain} from '../utils/x509.js';
import {verifyUtils} from '../../common/utils.js';

// Returns the chain without its root (as presented in x5c) and the root PEM.
async function makeChain(length) {
  const {chain} = await generateCertificateChain({length});
  const root = chain.pop();
  return {x5c: chain, rootPem: root.toString()};
}

describe('x509 chain trust anchoring', function() {
  let trusted;
  let originalCaStore;

  before(async function() {
    trusted = await makeChain(3);
    originalCaStore = config.opencred.caStore;
    config.opencred.caStore = [trusted.rootPem];
  });

  after(function() {
    config.opencred.caStore = originalCaStore;
  });

  it('accepts a two-certificate chain issued by a trusted root (control)',
    async function() {
      const result = await verifyUtils.verifyx509JWT(trusted.x5c);
      expect(result.errors).to.eql([]);
      expect(result.verified).to.be(true);
    });

  // A chain whose root is not in the CA store must be rejected regardless
  // of how many certificates it contains.
  for(const length of [2, 3, 4]) {
    it(`rejects a ${length - 1}-certificate chain from an untrusted root`,
      async function() {
        const untrusted = await makeChain(length);
        const result = await verifyUtils.verifyx509JWT(untrusted.x5c);
        expect(result.verified).to.be(false);
      });
  }
});
