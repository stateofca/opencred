/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {
  _getDraft18SubmissionFormatErrors,
  verifySubmission
} from '../../lib/workflows/common/oid4vp-shared.js';
import expect from 'expect.js';
import {getInputDescriptors} from '../../lib/workflows/common/oid4vp.js';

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

describe('OID4VP Draft 18 mixed-format descriptor binding', function() {
  const buildRequest = async ({formats, profile, submittedFormats}) => {
    const workflow = {
      clientId: 'test',
      trustedCredentialIssuers: [],
      query: formats.map(format => ({format}))
    };
    const descriptors = await getInputDescriptors({workflow, profile});
    const exchange = buildExchange();
    exchange.variables.profile = profile;
    exchange.variables.authorizationRequest.presentation_definition = {
      id: 'mixed-pd',
      input_descriptors: descriptors
    };
    const submission = {
      id: 'urn:uuid:sub',
      definition_id: 'mixed-pd',
      // Reverse response order to check binding by descriptor ID.
      descriptor_map: descriptors.map(({id}, index) => ({
        id,
        path: '$',
        format: submittedFormats[index],
        path_nested: {
          format: submittedFormats[index] === 'ldp_vp' ?
            'ldp_vc' : 'jwt_vc_json',
          path: '$.verifiableCredential[0]'
        }
      })).reverse()
    };
    return {workflow, exchange, submission};
  };

  it('requires each descriptor to match its own requested format',
    async function() {
      const request = await buildRequest({
        formats: [['jwt_vc_json'], ['ldp_vc']],
        profile: 'OID4VP-combined',
        submittedFormats: ['ldp_vp', 'jwt_vp_json']
      });
      const result = await verifySubmission({...request, vp_token: {}});
      expect(result.verified).to.be(false);
      expect(result.errors).to.eql([
        'Format ldp_vp not requested.',
        'Format jwt_vp_json not requested.'
      ]);
    });

  it('accepts matching formats at the format validation step',
    async function() {
      const request = await buildRequest({
        formats: [['jwt_vc_json'], ['ldp_vc']],
        profile: 'OID4VP-combined',
        submittedFormats: ['jwt_vp_json', 'ldp_vp']
      });
      expect(_getDraft18SubmissionFormatErrors(request)).to.eql([]);
    });

  it('does not allow an alternate VC format for an mdoc-only descriptor',
    async function() {
      const request = await buildRequest({
        formats: [['mso_mdoc'], ['ldp_vc']],
        profile: 'OID4VP-combined',
        submittedFormats: ['ldp_vp', 'ldp_vp']
      });
      const result = await verifySubmission({...request, vp_token: {}});
      expect(result.verified).to.be(false);
      expect(result.errors).to.eql(['Format ldp_vp not requested.']);
    });

  it('accounts for query items omitted from the Draft 18 request',
    async function() {
      const request = await buildRequest({
        formats: [['mso_mdoc'], ['jwt_vc_json'], ['ldp_vc']],
        profile: 'OID4VP-draft18',
        submittedFormats: ['jwt_vp_json', 'ldp_vp']
      });
      expect(_getDraft18SubmissionFormatErrors(request)).to.eql([]);
    });

  it('rejects a request whose descriptors no longer align with the query',
    async function() {
      const request = await buildRequest({
        formats: [['jwt_vc_json'], ['ldp_vc']],
        profile: 'OID4VP-combined',
        submittedFormats: ['jwt_vp_json', 'ldp_vp']
      });
      request.workflow.query.shift();
      expect(_getDraft18SubmissionFormatErrors(request)).to.eql([
        'Workflow query does not match input descriptors.'
      ]);
    });
});
