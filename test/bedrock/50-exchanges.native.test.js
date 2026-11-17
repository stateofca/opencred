/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import * as sinon from 'sinon';
import expect from 'expect.js';
import fs from 'node:fs';
import {klona} from 'klona';

import {
  convertDerCertificateToPem,
  generateCertificateChain
} from '../utils/x509.js';
import {createId, verifyUtils} from '../../common/utils.js';
import {createPresentation, signPresentation} from '@digitalbazaar/vc';
import {
  generatePresentationSubmission,
  generateValidJwtVpToken
} from '../utils/jwtVpTokens.js';
import {clientIdForProfile} from '../../common/oid4vp-utils.js';
import {config} from '@bedrock/core';
import {createExchangeWithAuthRequest} from '../utils/exchanges.js';
import {database} from '../../lib/database.js';
import {documentLoader} from '../utils/testDocumentLoader.js';
import {domainToDidWeb} from '../../lib/didWeb.js';
import {generateValidDidKeyData} from '../utils/dids.js';
import {generateValidSignedCredential} from '../utils/credentials.js';
import {getDocumentLoader} from '../../common/documentLoader.js';
import {logger} from '../../lib/logger.js';
import {withStubs} from '../utils/withStubs.js';

import {NativeWorkflowService} from '../../lib/workflows/native-workflow.js';
import {verifySubmission} from '../../lib/workflows/common/oid4vp-shared.js';

const workflow = {
  type: 'native',
  clientId: 'testworkflow',
  query: [{
    context: [
      'https://www.w3.org/ns/credentials/v2',
      'https://www.w3.org/ns/credentials/examples/v2'
    ],
    type: ['MyPrototypeCredential']
  }],
  verifiablePresentationRequest: JSON.stringify({
    query: {
      type: 'QueryByExample',
      credentialQuery: {
        reason: 'Please present your Driver\'s License',
        example: {
          '@context': [
            'https://www.w3.org/ns/credentials/v2',
            'https://www.w3.org/ns/credentials/examples/v2'
          ],
          type: 'MyPrototypeCredential'
        }
      }
    }
  })
};

// Stubbed verification results name a matching holder so the holder-binding
// check passes; the tests that use them exercise other checks.
const STUB_HOLDER = 'did:example:stub-holder';
const stubVcResult = () => ({
  verified: true, signer: {}, payload: {sub: STUB_HOLDER}
});

