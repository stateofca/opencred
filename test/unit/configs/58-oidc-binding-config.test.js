/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {NativeWorkflowSchema} from '../../../configs/config-utils.js';

import expect from 'expect.js';

const workflow = {
  type: 'native',
  clientId: 'rp',
  clientSecret: 'secret',
  query: [{type: ['VerifiableCredential']}],
  oidc: {redirectUri: 'https://rp.example.gov/cb'}
};

describe('workflow oidc.requireNonce and oidc.requirePkce', () => {
  it('preserves opt-in requirements during config parsing', () => {
    const {oidc} = NativeWorkflowSchema.parse({
      ...workflow,
      oidc: {...workflow.oidc, requireNonce: true, requirePkce: true}
    });
    expect(oidc.requireNonce).to.be(true);
    expect(oidc.requirePkce).to.be(true);
  });

  it('default to false when unset', () => {
    const {oidc} = NativeWorkflowSchema.parse(workflow);
    expect(oidc.requireNonce).to.be(false);
    expect(oidc.requirePkce).to.be(false);
  });

  it('reject a non-boolean value', () => {
    const result = NativeWorkflowSchema.safeParse({
      ...workflow,
      oidc: {...workflow.oidc, requirePkce: 'yes'}
    });
    expect(result.success).to.be(false);
  });
});
