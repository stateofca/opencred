/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import expect from 'expect.js';
import {verifySubmission} from '../../lib/workflows/common/oid4vp-shared.js';

const presentationDefinition = {
  id: 'test-pd',
  input_descriptors: [{
    id: 'vc',
    constraints: {
      fields: [{
        path: ['$.type'],
        filter: {
          type: 'array',
          contains: {type: 'string', const: 'Iso18013DriversLicense'}
        }
      }]
    }
  }]
};

const makeSubmission = format => ({
  id: 'urn:uuid:sub',
  definition_id: presentationDefinition.id,
  descriptor_map: [{
    id: 'vc',
    path: '$',
    format,
    path_nested: {format: 'ldp_vc', path: '$.verifiableCredential[0]'}
  }]
});

const buildExchange = () => ({
  id: 'test-exchange',
  challenge: 'test-challenge-123',
  variables: {
    authorizationRequest: {
      client_id: 'did:web:localhost:22443',
      presentation_definition: presentationDefinition
    }
  }
});

const mdocOnlyWorkflow = {
  clientId: 'test',
  trustedCredentialIssuers: [],
  query: [{type: ['Iso18013DriversLicense'], format: ['mso_mdoc']}]
};

const ldpWorkflow = {
  clientId: 'test',
  trustedCredentialIssuers: [],
  query: [{type: ['Iso18013DriversLicense'], format: ['ldp_vc']}]
};

describe('OID4VP Draft 18 submission format', function() {
  it('rejects an ldp_vp submission on an mso_mdoc-only workflow',
    async function() {
      const result = await verifySubmission({
        workflow: mdocOnlyWorkflow,
        vp_token: {},
        submission: makeSubmission('ldp_vp'),
        exchange: buildExchange()
      });

      expect(result.verified).to.be(false);
      expect(result.errors).to.contain('Format ldp_vp not requested.');
    });

  it('rejects a jwt_vp_json submission on an mso_mdoc-only workflow',
    async function() {
      const result = await verifySubmission({
        workflow: mdocOnlyWorkflow,
        vp_token: {},
        submission: makeSubmission('jwt_vp_json'),
        exchange: buildExchange()
      });

      expect(result.verified).to.be(false);
      expect(result.errors).to.contain('Format jwt_vp_json not requested.');
    });

  it('does not reject an ldp_vp submission on an ldp_vc workflow for format',
    async function() {
      // The ldp_vp format passes the gate for an ldp_vc workflow; verification
      // then proceeds and fails on the empty vp_token, not on the format gate.
      let result;
      try {
        result = await verifySubmission({
          workflow: ldpWorkflow,
          vp_token: {},
          submission: makeSubmission('ldp_vp'),
          exchange: buildExchange()
        });
      } catch(e) {
        expect(e.message).to.not.contain('not requested');
        return;
      }

      expect(result.errors).to.not.contain('Format ldp_vp not requested.');
    });
});