describe('Exchanges (Native)', async () => {
  let vp_token;
  let presentation_submission;
  let verifyStub;
  let dbStub;
  let service;

  before(() => {
    service = new NativeWorkflowService();
    const oid4vp = JSON.parse(fs.readFileSync(
      './test/fixtures/oid4vp_di.json'));
    vp_token = oid4vp.vp_token;
    presentation_submission = oid4vp.presentation_submission;
    dbStub = sinon.stub(database.collections.Exchanges, 'insertOne')
      .resolves({insertedId: 'test'});
    sinon.stub(getDocumentLoader(), 'build')
      .returns(() => {
        return Promise.resolve({/* mock resolved value */});
      });
    verifyStub = sinon.stub(verifyUtils, 'verifyPresentationDataIntegrity')
      .resolves({
        verified: true,
        presentationResult: {
          results: [{
            verified: true}
          ]
        },
        credentialResults: [{
          credentialId: 'did:example:testcredential',
          verified: true
        }]});
  });

  after(() => {
    sinon.restore();
  });

  it('should return exchange from createWorkflowSpecificExchange',
    async () => {
      const accessToken = await createId();
      const trustedVariables = {
        workflow,
        accessToken,
        oidc: {
          code: null,
          state: 'test'
        }
      };
      const untrustedVariables = {};

      const exchange = await service.createWorkflowSpecificExchange(
        trustedVariables, untrustedVariables);
      expect(exchange).to.have.property('vcapi');
      expect(exchange).to.have.property('OID4VP');
      expect(exchange.OID4VP).to.contain('request_uri_method=post');
      expect(exchange).to.have.property('id');
      expect(dbStub.called).to.be(true);
    });

  it('should return undefined for vc-api workflow',
    async () => {
      const accessToken = await createId();
      const vcApiWorkflow = klona(workflow);
      vcApiWorkflow.type = 'vc-api';
      const trustedVariables = {
        workflow: vcApiWorkflow,
        accessToken,
        oidc: {
          code: null,
          state: 'test'
        }
      };
      const untrustedVariables = {};

      const exchange = await service.createWorkflowSpecificExchange(
        trustedVariables, untrustedVariables);
      expect(exchange).to.be(undefined);
    });

  it('should get the correct exchange data', async () => {
    const accessToken = await createId();
    const trustedVariables = {
      workflow,
      accessToken,
      oidc: {
        code: null,
        state: 'test'
      }
    };
    const untrustedVariables = {};

    const exchange = await service.createWorkflowSpecificExchange(
      trustedVariables, untrustedVariables);

    expect(exchange).to.have.property('vcapi');
    expect(exchange).to.have.property('OID4VP');
    expect(exchange).to.have.property('id');
  });

  it('should set the right ttl and recordExpiresAt', async () => {
    await withStubs(
      () => {
        const optionsConfigStub = sinon.stub(config.opencred, 'options').value({
          ...config.opencred.options,
          recordExpiresDurationMs: 5000, // 5 seconds
          exchangeTtlSeconds: 16 // 16 seconds
        });
        return [optionsConfigStub];
      },
      async () => {
        const accessToken = await createId();
        const trustedVariables = {
          workflow,
          accessToken,
          oidc: {
            code: null,
            state: 'test'
          }
        };
        const untrustedVariables = {};

        await service.createWorkflowSpecificExchange(
          trustedVariables, untrustedVariables);

        // TTL should be 16 seconds not 900 default or 5 (5).
        // because it will be the smaller of the default & db cache timeout
        expect(dbStub.lastCall?.args[0].ttl).to.be(16);

        const inserted = dbStub.lastCall?.args[0];
        const recordExpiresAt = new Date(inserted.recordExpiresAt);
        const createdAt = new Date(inserted.createdAt);
        const expires = new Date(inserted.expires);

        expect(inserted).to.have.property('expires');
        expect(expires.getTime()).to.equal(createdAt.getTime() + 16000);
        expect(recordExpiresAt.getTime()).to.equal(
          createdAt.getTime() + 60000 + 16000);
      }
    );
  });

  it('should verify a submission and return verified true', async () => {
    const workflowStub = {...workflow, trustedCredentialIssuers: []};
    const exchange = await createExchangeWithAuthRequest({
      workflow: workflowStub});

    // Consider refactoring into more utility functions
    const {
      did: holderDid, suite: holderSuite
    } = await generateValidDidKeyData();
    const {credential} = await generateValidSignedCredential({
      holderDid,
      didMethod: 'key',
      credentialTemplate: {
        id: 'did:example:testcredential'
      }
    });
    const presentation = await signPresentation({
      presentation: createPresentation({
        verifiableCredential: [credential],
        holder: holderDid
      }),
      challenge: exchange.challenge,
      documentLoader,
      suite: holderSuite
    });

    const aR = exchange.variables.authorizationRequest;
    const submission = {
      id: `urn:uuid:${globalThis.crypto.randomUUID()}`,
      definition_id: aR.presentation_definition.id,
      descriptor_map: [
        {
          id: aR?.presentation_definition.input_descriptors?.[0].id,
          path: '$',
          format: 'ldp_vp',
          path_nested: {
            format: 'ldp_vc',
            path: '$.verifiableCredential[0]'
          }
        }
      ]
    };

    const result = await verifySubmission({
      workflow: workflowStub,
      vp_token: presentation,
      submission,
      exchange,
      baseUri: config.server.baseUri,
      documentLoader
    });

    expect(verifyStub.called).to.be(true);
    expect(result.verified).to.be(true);
    expect(result.errors.length).to.be(0);
  });

  it('should require x5c in submission if CA Store in config', async () => {
    await withStubs(
      () => {
        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {vc: {proof: {jwt: '...'}}}}
          );
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        return [verifyUtilsStub, verifyUtilsStub2, updateStub];
      },
      async () => {
        const workflowStub = {...workflow, trustedCredentialIssuers: [
          'did:web:not-a-valid-issuer.org'
        ]};
        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowStub});

        const {vpToken: vp_token_jwt} = await generateValidJwtVpToken({
          aud: domainToDidWeb(config.server.baseUri),
          challenge: exchange.challenge
        });
        const submission = generatePresentationSubmission({
          authorizationRequest: exchange.variables.authorizationRequest,
          vpToken: vp_token_jwt
        });

        const result = await verifySubmission({
          workflow: workflowStub,
          vp_token: vp_token_jwt,
          submission,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        const expectedError = 'Unaccepted credential issuer';

        expect(verifyStub.called).to.be(true);
        expect(result.verified).to.be(false);
        expect(result.errors.includes(expectedError)).to.be(true);
      }
    );
  });

  it('should return an error if definition_id does not match', async () => {
    await withStubs(
      () => {
        const workflowStub = sinon.stub(config.opencred, 'workflows').value(
          [workflow]
        );
        return [workflowStub];
      },
      async () => {
        const exchange = await createExchangeWithAuthRequest({workflow});
        presentation_submission.definition_id = 'invalid';
        const result = await verifySubmission({
          workflow,
          vp_token,
          submission: presentation_submission,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(verifyStub.called).to.be.false;
        expect(result.verified).to.be(false);
        expect(result.errors.length).to.be.greaterThan(0);
      }
    );
  });

  it('should return an error if vp invalid', async () => {
    await withStubs(
      () => {
        const workflowStub = sinon.stub(config.opencred, 'workflows').value(
          [workflow]
        );
        verifyStub.restore();
        const newVerifyStub = sinon.stub(
          verifyUtils, 'verifyPresentationDataIntegrity')
          .resolves({
            verified: false,
            presentationResult: {
              results: [{verified: true}]
            },
            credentialResults: [{
              verified: false,
              results: [{
                verified: false,
                error: {message: 'Proof verification failed'}
              }]
            }]
          });
        return [workflowStub, newVerifyStub];
      },
      async () => {
        const exchange = await createExchangeWithAuthRequest({workflow});
        const result = await verifySubmission({
          workflow,
          vp_token,
          submission: presentation_submission,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(verifyStub.called).to.be.true;
        expect(result.verified).to.be(false);
        expect(result.errors.length).to.be.greaterThan(0);
      }
    );
  });

  it('should return an error if vc fails challenge', async () => {
    await withStubs(
      () => {
        const workflowStub = sinon.stub(config.opencred, 'workflows').value(
          [workflow]
        );
        return [workflowStub];
      },
      async () => {
        const exchange = await createExchangeWithAuthRequest({workflow});
        const result = await verifySubmission({
          workflow,
          vp_token,
          submission: presentation_submission,
          exchange: {
            ...exchange,
            challenge: `incorrect`
          },
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(false);
        expect(result.errors.length).to.be.greaterThan(0);
      }
    );
  });

  it('should fail X.509 validation with invalid x5c chain', async () => {
    await withStubs(
      async () => {
        const {chain} = await generateCertificateChain({
          length: 3
        });
        const root = chain.pop();
        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {vc: {proof: {jwt: '...'}}}}
          );
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([
          convertDerCertificateToPem(root.raw, false)
        ]);
        return [verifyUtilsStub, verifyUtilsStub2, updateStub, caStoreStub];
      },
      async () => {
        const workflowStub = {...workflow, trustedCredentialIssuers: []};
        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowStub});
        const {vpToken: vp_token_jwt} = await generateValidJwtVpToken({
          aud: domainToDidWeb(config.server.baseUri),
          challenge: exchange.challenge,
          x5c: (await generateCertificateChain({length: 3})).chain.map(
            c => convertDerCertificateToPem(c.raw, true))
        });
        const presentation_submission_jwt = generatePresentationSubmission({
          authorizationRequest: exchange.variables.authorizationRequest,
          vpToken: vp_token_jwt
        });

        const result = await verifySubmission({
          workflow: workflowStub,
          vp_token: vp_token_jwt,
          submission: presentation_submission_jwt,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(false);
        expect(result.errors.length).to.be(2);
        expect(result.errors[0]).to.be('Invalid certificate in x5c claim');
      }
    );
  });

  it('should fail X.509 validation with valid x5c chain ' +
    'and invalid did:jwk issuer', async () => {
    await withStubs(
      async () => {
        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {vc: {proof: {jwt: '...'}}}}
          );
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne').resolves();

        const {chain} = await generateCertificateChain({length: 3});
        const root = chain.pop();
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([
          convertDerCertificateToPem(root.raw, false)
        ]);

        return [verifyUtilsStub, verifyUtilsStub2, updateStub, caStoreStub];
      },
      async () => {
        const workflowStub = {...workflow, trustedCredentialIssuers: []};
        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowStub});
        const {vpToken: vp_token_jwt} = await generateValidJwtVpToken({
          aud: domainToDidWeb(config.server.baseUri),
          challenge: exchange.challenge,
          x5c: [
            'MIICaDCCAg6gAwIBAgIUHOO2dIyATRbAfyt3AcBO6DHawhEwCgYIKoZIzj0E' +
            'AwIwUDELMAkGA1UEBhMCVVMxDjAMBgNVBAgMBVVTLUNBMQwwCgYDVQQKDANE' +
            'TVYxIzAhBgNVBAMMGkNhbGlmb3JuaWEgRE1WIFJvb3QgQ0EgVUFUMB4XDTI0' +
            'MDEyMzE3NDc1MFoXDTI1MDEyMjE3NDc1MFowVjELMAkGA1UEBhMCVVMxDjAM' +
            'BgNVBAgMBVVTLUNBMQwwCgYDVQQKDANETVYxKTAnBgNVBAMMIHZjIG1kbCBT' +
            'aWduZXIgQ2FsaWZvcm5pYSBETVYgVUFUMFkwEwYHKoZIzj0CAQYIKoZIzj0D' +
            'AQcDQgAEfvsjCYeH1nRBf0N4vmw4IvVAnv+j82gJmwgvI0gXdyo4DjCg5Ks1' +
            'onZ1ClIwQpubx7Mvgy6ssCQUVwWbk6fJBaOBvzCBvDAdBgNVHQ4EFgQUprYJ' +
            'EADWkvGMda2GQgbKYfTXLWYwHwYDVR0jBBgwFoAUSWhCfS8C3wEPseC28Scm' +
            'Fn0j25UwHQYJYIZIAYb4QgENBBAWDkNhbGlmb3JuaWEgRE1WMA4GA1UdDwEB' +
            '/wQEAwIHgDAdBgNVHRIEFjAUgRJleGFtcGxlQGRtdi5jYS5nb3YwLAYDVR0f' +
            'BCUwIzAhoB+gHYYbaHR0cHM6Ly9tZGxzLmRtdi5jYS5nb3YvY3JsMAoGCCqG' +
            'SM49BAMCA0gAMEUCIQCGn0U8a0sdEUY7mjB0HYOnenqBNxC2sbX0tdm/lfpX' +
            'pwIgdFTNrjOJJEYDCbzvsjh832SZlK7nk2Hcl+EncyfraYY='
          ]
        });
        const presentation_submission_jwt = generatePresentationSubmission({
          authorizationRequest: exchange.variables.authorizationRequest,
          vpToken: vp_token_jwt
        });

        const result = await verifySubmission({
          workflow: workflowStub,
          vp_token: vp_token_jwt,
          submission: presentation_submission_jwt,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(false);
        expect(result.errors.length).to.be(2);
        expect(result.errors[0]).to.be('Invalid certificate in x5c claim');
      }
    );
  });

  it('should pass X.509 validation with valid x5c chain', async () => {
    await withStubs(
      async () => {
        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {vc: {proof: {jwt: '...'}}}}
          );
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne').resolves();

        const {chain} = await generateCertificateChain({
          length: 3
        });
        const root = chain.pop();
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([
          convertDerCertificateToPem(root.raw, false)
        ]);
        return [verifyUtilsStub, verifyUtilsStub2, updateStub, caStoreStub];
      },
      async () => {
        const workflowStub = {...workflow, trustedCredentialIssuers: []};
        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowStub});
        const {chain, leafKeyPair} = await generateCertificateChain({
          length: 3
        });
        const {vpToken: vp_token_jwt} = await generateValidJwtVpToken({
          aud: domainToDidWeb(config.server.baseUri),
          challenge: exchange.challenge,
          x5c: chain.map(c => convertDerCertificateToPem(c.raw, true)),
          leafKeyPair
        });
        const presentation_submission_jwt = generatePresentationSubmission({
          authorizationRequest: exchange.variables.authorizationRequest,
          vpToken: vp_token_jwt
        });

        const result = await verifySubmission({
          workflow: workflowStub,
          vp_token: vp_token_jwt,
          submission: presentation_submission_jwt,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(false);
        expect(result.errors.length).to.be(2);
        expect(result.errors[0]).to.be('Invalid certificate in x5c claim');
      }
    );
  });

  it('should pass X.509 validation with invalid x5c chain if' +
    ' caStore is false in workflow', async () => {
    await withStubs(
      async () => {
        const {chain} = await generateCertificateChain({
          length: 3
        });
        const root = chain.pop();
        const workflowStub = sinon.stub(config.opencred, 'workflows').value(
          [{...workflow, trustedCredentialIssuers: [],
            // Bypass CA checks
            caStore: false
          }]
        );
        const vprCheckStub = sinon.stub(
          verifyUtils, 'checkVcForVpr').resolves(true);
        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {vc: {proof: {jwt: '...'}}}}
          );
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([
          convertDerCertificateToPem(root.raw, false)
        ]);
        return [workflowStub, vprCheckStub, verifyUtilsStub,
          verifyUtilsStub2, updateStub, caStoreStub];
      },
      async () => {
        const workflowStub = {
          ...workflow,
          trustedCredentialIssuers: [],
          caStore: false
        };
        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowStub});
        const {chain} = await generateCertificateChain({
          length: 3
        });
        const {vpToken: vp_token_jwt} = await generateValidJwtVpToken({
          aud: domainToDidWeb(config.server.baseUri),
          challenge: exchange.challenge,
          x5c: chain.map(c => convertDerCertificateToPem(c.raw, true)),
          template: {
            '@context': [
              'https://www.w3.org/ns/credentials/v2',
              'https://www.w3.org/ns/credentials/examples/v2'
            ],
            type: ['VerifiableCredential', 'MyPrototypeCredential']
          }
        });
        const presentation_submission_jwt = generatePresentationSubmission({
          authorizationRequest: exchange.variables.authorizationRequest,
          vpToken: vp_token_jwt
        });

        const result = await verifySubmission({
          workflow: workflowStub,
          vp_token: vp_token_jwt,
          submission: presentation_submission_jwt,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(true);
        expect(result.errors.length).to.be(0);
      }
    );
  });

  it('should not fail trusted issuer check if issuer allowlist is empty',
    async () => {
      await withStubs(
        () => {
          const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
          const workflowStub = sinon.stub(config.opencred, 'workflows').value(
            [{...workflow, trustedCredentialIssuers: []}]
          );
          const vprCheckStub = sinon.stub(
            verifyUtils, 'checkVcForVpr').resolves(true);
          const verifyUtilsStub = sinon.stub(
            verifyUtils, 'verifyPresentationJWT')
            .resolves({
              verified: true,
              issuer: STUB_HOLDER,
              verifiablePresentation: {vc: {proof: {jwt: '...'}}}}
            );
          const verifyUtilsStub2 = sinon.stub(
            verifyUtils, 'verifyCredentialJWT')
            .resolves(stubVcResult());
          const updateStub = sinon.stub(
            database.collections.Exchanges, 'updateOne')
            .resolves();
          return [caStoreStub, workflowStub, vprCheckStub,
            verifyUtilsStub, verifyUtilsStub2, updateStub];
        },
        async () => {
          const workflowStub = {...workflow, trustedCredentialIssuers: []};
          const exchange = await createExchangeWithAuthRequest({
            workflow: workflowStub});
          const {vpToken: vp_token_jwt} = await generateValidJwtVpToken({
            aud: domainToDidWeb(config.server.baseUri),
            challenge: exchange.challenge,
            template: {
              '@context': [
                'https://www.w3.org/ns/credentials/v2',
                'https://www.w3.org/ns/credentials/examples/v2'
              ],
              type: ['VerifiableCredential', 'MyPrototypeCredential']
            }
          });
          const presentation_submission_jwt = generatePresentationSubmission({
            authorizationRequest: exchange.variables.authorizationRequest,
            vpToken: vp_token_jwt
          });

          const result = await verifySubmission({
            workflow: workflowStub,
            vp_token: vp_token_jwt,
            submission: presentation_submission_jwt,
            exchange,
            baseUri: config.server.baseUri,
            documentLoader
          });

          expect(result.verified).to.be(true);
          expect(result.errors.length).to.be(0);
        }
      );
    });

  it('should return an error if issuer allowlist is not empty and ' +
    'vc issuer is not in allowlist', async () => {
    await withStubs(
      () => {
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
        const workflowStub = sinon.stub(config.opencred, 'workflows').value(
          [{...workflow, trustedCredentialIssuers: ['did:jwk:123']}]
        );
        const vprCheckStub = sinon.stub(
          verifyUtils, 'checkVcForVpr').resolves(true);
        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {vc: {proof: {jwt: '...'}}}}
          );
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        return [caStoreStub, workflowStub, vprCheckStub,
          verifyUtilsStub, verifyUtilsStub2, updateStub];
      },
      async () => {
        const workflowStub = {...workflow, trustedCredentialIssuers: []};
        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowStub});
        const {vpToken: vp_token_jwt} = await generateValidJwtVpToken({
          aud: domainToDidWeb(config.server.baseUri),
          challenge: exchange.challenge
        });
        const presentation_submission_jwt = generatePresentationSubmission({
          authorizationRequest: exchange.variables.authorizationRequest,
          vpToken: vp_token_jwt
        });

        const result = await verifySubmission({
          workflow: workflowStub,
          vp_token: vp_token_jwt,
          submission: presentation_submission_jwt,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(false);
        expect(result.errors.length).to.be(1);
      }
    );
  });

  it('should return an error if issuer of inner credential ' +
    'is in allowlist, but VC-JWT issuer is not', async () => {
    await withStubs(
      () => {
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
        const workflowStub = sinon.stub(config.opencred, 'workflows').value(
          [{...workflow, trustedCredentialIssuers: ['did:jwk:123']}]
        );
        const vprCheckStub = sinon.stub(
          verifyUtils, 'checkVcForVpr').resolves(true);

        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {vc: {proof: {jwt: '...'}}}}
          );
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        return [caStoreStub, workflowStub, vprCheckStub,
          verifyUtilsStub, verifyUtilsStub2, updateStub];
      },
      async () => {
        const workflowStub = {...workflow, trustedCredentialIssuers: []};
        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowStub});
        const {vpToken: vp_token_jwt} = await generateValidJwtVpToken({
          aud: domainToDidWeb(config.server.baseUri),
          challenge: exchange.challenge,
          innerIssuerDid: 'did:jwk:123'
        });
        const presentation_submission_jwt = generatePresentationSubmission({
          authorizationRequest: exchange.variables.authorizationRequest,
          vpToken: vp_token_jwt
        });

        const result = await verifySubmission({
          workflow: workflowStub,
          vp_token: vp_token_jwt,
          submission: presentation_submission_jwt,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(false);
        expect(result.errors.length).to.be(1);
      }
    );
  });

  it('createWorkflowSpecificExchange should set oidc.state from query param',
    async () => {
      const accessToken = await createId();
      const trustedVariables = {
        workflow,
        accessToken,
        oidc: {
          code: null,
          state: 'test'
        }
      };
      const untrustedVariables = {};

      const exchange = await service.createWorkflowSpecificExchange(
        trustedVariables, untrustedVariables);
      expect(exchange.oidc.state).to.be('test');
      expect(dbStub.called).to.be(true);
    });

  it('createWorkflowSpecificExchange should set oidc.state from body param',
    async () => {
      const accessToken = await createId();
      const trustedVariables = {
        workflow,
        accessToken,
        oidc: {
          code: null,
          state: 'test'
        }
      };
      const untrustedVariables = {};

      const exchange = await service.createWorkflowSpecificExchange(
        trustedVariables, untrustedVariables);
      expect(exchange.oidc.state).to.be('test');
      expect(dbStub.called).to.be(true);
    });
});

describe('NativeWorkflowService getExchange', async () => {
  let service;
  let findOneStub;

  before(() => {
    service = new NativeWorkflowService();
  });

  afterEach(() => {
    if(findOneStub) {
      findOneStub.restore();
      findOneStub = null;
    }
  });

  it('should mark expired exchange as invalid and add expiration error',
    async () => {
      const exchangeId = await createId();
      const ttl = 900; // 15 minutes in seconds
      const expiredCreatedAt = new Date(
        new Date().getTime() - (ttl + 100) * 1000); // 100 seconds past expiry
      const expires = new Date(expiredCreatedAt.getTime() + ttl * 1000);

      const exchange = {
        id: exchangeId,
        state: 'pending',
        step: 'default',
        ttl,
        createdAt: expiredCreatedAt,
        expires,
        variables: {},
        workflowId: 'testworkflow',
        oidc: {code: null, state: 'test'},
        accessToken: await createId()
      };

      findOneStub = sinon.stub(database.collections.Exchanges, 'findOne')
        .resolves(exchange);

      const result = await service.getExchange({
        id: exchangeId,
        allowExpired: true
      });

      expect(result).to.not.be(null);
      expect(result.state).to.be('invalid');
      expect(result.variables.results).to.have.property('default');
      expect(result.variables.results.default).to.have.property('errors');
      expect(result.variables.results.default.errors).to.be.an('array');
      expect(result.variables.results.default.errors.length).to.be(1);
      expect(result.variables.results.default.errors[0])
        .to.be('The exchange has expired.');
    });

  it('should not modify already invalid exchange with prior errors',
    async () => {
      const exchangeId = await createId();
      const ttl = 900; // 15 minutes in seconds
      const expiredCreatedAt = new Date(
        new Date().getTime() - (ttl + 100) * 1000); // 100 seconds past expiry
      const expires = new Date(expiredCreatedAt.getTime() + ttl * 1000);

      const existingError = 'Some prior error occurred.';
      const exchange = {
        id: exchangeId,
        state: 'invalid',
        step: 'default',
        ttl,
        createdAt: expiredCreatedAt,
        expires,
        variables: {
          results: {
            default: {
              errors: [existingError]
            }
          }
        },
        workflowId: 'testworkflow',
        oidc: {code: null, state: 'test'},
        accessToken: await createId()
      };

      findOneStub = sinon.stub(database.collections.Exchanges, 'findOne')
        .resolves(exchange);

      const result = await service.getExchange({
        id: exchangeId,
        allowExpired: true
      });

      expect(result).to.not.be(null);
      expect(result.state).to.be('invalid');
      expect(result.variables.results).to.have.property('default');
      expect(result.variables.results.default).to.have.property('errors');
      expect(result.variables.results.default.errors).to.be.an('array');
      // Should only have original error, no expiration error added
      // because exchange is already invalid
      expect(result.variables.results.default.errors.length).to.be(1);
      expect(result.variables.results.default.errors[0])
        .to.be(existingError);
    });

  it('should not modify non-expired pending exchange', async () => {
    const exchangeId = await createId();
    const ttl = 900; // 15 minutes in seconds
    const recentCreatedAt = new Date(
      new Date().getTime() - 100 * 1000); // 100 seconds ago (not expired)

    const exchange = {
      id: exchangeId,
      state: 'pending',
      step: 'default',
      ttl,
      createdAt: recentCreatedAt,
      variables: {},
      workflowId: 'testworkflow',
      oidc: {code: null, state: 'test'},
      accessToken: await createId()
    };

    findOneStub = sinon.stub(database.collections.Exchanges, 'findOne')
      .resolves(exchange);

    const result = await service.getExchange({
      id: exchangeId,
      allowExpired: true
    });

    expect(result).to.not.be(null);
    expect(result.state).to.be('pending');
    // Should not have results structure added
    expect(result.variables.results).to.be(undefined);
  });
});

describe('OID4VP 1.0 trustedCredentialIssuers', () => {
  it('should reject OID4VP 1.0 JWT VC when issuer is not in ' +
    'trustedCredentialIssuers', async () => {
    // Generate real tokens first (before stubs are set)
    const {
      vpToken: vp_token_jwt,
      vcToken: realVcToken
    } =
      await generateValidJwtVpToken({
        aud: domainToDidWeb(config.server.baseUri),
        challenge: 'test-challenge'
      });

    let loggerInfoStub;

    await withStubs(
      () => {
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {
              verifiableCredential: [{proof: {jwt: realVcToken}}]
            }
          });
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        const optionsStub = sinon.stub(config.opencred, 'options').value({
          ...config.opencred.options,
          debug: false
        });
        loggerInfoStub = sinon.stub(logger, 'info');
        return [
          caStoreStub,
          verifyUtilsStub,
          verifyUtilsStub2,
          updateStub,
          optionsStub,
          loggerInfoStub
        ];
      },
      async () => {
        // Workflow with dcql_query to trigger OID4VP 1.0 path
        const workflowWithDcql = {
          ...workflow,
          dcql_query: {
            credentials: [{
              id: 'test-cred',
              format: 'jwt_vc_json'
            }]
          },
          trustedCredentialIssuers: ['did:web:not-a-valid-issuer.org']
        };

        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowWithDcql,
          profile: 'OID4VP-1.0'
        });

        exchange.variables.authorizationRequest.dcql_query =
          workflowWithDcql.dcql_query;

        // OID4VP 1.0 format: vp_token is object keyed by credential ID
        const vp_token = {'test-cred': vp_token_jwt};

        const result = await verifySubmission({
          workflow: workflowWithDcql,
          vp_token,
          submission: null, // No submission for OID4VP 1.0
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(false);
        expect(result.errors.includes(
          'Unaccepted credential issuer')).to.be(true);

        const issuerCall = loggerInfoStub.args.find(
          ([logName, evt]) => logName === 'presentation_event' &&
            evt.type === 'presentation_error' &&
            evt.error === 'Unaccepted credential issuer'
        );
        expect(issuerCall).to.be.ok();
        expect(issuerCall[1]).to.eql({
          type: 'presentation_error',
          clientId: workflowWithDcql.clientId,
          exchangeId: exchange.id,
          error: 'Unaccepted credential issuer'
        });
        expect(issuerCall[1]).not.to.have.key('rejectedIssuer');
      }
    );
  });

  it('logs presentation_event with issuer DID OID4VP 1.0 when options.debug',
    async () => {
      const {
        vpToken: vp_token_jwt,
        vcToken: realVcToken,
        issuerDid
      } =
        await generateValidJwtVpToken({
          aud: domainToDidWeb(config.server.baseUri),
          challenge: 'test-challenge'
        });

      let loggerDebugStub;

      await withStubs(
        () => {
          const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
          const verifyUtilsStub =
            sinon.stub(verifyUtils, 'verifyPresentationJWT')
              .resolves({
                verified: true,
                issuer: STUB_HOLDER,
                verifiablePresentation: {
                  verifiableCredential: [{proof: {jwt: realVcToken}}]
                }
              });
          const verifyUtilsStub2 =
            sinon.stub(verifyUtils, 'verifyCredentialJWT')
              .resolves(stubVcResult());
          const updateStub = sinon.stub(
            database.collections.Exchanges, 'updateOne')
            .resolves();
          const optionsStub = sinon.stub(config.opencred, 'options').value({
            ...config.opencred.options,
            debug: true
          });
          loggerDebugStub = sinon.stub(logger, 'debug');

          return [
            caStoreStub,
            verifyUtilsStub,
            verifyUtilsStub2,
            updateStub,
            optionsStub,
            loggerDebugStub
          ];
        },
        async () => {
          const workflowWithDcql = {
            ...workflow,
            dcql_query: {
              credentials: [{
                id: 'test-cred',
                format: 'jwt_vc_json'
              }]
            },
            trustedCredentialIssuers: ['did:web:not-a-valid-issuer.org']
          };

          const exchange = await createExchangeWithAuthRequest({
            workflow: workflowWithDcql,
            profile: 'OID4VP-1.0'
          });

          exchange.variables.authorizationRequest.dcql_query =
            workflowWithDcql.dcql_query;

          const vp_token = {'test-cred': vp_token_jwt};

          await verifySubmission({
            workflow: workflowWithDcql,
            vp_token,
            submission: null,
            exchange,
            baseUri: config.server.baseUri,
            documentLoader
          });

          expect(loggerDebugStub.called).to.be(true);
          const debugIssuerCall = loggerDebugStub.args.find(
            ([logName]) => logName === 'presentation_event'
          );
          expect(debugIssuerCall).to.be.ok();
          expect(debugIssuerCall[0]).to.equal('presentation_event');
          expect(debugIssuerCall[1]).to.eql({
            type: 'presentation_error',
            clientId: workflowWithDcql.clientId,
            exchangeId: exchange.id,
            error: 'Unaccepted credential issuer',
            rejectedIssuer: issuerDid
          });
        }
      );
    });

  it('should accept OID4VP 1.0 JWT VC when issuer is in ' +
    'trustedCredentialIssuers', async () => {
    // Generate real tokens first (before stubs are set)
    const {vpToken: vp_token_jwt, vcToken: realVcToken, issuerDid} =
      await generateValidJwtVpToken({
        aud: domainToDidWeb(config.server.baseUri),
        challenge: 'test-challenge'
      });

    await withStubs(
      () => {
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
        const verifyUtilsStub = sinon.stub(verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {
              verifiableCredential: [{proof: {jwt: realVcToken}}]
            }
          });
        const verifyUtilsStub2 = sinon.stub(verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        return [caStoreStub, verifyUtilsStub, verifyUtilsStub2, updateStub];
      },
      async () => {
        // Workflow with dcql_query and issuer in allowlist
        const workflowWithDcql = {
          ...workflow,
          dcql_query: {
            credentials: [{
              id: 'test-cred',
              format: 'jwt_vc_json'
            }]
          },
          trustedCredentialIssuers: [issuerDid]
        };

        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowWithDcql,
          profile: 'OID4VP-1.0'
        });

        exchange.variables.authorizationRequest.dcql_query =
          workflowWithDcql.dcql_query;

        const vp_token = {'test-cred': vp_token_jwt};

        const result = await verifySubmission({
          workflow: workflowWithDcql,
          vp_token,
          submission: null,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(true);
        expect(result.errors.includes(
          'Unaccepted credential issuer')).to.be(false);
      }
    );
  });
});

describe('OID4VP JWT VP audience', () => {
  it('passes OID4VP 1.0 decentralized_identifier client_id to VP verifier',
    async () => {
      const workflowWithDcql = {
        ...workflow,
        dcql_query: {
          credentials: [{
            id: 'test-cred',
            format: 'jwt_vc_json'
          }]
        },
        trustedCredentialIssuers: []
      };

      const exchange = await createExchangeWithAuthRequest({
        workflow: workflowWithDcql,
        profile: 'OID4VP-1.0'
      });
      exchange.variables.authorizationRequest.dcql_query =
        workflowWithDcql.dcql_query;

      const expectedAudience = clientIdForProfile({
        profile: 'OID4VP-1.0',
        domain: config.server.baseUri
      });
      exchange.variables.authorizationRequest.client_id = expectedAudience;

      const {vpToken: vp_token_jwt, vcToken: realVcToken, issuerDid} =
        await generateValidJwtVpToken({
          aud: expectedAudience,
          challenge: exchange.challenge,
          template: {
            '@context': [
              'https://www.w3.org/ns/credentials/v2',
              'https://www.w3.org/ns/credentials/examples/v2'
            ],
            type: ['VerifiableCredential', 'MyPrototypeCredential']
          }
        });

      let verifyPresentationStub;

      await withStubs(
        () => {
          const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
          verifyPresentationStub =
            sinon.stub(verifyUtils, 'verifyPresentationJWT')
              .resolves({
                verified: true,
                issuer: STUB_HOLDER,
                verifiablePresentation: {
                  verifiableCredential: [{proof: {jwt: realVcToken}}]
                }
              });
          const verifyUtilsStub2 = sinon.stub(
            verifyUtils, 'verifyCredentialJWT')
            .resolves(stubVcResult());
          const updateStub = sinon.stub(
            database.collections.Exchanges, 'updateOne')
            .resolves();
          return [
            caStoreStub,
            verifyPresentationStub,
            verifyUtilsStub2,
            updateStub
          ];
        },
        async () => {
          const workflowTrusted = {
            ...workflowWithDcql,
            trustedCredentialIssuers: [issuerDid]
          };
          const result = await verifySubmission({
            workflow: workflowTrusted,
            vp_token: {'test-cred': vp_token_jwt},
            submission: null,
            exchange,
            baseUri: config.server.baseUri,
            documentLoader
          });

          expect(result.verified).to.be(true);
          expect(verifyPresentationStub.called).to.be(true);
          expect(verifyPresentationStub.firstCall.args[1].audience).to.equal(
            expectedAudience);
        }
      );
    });

  it('passes OID4VP-draft18 client_id (bare did:web) to VP verifier',
    async () => {
      const workflowStub = {
        ...workflow,
        trustedCredentialIssuers: [],
        caStore: false
      };

      const exchange = await createExchangeWithAuthRequest({
        workflow: workflowStub,
        profile: 'OID4VP-draft18'
      });

      const expectedAudience =
        exchange.variables.authorizationRequest.client_id;
      expect(expectedAudience).to.equal(
        domainToDidWeb(config.server.baseUri));

      const {vpToken: vp_token_jwt, vcToken: realVcToken, issuerDid} =
        await generateValidJwtVpToken({
          aud: expectedAudience,
          challenge: exchange.challenge,
          template: {
            '@context': [
              'https://www.w3.org/ns/credentials/v2',
              'https://www.w3.org/ns/credentials/examples/v2'
            ],
            type: ['VerifiableCredential', 'MyPrototypeCredential']
          }
        });

      const submission = generatePresentationSubmission({
        authorizationRequest: exchange.variables.authorizationRequest,
        vpToken: vp_token_jwt
      });

      let verifyPresentationStub;

      await withStubs(
        () => {
          const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
          verifyPresentationStub =
            sinon.stub(verifyUtils, 'verifyPresentationJWT')
              .resolves({
                verified: true,
                issuer: STUB_HOLDER,
                verifiablePresentation: {
                  verifiableCredential: [{proof: {jwt: realVcToken}}]
                }
              });
          const verifyUtilsStub2 = sinon.stub(
            verifyUtils, 'verifyCredentialJWT')
            .resolves(stubVcResult());
          const updateStub = sinon.stub(
            database.collections.Exchanges, 'updateOne')
            .resolves();
          return [
            caStoreStub,
            verifyPresentationStub,
            verifyUtilsStub2,
            updateStub
          ];
        },
        async () => {
          const workflowTrusted = {
            ...workflowStub,
            trustedCredentialIssuers: [issuerDid]
          };
          const result = await verifySubmission({
            workflow: workflowTrusted,
            vp_token: vp_token_jwt,
            submission,
            exchange,
            baseUri: config.server.baseUri,
            documentLoader
          });

          expect(result.verified).to.be(true);
          expect(verifyPresentationStub.called).to.be(true);
          expect(verifyPresentationStub.firstCall.args[1].audience).to.equal(
            expectedAudience);
        }
      );
    });
});

describe('OID4VP 1.0 vp_token string normalization', () => {
  it('should verify OID4VP 1.0 submission when vp_token is a ' +
    'JSON string', async () => {
    const {vpToken: vp_token_jwt, vcToken: realVcToken, issuerDid} =
      await generateValidJwtVpToken({
        aud: domainToDidWeb(config.server.baseUri),
        challenge: 'test-challenge'
      });

    await withStubs(
      () => {
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
        const verifyUtilsStub = sinon.stub(
          verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {
              verifiableCredential: [{proof: {jwt: realVcToken}}]
            }
          });
        const verifyUtilsStub2 = sinon.stub(
          verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        return [caStoreStub, verifyUtilsStub, verifyUtilsStub2, updateStub];
      },
      async () => {
        const workflowWithDcql = {
          ...workflow,
          dcql_query: {
            credentials: [{
              id: 'test-cred',
              format: 'jwt_vc_json'
            }]
          },
          trustedCredentialIssuers: [issuerDid]
        };

        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowWithDcql,
          profile: 'OID4VP-1.0'
        });

        exchange.variables.authorizationRequest.dcql_query =
          workflowWithDcql.dcql_query;

        const vp_token = JSON.stringify({'test-cred': vp_token_jwt});

        const result = await verifySubmission({
          workflow: workflowWithDcql,
          vp_token,
          submission: null,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(true);
        expect(result.errors.length).to.be(0);
      }
    );
  });

  it('should verify OID4VP 1.0 submission when vp_token is a JSON string ' +
    'with array-valued credential (spec Section 8.1)', async () => {
    const {vpToken: vp_token_jwt, vcToken: realVcToken, issuerDid} =
      await generateValidJwtVpToken({
        aud: domainToDidWeb(config.server.baseUri),
        challenge: 'test-challenge'
      });

    await withStubs(
      () => {
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
        const verifyUtilsStub = sinon.stub(
          verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {
              verifiableCredential: [{proof: {jwt: realVcToken}}]
            }
          });
        const verifyUtilsStub2 = sinon.stub(
          verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        return [caStoreStub, verifyUtilsStub, verifyUtilsStub2, updateStub];
      },
      async () => {
        const workflowWithDcql = {
          ...workflow,
          dcql_query: {
            credentials: [{
              id: 'test-cred',
              format: 'jwt_vc_json'
            }]
          },
          trustedCredentialIssuers: [issuerDid]
        };

        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowWithDcql,
          profile: 'OID4VP-1.0'
        });

        exchange.variables.authorizationRequest.dcql_query =
          workflowWithDcql.dcql_query;

        const vp_token = JSON.stringify(
          {'test-cred': [vp_token_jwt]});

        const result = await verifySubmission({
          workflow: workflowWithDcql,
          vp_token,
          submission: null,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(true);
        expect(result.errors.length).to.be(0);
      }
    );
  });

  it('should reject JSON-stringified vp_token when issuer not ' +
    'trusted', async () => {
    const {vpToken: vp_token_jwt, vcToken: realVcToken} =
      await generateValidJwtVpToken({
        aud: domainToDidWeb(config.server.baseUri),
        challenge: 'test-challenge'
      });

    await withStubs(
      () => {
        const caStoreStub = sinon.stub(config.opencred, 'caStore').value([]);
        const verifyUtilsStub = sinon.stub(
          verifyUtils, 'verifyPresentationJWT')
          .resolves({
            verified: true,
            issuer: STUB_HOLDER,
            verifiablePresentation: {
              verifiableCredential: [{proof: {jwt: realVcToken}}]
            }
          });
        const verifyUtilsStub2 = sinon.stub(
          verifyUtils, 'verifyCredentialJWT')
          .resolves(stubVcResult());
        const updateStub = sinon.stub(
          database.collections.Exchanges, 'updateOne')
          .resolves();
        return [caStoreStub, verifyUtilsStub, verifyUtilsStub2, updateStub];
      },
      async () => {
        const workflowWithDcql = {
          ...workflow,
          dcql_query: {
            credentials: [{
              id: 'test-cred',
              format: 'jwt_vc_json'
            }]
          },
          trustedCredentialIssuers: ['did:web:not-a-valid-issuer.org']
        };

        const exchange = await createExchangeWithAuthRequest({
          workflow: workflowWithDcql,
          profile: 'OID4VP-1.0'
        });

        exchange.variables.authorizationRequest.dcql_query =
          workflowWithDcql.dcql_query;

        const vp_token = JSON.stringify({'test-cred': vp_token_jwt});

        const result = await verifySubmission({
          workflow: workflowWithDcql,
          vp_token,
          submission: null,
          exchange,
          baseUri: config.server.baseUri,
          documentLoader
        });

        expect(result.verified).to.be(false);
        expect(result.errors.includes(
          'Unaccepted credential issuer')).to.be(true);
      }
    );
  });
});

describe('Native workflow TTL refresh on reset', () => {
  let service;

  before(() => {
    service = new NativeWorkflowService();
  });

  afterEach(() => {
    sinon.restore();
  });

  it('resetExchangeMiddleware refreshes expires and recordExpiresAt',
    async () => {
      const ttl = 900;
      const staleCreatedAt = new Date(Date.now() - 60_000); // 60s ago
      const staleExpires =
        new Date(staleCreatedAt.getTime() + ttl * 1000);
      const staleRecordExpiresAt =
        new Date(staleCreatedAt.getTime() + ttl * 1000 + 60_000);
      const exchange = {
        id: await createId(),
        state: 'active',
        step: 'default',
        ttl,
        createdAt: staleCreatedAt,
        expires: staleExpires,
        recordExpiresAt: staleRecordExpiresAt,
        workflowId: workflow.clientId,
        variables: {results: {default: {foo: 'bar'}}},
        oidc: {code: null, state: 'test'},
        accessToken: await createId()
      };

      const replaceOneStub = sinon.stub(
        database.collections.Exchanges, 'replaceOne').resolves();
      const req = {exchange, workflow};
      const res = {send: sinon.stub()};

      await service.resetExchangeMiddleware(req, res);

      expect(replaceOneStub.calledOnce).to.be(true);
      const persisted = replaceOneStub.firstCall.args[1];
      const now = Date.now();
      expect(persisted.createdAt.getTime()).to.be(staleCreatedAt.getTime());
      expect(persisted.expires).to.be.a(Date);
      expect(Math.abs(persisted.expires.getTime() - (now + ttl * 1000)))
        .to.be.lessThan(5_000);
      expect(persisted.recordExpiresAt).to.be.a(Date);
      expect(persisted.recordExpiresAt.getTime())
        .to.be.greaterThan(staleRecordExpiresAt.getTime());
      // Reset semantics preserved.
      expect(persisted.state).to.be('pending');
      expect(persisted.step).to.be('default');
      expect(persisted.variables.results).to.eql({});
      expect(persisted.variables.authorizationRequest).to.be(null);
    });
});
