![OpenCred Logo](./docs/OpenCred_Logo.png)

# OpenCred: The Open Credentials Platform

OpenCred is a system designed to make it easy for organizations (verifiers) to
check credentials from individuals (holders), with their consent, in a secure
and verifiable way.

In other words, OpenCred is like a digital verification checkpoint where
organizations can ask for proof of certain information, like a driver's license,
and an individual can decide if they want to provide that information from their
digital wallet.

![image](https://github.com/stateofca/opencred/assets/108611/ace09a1c-a409-4371-81cf-ea578a2fea1e)

## Features

OpenCred supports the following list of features:

* Docker-based deployment to popular on-premise, hybrid, and cloud environments
  such as Amazon Web Services, Google Cloud Platform, and Microsoft Azure.
* Horizontal scaling to support tens of millions of verifications per day.
* Internationalization support to support multiple languages.
* Support for the W3C Verifiable Credentials Data Model and W3C Decentralized
  Identifiers.
* Support for workflows as an OpenID Connect Identity Provider or using an HTTP
  API for non-OpenID systems.
* Open digital wallet selection support through the Credential Handler API
  (CHAPI)
* Presentation protocol support for Verifiable Credential Exchanges API (VC API)
  and OpenID for Verifiable Presentation (OID4VP).
* Native/local verifier support that is not dependent on any external services.
* Remote/external verifier support using either the Verifiable Credential
  Verification API (VC API) or Microsoft Entra
* Storage of historical DID Documents to enable auditing of past presentations.

## Usage

### Configuration

The app is configured via a YAML file compatible with
[@bedrock/config-yaml](https://www.npmjs.com/package/@bedrock/config-yaml). See
[configs/combined.example.yaml](configs/combined.example.yaml) for an example.

Copy the example to the default config location `cp configs/combined.example.yaml
configs/combined.yaml` and edit the file. Configure the details for your relying
party and any of the OpenCred features below.

#### Setup with configuration scripts

For a quick start, use the all-in-one config generator to create a runnable
configuration with signing keys, a self-signed certificate (with SAN DNS for
your domain), and starter workflows:

```bash
npm run generate:config -- --domain=opencred.example.com
```

This generates keys, a self-signed certificate with Subject Alternative Name
(SAN) for your domain, and writes `configs/combined.yaml` (or
`configs/combined.generated.yaml` if `combined.yaml` already exists). The config
includes five starter workflows: DL VC preset, mDL mDoc query, mDL SpruceID,
mDL/VC DL hybrid, and Open Badge.

**Requirements:** OpenSSL must be installed (used for certificate generation
with SAN DNS, required for DC API and `x509_san_dns` client_id_scheme).

To generate only signing keys and certificate (e.g., to add to an existing
config):

```bash
npm run generate:prime256v1 authorization_request -- --domain=opencred.example.com
```

Copy the output into your config's `signingKeys` section. Without `--domain`,
only keys are generated (no certificate).

### Configuration notes

* In development environments, you often need to run a local tunnel to access the
  server from a wallet app. Services "localtunnel" and "ngrok" are popular
  options. Set the `app.server.baseUri` in your config to the URL of the tunnel.
  OpenCred requires a secure connection, so you will need to use a HTTPS URL.
* In production environments and when using production wallets, a self-signed
  certificate may not be acceptable. The generated certificate serves as an
  example of how X509 certificates are configured for OID4VP verification
  exchanges that use the `x509_san_dns` `client_id_scheme`.
* The generated configuration includes a verification certificate in a `caStore`
  for self-signed mDoc credentials issued by the same key that signs
  authorization requests. This is mainly an example of how to configure the
  `caStore` for mDoc credentials. In production environments, you will likely
  want to use a trusted certificate authority for mDoc credentials. The
  `caStore` is also used to verify `x5c` headers in VCDM 1.1 credentials in the
  `jwt_vc_json` format.
* **Accepting California DMV Driver's License Credentials**: To accept
  production credentials from the California DMV, add the DMV's issuer DID to
  `trustedCredentialIssuers` on any workflow that requests
  `Iso18013DriversLicenseCredential` credentials. This applies to `preset`
  workflows using `Iso18013DriversLicenseCredential:2025` as well as `native`
  workflows whose `query` or `dcql_query` includes
  `Iso18013DriversLicenseCredential`. For example:

```yaml
trustedCredentialIssuers:
  # California DMV production issuer (valid until 2027-07-09)
  - did:jwk:eyJjcnYiOiJQLTI1NiIsImt0eSI6IkVDIiwieCI6ImJSbGpTekVyS0lfQk5OME1LRVBIVVdHcVR1Um5fVm42eXJvQlRfR0RDbFUiLCJ4NWMiOlsiTUlJQ2VUQ0NBaCtnQXdJQkFnSVVOYjF2czlucklGTmt4Vy9BaDVSYnFTazVENXN3Q2dZSUtvWkl6ajBFQXdJd1VURUxNQWtHQTFVRUJoTUNWVk14RGpBTUJnTlZCQWdNQlZWVExVTkJNUTh3RFFZRFZRUUtEQVpEUVMxRVRWWXhJVEFmQmdOVkJBTU1HRU5oYkdsbWIzSnVhV0VnUkUxV0lFbEJRMEVnVW05dmREQWVGdzB5TmpBME1UQXhOVE14TWpGYUZ3MHlOekEzTURreE5UTXhNakZhTUZZeEN6QUpCZ05WQkFZVEFsVlRNUTR3REFZRFZRUUlEQVZWVXkxRFFURVBNQTBHQTFVRUNnd0dRMEV0UkUxV01TWXdKQVlEVlFRRERCMURZV3hwWm05eWJtbGhJRVJOVmlCSlFVTkJJRlpESUZOcFoyNWxjakJaTUJNR0J5cUdTTTQ5QWdFR0NDcUdTTTQ5QXdFSEEwSUFCRzBaWTBzeEt5aVB3VFRkRENoRHgxRmhxazdrWi8xWitzcTZBVS94Z3dwVkp5T0k4cVNYRHl6NFpPQTJtR21sSnlrUGtjdnRTRjRjUnJNQlhDRDRIVitqZ2M4d2djd3dIUVlEVlIwT0JCWUVGREdQUUxGRUhwaWp2b0ZYaUNpV2c1Z2VVeGpZTUI4R0ExVWRJd1FZTUJhQUZMdDlkV2VTZW0vUG4zSjd1QXIzTnkrY0RGQTJNQjBHQ1dDR1NBR0crRUlCRFFRUUZnNURZV3hwWm05eWJtbGhJRVJOVmpBT0JnTlZIUThCQWY4RUJBTUNCNEF3SVFZRFZSMFNCQm93R0lFV2FXRmpZUzF6YVdkdVpYSkFaRzEyTG1OaExtZHZkakE0QmdOVkhSOEVNVEF2TUMyZ0s2QXBoaWRvZEhSd2N6b3ZMMk55YkM1a2JYWXVZMkV1WjI5MkwybGhZMkV2YldSdll5MXphV2R1WlhJd0NnWUlLb1pJemowRUF3SURTQUF3UlFJZ01yaGlFQ005ZU1JeHRRTzFmK1daUFhuaGRxK0g0ZWlPcnA4a0xpUkFkc0VDSVFDZDI4MktSUEsyUTVtdkRPUGMrRGVrYzFhR3RaRnRhaHVreS9NeDZWQ2JsZz09Il0sInkiOiJKeU9JOHFTWER5ejRaT0EybUdtbEp5a1BrY3Z0U0Y0Y1JyTUJYQ0Q0SFY4In0
```

  The full DID value can also be copied from the "Driver's License (Preset)"
  workflow in [configs/combined.example.yaml](configs/combined.example.yaml).
  The embedded X.509 certificate in this DID expires July 9, 2027; a
  replacement DID will be published before that date.
  A workflow's `trustedCredentialIssuers` comes from the workflow itself, then
  from its `configFrom` parent, then from the root-level
  `opencred.trustedCredentialIssuers`. Set an explicit empty list (`[]`) on a
  workflow to accept any issuer even when a root list is set. The list applies
  to `jwt_vc_json` and `ldp_vc` credentials; `mso_mdoc` presentations are
  checked against the `caStore` only.

* **Accepting TEST California DMV Driver's License Credentials**: The DMV
  sometimes uses a issuer identify for pre-production testing, which requires
  the tester to have invited access to a test version of a wallet that can be
  used to hold these test credentials. To accept test/sandbox credentials from
  the California DMV's , add the DMV's issuer DID to `trustedCredentialIssuers`
  on any workflow that requests `Iso18013DriversLicenseCredential` credentials.
  This applies to `preset` workflows using
  `Iso18013DriversLicenseCredential:2025` as well as `native` workflows whose
  `query` or `dcql_query` includes `Iso18013DriversLicenseCredential`. **DO NOT
  ACCEPT THIS ISSUER IN PRODUCTION SYSTEMS.**
```yaml
trustedCredentialIssuers:
  # NOT FOR PRODUCTION SYSTEMS: California DMV test/sandbox issuer (valid until 2027-07-07)
  - did:jwk:eyJjcnYiOiJQLTI1NiIsImt0eSI6IkVDIiwieCI6IkU1Z0RvRjZ1cHlPbEd3TlNSOTRHR1hVUGJvNU5xeE0xNVM5N2k3d1NxTHMiLCJ4NWMiOlsiTUlJQ2FEQ0NBZzZnQXdJQkFnSVVIT08yZEl5QVRSYkFmeXQzQWNCTzZESGF3aDh3Q2dZSUtvWkl6ajBFQXdJd1VERUxNQWtHQTFVRUJoTUNWVk14RGpBTUJnTlZCQWdNQlZWVExVTkJNUXd3Q2dZRFZRUUtEQU5FVFZZeEl6QWhCZ05WQkFNTUdrTmhiR2xtYjNKdWFXRWdSRTFXSUZKdmIzUWdRMEVnVlVGVU1CNFhEVEkyTURRd09ERTROVGN6TkZvWERUSTNNRGN3TnpFNE5UY3pORm93VmpFTE1Ba0dBMVVFQmhNQ1ZWTXhEakFNQmdOVkJBZ01CVlZUTFVOQk1Rd3dDZ1lEVlFRS0RBTkVUVll4S1RBbkJnTlZCQU1NSUhaaklHMWtiQ0JUYVdkdVpYSWdRMkZzYVdadmNtNXBZU0JFVFZZZ1ZVRlVNRmt3RXdZSEtvWkl6ajBDQVFZSUtvWkl6ajBEQVFjRFFnQUVFNWdEb0Y2dXB5T2xHd05TUjk0R0dYVVBibzVOcXhNMTVTOTdpN3dTcUxzYWNwMUlzK0g2dEtYM2k5QmhnT3FxQTBjc0h3d0xRZERwVDNueTRxQmlpcU9CdnpDQnZEQWRCZ05WSFE0RUZnUVVMRURHUzR0aHo5eUxGc3c3UHhFeXFGUDRxdGd3SHdZRFZSMGpCQmd3Rm9BVVNXaENmUzhDM3dFUHNlQzI4U2NtRm4wajI1VXdIUVlKWUlaSUFZYjRRZ0VOQkJBV0RrTmhiR2xtYjNKdWFXRWdSRTFXTUE0R0ExVWREd0VCL3dRRUF3SUhnREFkQmdOVkhSSUVGakFVZ1JKbGVHRnRjR3hsUUdSdGRpNWpZUzVuYjNZd0xBWURWUjBmQkNVd0l6QWhvQitnSFlZYmFIUjBjSE02THk5dFpHeHpMbVJ0ZGk1allTNW5iM1l2WTNKc01Bb0dDQ3FHU000OUJBTUNBMGdBTUVVQ0lHOG9PWWRuVGZ4ZENMb3N0S3ZFeExZRTVzR1I4bWcySGEzdWFDa09tMW1uQWlFQXppc2VUa1Y4eld6eWRQc1lEY3FTcURneDdKSjJxcjVPMTcvdUJId0xQckU9Il0sInkiOiJHbktkU0xQaC1yU2w5NHZRWVlEcXFnTkhMQjhNQzBIUTZVOTU4dUtnWW9vIn0 # Test/Sandbox issuer (valid until 2027-07-07)
```

The full DID value can also be copied from the "Driver's License (Preset)"
workflow in [configs/combined.example.yaml](configs/combined.example.yaml).
The embedded X.509 certificate in this DID expires July 9, 2027; a
replacement DID will be published before that date.

#### Configuration via Environment Variable

If a `BEDROCK_CONFIG` environment variable is set, the config specified in
the environment variable will supersede any file based configuration. The
environment variable must be a Base64 encoded string based on a YAML config
file. The environment variable may be set with the following command:
```
export BEDROCK_CONFIG=$(cat combined.yaml | base64)
```

The config may also be supplied compressed, via `BEDROCK_CONFIG_GZIP`, whose
value is the YAML config gzipped and then Base64 encoded:
```
export BEDROCK_CONFIG_GZIP=$(gzip -c combined.yaml | base64)
```
This is useful when the config is stored somewhere with a size limit, such as
an AWS Secrets Manager secret, which caps a stored value at 64 KB; YAML and PEM
text typically compress by roughly 3-4x. To inspect a compressed value:
```
echo "$BEDROCK_CONFIG_GZIP" | base64 -d | gunzip
```

Set **exactly one** of the two variables. Setting both is ambiguous and fails
at startup. A `BEDROCK_CONFIG_GZIP` value that is not valid gzip also fails at
startup rather than falling back to `BEDROCK_CONFIG`.

#### Configuring a Native workflow

Update the `workflows` section of the config file to include a relying
party with a workflow of type `native`. The `native` workflow type is used to
implement an OID4VP or VC-API exchange on this instance of OpenCred. This results in a QR
code being displayed to the user or returned through the initiate exchange API
endpoint that can be scanned by a wallet app. The wallet app will then present
the user with a list of credentials that can be used to satisfy the request.

#### Configuring did:web endpoint
You can use OpenCred as a did:web endpoint by configuring the `didWeb` section
of the config file. Just setting mainEnabled to true will result in a DID
document being published with relevant keys used for authorization requests. It
is possible to also customize the document with additional keys related to other
systems that sign on behalf of this DID.

The following would result in a DID document being published
for the DID `did:web:example.com`. The document would be available from OpenCred
at `/.well-known/did.json`. If domain linkage is supported, you can find that
document at `/.well-known/did-configuration.json`.

```yaml
didWeb:
  mainEnabled: true
  linkageEnabled: true
  mainDocument: >
    {
      "id": "did:web:example.com",
      "@context": [
        "https://www.w3.org/ns/did/v1",
        {
          "@base": "did:web:example.com"
        }
      ],
      "service": [
        {
          "id": "#linkeddomains",
          "type": "LinkedDomains",
          "serviceEndpoint": {
            "origins": [
              "https://example.com"
            ]
          }
        },
        {
          "id": "#hub",
          "type": "IdentityHub",
          "serviceEndpoint": {
            "instances": [
              "https://hub.did.msidentity.com/v1.0/test-instance-id"
            ]
          }
        }
      ],
      "verificationMethod": [
        {
          "id": "test-signing-key",
          "controller": "did:web:example.com",
          "type": "EcdsaSecp256k1VerificationKey2019",
          "publicKeyJwk": {
            "crv": "secp256k1",
            "kty": "EC",
            "x": "test-x",
            "y": "test-y"
          }
        }
      ],
      "authentication": [
        "test-signing-key"
      ],
      "assertionMethod": [
        "test-signing-key"
      ]
    }
  linkageDocument: >
    {
      "@context": "https://identity.foundation/.well-known/did-configuration/v1",
      "linked_dids": ["eyJhbGciOiJFZERTQSIsImtpZCI6ImRpZDprZXk6ejZNa29USHNnTk5yYnk4SnpDTlExaVJMeVc1UVE2UjhYdXU2QUE4aWdHck1WUFVNI3o2TWtvVEhzZ05OcmJ5OEp6Q05RMWlSTHlXNVFRNlI4WHV1NkFBOGlnR3JNVlBVTSJ9.eyJleHAiOjE3NjQ4NzkxMzksImlzcyI6ImRpZDprZXk6ejZNa29USHNnTk5yYnk4SnpDTlExaVJMeVc1UVE2UjhYdXU2QUE4aWdHck1WUFVNIiwibmJmIjoxNjA3MTEyNzM5LCJzdWIiOiJkaWQ6a2V5Ono2TWtvVEhzZ05OcmJ5OEp6Q05RMWlSTHlXNVFRNlI4WHV1NkFBOGlnR3JNVlBVTSIsInZjIjp7IkBjb250ZXh0IjpbImh0dHBzOi8vd3d3LnczLm9yZy8yMDE4L2NyZWRlbnRpYWxzL3YxIiwiaHR0cHM6Ly9pZGVudGl0eS5mb3VuZGF0aW9uLy53ZWxsLWtub3duL2RpZC1jb25maWd1cmF0aW9uL3YxIl0sImNyZWRlbnRpYWxTdWJqZWN0Ijp7ImlkIjoiZGlkOmtleTp6Nk1rb1RIc2dOTnJieThKekNOUTFpUkx5VzVRUTZSOFh1dTZBQThpZ0dyTVZQVU0iLCJvcmlnaW4iOiJpZGVudGl0eS5mb3VuZGF0aW9uIn0sImV4cGlyYXRpb25EYXRlIjoiMjAyNS0xMi0wNFQxNDoxMjoxOS0wNjowMCIsImlzc3VhbmNlRGF0ZSI6IjIwMjAtMTItMDRUMTQ6MTI6MTktMDY6MDAiLCJpc3N1ZXIiOiJkaWQ6a2V5Ono2TWtvVEhzZ05OcmJ5OEp6Q05RMWlSTHlXNVFRNlI4WHV1NkFBOGlnR3JNVlBVTSIsInR5cGUiOlsiVmVyaWZpYWJsZUNyZWRlbnRpYWwiLCJEb21haW5MaW5rYWdlQ3JlZGVudGlhbCJdfX0.aUFNReA4R5rcX_oYm3sPXqWtso_gjPHnWZsB6pWcGv6m3K8-4JIAvFov3ZTM8HxPOrOL17Qf4vBFdY9oK0HeCQ"]
    }
```

#### Configuring Signing Key

You must configure a signing key by entering key information in the
`signingKeys` section of the config, and the public keys will be published in
the `./well-known/jwks.json` endpoint for keys with the `id_token` purpose as
well as in the `.well-known/did.json` endpoint for keys with the
`authorization_request` purpose. Keys with only the `access_token` purpose
sign exchange result JWTs (`exchange_token`) and are not advertised in JWKS.

#### Signing key purposes

Each signing key entry may list one or more `purpose` values:

- **`authorization_request`**: Signs OID4VP authorization request JARs. Required for many verifier flows. For `x509_san_dns`, the key must include `certificatePem` trusted by wallets.
- **`access_token`**: Signs exchange result tokens (`exchange_token`) returned to the browser or wallet after a successful presentation so the UI can load exchange results. If omitted, OpenCred generates a key at startup and logs a warning (problematic behind load balancers unless you configure a stable key).
- **`id_token`**: Signs OIDC `id_token` JWTs for OpenID Connect login / token endpoint flows. Required only for workflows with `oidc.redirectUri` (a URL string or list of allowed callback URLs; related OIDC settings).

You can combine purposes on one key (e.g. `authorization_request` + `access_token` on the same ES256 key with a certificate) or use separate key entries.

Supported key types for JWT signing include:

JWT alg `ES256`: generate a seed with
`npm run generate:prime256v1 authorization_request access_token --domain=<your.domain>` (add `--domain` when you need `certificatePem` for DC API).

```yaml
signingKeys:
  - type: ES256
    id: 91705ba8b54357e00953b2d5cc2d805c25f86bbec4777ea4f0dc883dd84b4803
    privateKeyPem: |
      -----BEGIN PRIVATE KEY-----
      MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgdU1KX0SdMjy4AzVm
      5awy7B3tHz0y+mckq/x2V8fWwrmhRANCAARkJ4rsoMcdayGPTcAbgLfKRdqwN57I
      n9CRsED9Yno+oC4R7xz6xXpT2CQAkioPDmou1DYYU+oMaV9lCjvw9vqs
      -----END PRIVATE KEY-----
    publicKeyPem: |
      -----BEGIN PUBLIC KEY-----
      MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZCeK7KDHHWshj03AG4C3ykXasDee
      yJ/QkbBA/WJ6PqAuEe8c+sV6U9gkAJIqDw5qLtQ2GFPqDGlfZQo78Pb6rA==
      -----END PUBLIC KEY-----
    purpose:
      - authorization_request
      - access_token
      # - id_token   # add for OIDC login flows only
```

#### X.509 Certificate Configuration

For OID4VP verification exchanges that use the `x509_san_dns` `client_id_scheme`,
you can optionally configure an X.509 certificate chain in the signing key
configuration. When configured, the certificate will be included in the `x5c`
header of the authorization request JWT.

To configure a certificate, add the `certificatePem` field to your signing key
configuration. The certificate chain should be provided in PEM format, with
multiple certificates concatenated if you have an intermediate chain.

When a `certificatePem` is present, `publicKeyPem` is **optional**: omit it and
OpenCred derives the public key from the certificate. This avoids pasting a
public key that does not belong to the certificate. Supply `publicKeyPem`
explicitly only when there is no certificate to derive it from:

```yaml
signingKeys:
  - type: ES256
    id: 91705ba8b54357e00953b2d5cc2d805c25f86bbec4777ea4f0dc883dd84b4803
    privateKeyPem: |
      -----BEGIN PRIVATE KEY-----
      MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgdU1KX0SdMjy4AzVm
      5awy7B3tHz0y+mckq/x2V8fWwrmhRANCAARkJ4rsoMcdayGPTcAbgLfKRdqwN57I
      n9CRsED9Yno+oC4R7xz6xXpT2CQAkioPDmou1DYYU+oMaV9lCjvw9vqs
      -----END PRIVATE KEY-----
    certificatePem: |
      -----BEGIN CERTIFICATE-----
      MIICXjCCAcegAwIBAgIU... (leaf certificate)
      -----END CERTIFICATE-----
      -----BEGIN CERTIFICATE-----
      MIICXjCCAcegAwIBAgIU... (intermediate certificate, if any)
      -----END CERTIFICATE-----
    purpose:
      - authorization_request
```

**Important requirements:**

- The domain name of the OpenCred server must be included in Subject
  Alternative Names (SANs) in the certificate. If you supply `publicKeyPem`
  explicitly, it must match the certificate's public key; OpenCred warns at
  startup when a signing key or wallet certificate does not match its
  certificate.

- **Certificate trust**: Some wallets allow self-signed certificates, while
  others require leaf certificates from a particular trusted chain. The trust
  anchor (root CA certificate) is automatically excluded from the `x5c` header
  per HAIP specification, so only the leaf certificate and any intermediate
  certificates should be included in the `certificatePem` field.

#### Configuring id_token claims for OIDC
Within your workflow configuration, you may configure claims that will be
extracted from a credential and included in the id_token result of an Open ID
Connect login flow. The following example will extract the `email` claim from a
credential that is presented by the user. The `email` claim will be included in
the id_token that is returned to the relying party.

```yaml
workflows:
  - clientId: example
    clientSecret: example
    type: native
    oidc:
      redirectUri: http://localhost:8080/oidc/callback
      claims:
        - name: email
          path: userEmail
```

`redirectUri` may be a single URL string or a list of URLs when multiple
callback URLs are allowed; the `redirect_uri` on `/context/login` must match one
entry.

This configuration will place an `email` claim in the JWT, and the value of that
claim will be drawn from `credentialSubject.userEmail` path in the credential
that is verified to match the workflow requirements, if successfully presented.
In the workflow, you can use the method appropriate to the workflow type to
specify which Verifiable Credential type, context, and/or issuers you will
accept. This enables the specification of a plaintext `path` relative to
`credentialSubject` to source the claim value from.

#### Configuring Exchange Variables

It is possible to include additional variables that will be passed along with an
exchange. These can be passed through to the exchange creation process via query
parameters or as JSON body properties. It is important to note that these params
originate from the client side application and so should be treated as
"untrusted".

While configuring a workflow an `untrustedVariableAllowList` property contains a
list of variables that are allowed to be passed in this manner.

```yaml
workflows:
  - clientId: example
    clientSecret: example
    type: native
    untrustedVariableAllowList:
      - caseId
      - color
```

#### Configuring a Workflow Step

A workflow step configures the specifics of how a presentation is requested.
The step contains a `verifiablePresentationRequest` which uses a [VPR](https://w3c-ccg.github.io/vp-request-spec/) to create a [Presentation Exchange (PE)](https://identity.foundation/presentation-exchange/) object to be included in the request. If for whatever
reason the constraints need to be overwritten that can be accomplished using the
`constraintsOverride` property.

##### Callbacks

A step can also include a callback that will be sent an http POST request with
the `id`, `variables` and `step` of the exchange. The callback URL can
optionally be protected by oauth2 and can include headers using a customizable
variable.

```yaml
callback:
  url: http://localhost:9000/callback
  headersVariable: callbackHeaders
  oauth:
    issuer: http://example.com
    token_url: http://example.com/token
    client_secret: exampleClientSecret
    client_id: exampleClientId
    scope:
      - default
```

The callback can be further customized with optional properties, each of which
is a no op when unset. `headers` sends static headers with the request, useful
for values that should not live in an exchange variable, such as an API key.

By default (when `body` is unset) the callback POST body is
`{id, variables, step}`, where `variables` is the full set of exchange
variables (including the verified presentation under `results`). To curate the
body for data minimization, add a `body` block. When `body` is present:

- `variables` is an allowlist of exchange variable names to include. If it is
  omitted or empty, no plain exchange variables are sent.
- `vpToken` includes the raw submitted `vp_token` at the top level of the body.
- `verifiablePresentation` includes the verified presentation object at the top
  level of the body.
- `verifiableCredential` includes the credential(s) extracted from the verified
  presentation at the top level of the body.

The presentation artifacts (`vpToken`, `verifiablePresentation`,
`verifiableCredential`) are only added when their flag is `true`, so a callback
configurator receives exactly what they opt into.

```yaml
callback:
  url: http://localhost:9000/callback
  headers:
    callbackHeader: callbackValue
  body:
    variables:
      - caseId
      - color
    vpToken: false
    verifiablePresentation: true
    verifiableCredential: true
```

When the callback returns a JSON response body, it is stored on the exchange
under `variables.callbackResponse` (the whole response object, no configuration
required). This makes the response available to later steps and to the success
view.

##### Displaying values on the success view

`successViewFields` renders selected exchange-variable values on the
`/verification` and `/login` success screens (present-only: a field is shown
only when its path resolves). Each entry has a `path` (a JSONPath into the
exchange variables, e.g. into the stored `callbackResponse`) and a label:
provide a literal `label` (simplest, for a single language) and/or an i18n
`labelKey` (at least one is required). The view prefers `labelKey` when it
resolves in the current locale, otherwise the literal `label`.

The general success message shown above the fields is the `verificationSuccessMessage`
translation (empty by default, so it only appears when set). Both it and any
field label keys are customizable through the workflow `translations`.

```yaml
workflows:
  - clientId: example
    clientSecret: example
    type: native
    successViewFields:
      # single language: a literal label
      - path: $.callbackResponse.message
        label: Status
      # multi-language: a key resolved via translations
      - path: $.callbackResponse.zone.name
        labelKey: successField_zone
    translations:
      en:
        verificationSuccessMessage: "Parking verified."
        successField_zone: "Zone"
```

#### Configuring Exchange UX Methods

OpenCred supports two methods for initiating an exchange with a wallet app,
Credential Handler API ([CHAPI](https://chapi.io/)), and OpenID for Verifiable
Presentations([OID4VP](https://openid.github.io/OpenID4VP/openid-4-verifiable-presentations-wg-draft.html)).
Implementers may choose which of these protocols are supported by configuring
the `options.exchangeProtocols` list in the config file. The order of the
protocols controls the order in which they are offered to the user.

```yaml
options:
  exchangeProtocols:
    - chapi
    - openid4vp
```

If this section is omitted, both protocols (`openid4vp` and `chapi`)
will be offered, with an OID4VP QR code offered to the user first.

##### Wallet buttons for the DC API

A workflow may configure `dcApiButtons` so that a single button requests several
authorization-request profiles together in one browser Digital Credentials API
call, letting one button reach wallets that read different credential formats.
It is optional: without it, one button per enabled compatible wallet is shown,
which is the pre-existing behavior.

```yaml
workflows:
  - clientId: example
    type: native
    dcApiButtons:
      - id: mdl
        label: Present your mobile ID
        profiles:
          - apple-wallet
          - google-wallet
```

Profile order is significant, and two profiles that produce the same DC API wire
format may not share a button. On a mobile device, a button shows only when one
of its wallets supports that platform (for example, an Apple-Wallet button is
hidden on Android); desktop shows every button. See
[docs/00-configure-workflow.md](docs/00-configure-workflow.md) for the full
reference, prerequisites, and rationale, and
[docs/adr/2026-09-09-platform-gated-dc-api-buttons.md](docs/adr/2026-09-09-platform-gated-dc-api-buttons.md)
for the platform-gating design.

#### Public Workflow Listing

By default, workflows in OpenCred are private and are accessed directly via their
specific endpoints or through OIDC client configurations. However, some use cases
may benefit from displaying a public listing of available workflows on the home
route, allowing users to browse and select from available verification workflows.

To enable public workflow listing, set `workflowListingEnabled` to `true` in the
`options` section of your configuration:

```yaml
options:
  workflowListingEnabled: true
```

When enabled, any workflow with `public: true` will be displayed on the home
route (`/`) as a selectable card. Each workflow can be marked as public by
adding the `public: true` property to its configuration:

```yaml
workflows:
  - clientId: example
    clientSecret: example
    type: native
    public: true
    name: "Example Verification"
    description: "An example verification workflow"
    query:
      ...
```

The public workflow listing feature is disabled by default (`workflowListingEnabled: false`).
Only workflows explicitly marked with `public: true` will appear in the listing,
ensuring that sensitive or internal workflows remain private.

#### Configuring Translations

##### With Translations in Configuration

The login page has text entries stored in the translations entries of the
config. To configure the text of the login page set the following entries with
the enabled languages as the first level of `translations`:

```yaml
translations:
  en:
    translations:
      en: English
      fr: French
    translate: Translate
    qrTitle: Login with your Wallet app
    qrPageExplain: Scan the following QR Code using the Wallet app on your phone.
    qrPageExplainHelp: (<a href="https://youtube.com">How do I do it?</a>)
    qrFooter: "Note: Already on your phone with the Wallet app? Open the Wallet app, then come back and tap on the QR code above."
    qrFooterHelp: Difficulty using the Wallet app to login? revert to using password <a href="#">here</a>
    qrDisclaimer: If you don't have a Wallet app download it from the app store.
    qrClickMessage: The Wallet app must be running in the background.
    openid4vpAnotherWay: Want to try another way?
    openid4vpQrAnotherWay: Use a wallet on this device
    chapiPageAnotherWay: "Looking for a QR code to scan with your wallet app instead?"
    loginCta: "Login with your credential wallet"
    loginExplain: "To login with your credential wallet, you will need to have the credential wallet app <with configurable URL to app stores> installed"
    appInstallExplain: "If you don't have a credential wallet yet, you can get one by downloading the credential wallet app <with configurable URL to app stores>"
    appCta: "Open wallet app"
    copyright: "Powered by OpenCred"
    pageTitle: "Login"
  fr:
    translations:
      en: Anglais
      fr: Français
    translate: Traduire
    qrTitle: Connectez-vous avec votre application CA DMV Wallet
    ...
```

##### With Google Translate

It is also possible to use an embedded Google Translate widget that will enable
translations without including all of the translations in the configuration. To
enable this feature include a `customTranslateScript` property (which will
override manual translations) in the config with a URL to a script that includes
a script for injecting the widget. To use the default Google Translate script
use the following config:

```yaml
customTranslateScript: https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit
```

#### Configuring Audit
You can add auditing support to OpenCred to ensure that a VP token presented in the past was valid at the time it was presented. The VP token can be one of two formats: (1) JWT or (2) Data Integrity. In order to enable this feature, use the boolean field `audit.enable` and the array field `audit.types` in the config file. Additionally, you may optionally configure the following fields: `reCaptcha.enable` (boolean), `reCaptcha.version` (number), `reCaptcha.siteKey` (string), `reCaptcha.secretKey` (string), and `reCaptcha.pages` (array) (more on these later).

The `audit.enable` field enables support for auditing in an OpenCred deployment (default: `false`).

The `audit.types` field is an array that can contain multiple audit profiles. Each profile can be either:
- A **preset** (built-in configuration) - Use the `preset` field to reference a built-in audit configuration
- A **custom** profile - Use the `name` field and `fields` array to define your own audit profile

##### Using Built-in Presets

OpenCred includes a built-in preset for auditing ISO 18013 Driver's License credentials. The preset `Iso18013DriversLicenseCredential:2025` provides a pre-configured audit profile named "Driver's License or ID Card" with the following fields:
- First Name
- Last Name
- Date of Birth
- Sex (dropdown with options: Male, Female, Not Known, Not Applicable)
- Veteran status (dropdown: Yes/No)
- Issuing Authority
- Document Number (DL/ID Number)
- REAL ID Compliance (dropdown: Fully Compliant/Non-Compliant)
- Issue Date
- Expiry Date

To use the preset, simply reference it in your configuration:

```yaml
audit:
  enable: true
  types:
    - preset: Iso18013DriversLicenseCredential:2025
```

##### Defining Custom Audit Types

If you need to create a custom audit profile, you can define it with a `name` and `fields` array. Here is a sample custom audit configuration:

```yaml
audit:
  enable: true
  types:
    - name: Custom DL
      fields:
        - type: text
          id: given_name
          name: First Name
          path: "$.credentialSubject.driversLicense.given_name"
          required: false
        - type: text
          id: family_name
          name: Last Name
          path: "$.credentialSubject.driversLicense.family_name"
          required: false
        - type: date
          id: birth_date
          name: Date of Birth
          path: "$.credentialSubject.driversLicense.birth_date"
          required: false
        - type: dropdown
          id: sex
          name: Sex
          path: "$.credentialSubject.driversLicense.sex"
          required: false
          options:
            Male: 1
            Female: 2
            "Not Known": 0
            "Not Applicable": 9
          default: Male
        - type: dropdown
          id: senior_citizen
          name: Are you a senior citizen?
          path: "$.credentialSubject.senior_citizen"
          required: true
          options:
            "Yes": 1
            "No": null
          default: "No"
```

##### Combining Preset and Custom Types

You can combine both preset and custom audit types in the same configuration:

```yaml
audit:
  enable: true
  types:
    - preset: Iso18013DriversLicenseCredential:2025
    - name: Custom DL
      fields:
        - type: text
          id: given_name
          name: First Name
          path: "$.credentialSubject.driversLicense.given_name"
          required: false
        # ... more fields ...
```

If you would like to check for matching values in the token's credential
in a web interface, you can specify the following attributes for each
field of interest within each audit type's `fields` array and visit `BASE_URL/audit-vp` in the browser:
- `type` - The field type (currently, supports `text`, `number`, `date`, and `dropdown`).
- `id` - The field ID (can be anything, but must be unique among other fields within the same audit type).
- `name` - The field name that appears in the web interface.
- `path` - The field path in the credential (must be unique among other fields within the same audit type).
- `required` - Whether the admin user is required to enter a value for the field in the web interface.
- `options` - Data binding from user-friendly name to associated value for the field in the web interface. This property is used whenever a field can have one of multiple possible machine-readable values in a discrete set of options (e.g., `Male` -> `1`, `Female` -> `2`). The input for this field will be presented as a dropdown selection element. If one of the options is the absence of the field from the credential, you can represent this by binding the field to `null`. For example, here are the expectations for each selection for the field named `Are you a senior citizen?` in the sample snippet above:
  - `Yes` - There exists a field with path `$.credentialSubject.senior_citizen` containing value `1` in the credential.
  - `No` - There does **not** exist a field with path `$.credentialSubject.senior_citizen` in the credential.
- `default` - The default value for the field in the web interface (if not required). For a dropdown-type field, use the string label of the field, not the value.

If you would like to enable reCAPTCHA in the audit web interface, you should specify the following fields after registering your OpenCred domain in the [reCAPTCHA registration page](https://www.google.com/recaptcha/admin/create) (Note: you may register `localhost` for local development):
- `reCaptcha.enable` - Whether to enable reCAPTCHA (default: `false`).
- `reCaptcha.version` - The version of reCAPTCHA that you registered for the domain (required if `reCaptcha.enable` is `true`). At the time of this writing, the only available versions are `2` and `3`.
- `reCaptcha.siteKey` - The reCAPTCHA site key that you registered for the domain (required if `reCaptcha.enable` is `true`).
- `reCaptcha.secretKey` - The reCAPTCHA secret key that you registered for the domain (required if `reCaptcha.enable` is `true`).
- `reCaptcha.pages` - Array of page IDs for which to enable reCAPTCHA (`audit` in the case of the audit web interface).

If you want to test out the audit feature, follow these steps:
1. Run an instance of OpenCred using the instructions below.
2. Follow the steps in the running app to present a credential to OpenCred.
3. Run `mongosh mongodb://localhost:27017/opencred_localhost`.
4. Run `db.Exchanges.find().pretty()`.
5. Search for `vpToken`.
6. Run `cp test/fixtures/audit/vpTokenExample.json test/fixtures/audit/vpToken.json`.
7. Open `test/fixtures/audit/vpToken.json` and replace the value in the `vpToken` field with the token from an earlier step.
8. Optionally, add mapping from credential field paths to expected value.
9. Run `npm run audit-vp BASE_URL`, where `BASE_URL` is the base URL of the running app, configured as `app.server.baseUri` in the config.
10. Observe verification results.

#### Configuring database record expiration
OpenCred aims to retain little information about credential exchanges beyond when these records are needed. By default, records are retained for 24 hours (86400000 ms). This retention limit is configurable via `options.recordExpiresDurationMs` in milliseconds. For example, to retain records for 1 hour, set `options.recordExpiresDurationMs` to `3600000`. The `options` section of the config file appears within `opencred`. See [combined.example.yaml](./configs/combined.example.yaml) for an example.

```yaml
options:
  recordExpiresDurationMs: 3600000
```

### Run via node

This app uses a `@bedrock/express` server and a Vue 3 UI client application. It
supports hot reloading for UI changes during development.

Prerequisites:

* Node v20
* MongoDB v5

Install dependencies, compile the UI, and run the server:

```sh
$ npm i
$ npm run build
$ npm run start
```

### Optional Remote Tunnel Setup

In order to interact with a wallet or resolve `did:web` identifiers remotely, it
will be necessary to run the server over HTTPS from your local computer. You can
use [localtunnel](https://localtunnel.github.io/www/) to set up a tunnel to your
local server.

First, you must install localtunnel globally.

```sh
npm i -g localtunnel
```

And then run the tunnel

```sh
npm run tunnel
```

The above command will output the domain of your remote tunnel URL. You will
need to access that URL once to finish setting up the tunnel using the
instructions on that page.

Set your `app.server.baseUri` in your `combined.yaml` with the above URL: `baseUri: "https://evil-cows-return.loca.lt"`

Then, you can run the server with the following:

```sh
npm run start
```

### Run via Docker

You can build and run the server via Docker mounting your local configuration
file with the following commands. `$PWD` substitution is the expected format for
current working directory unix/bash/zsh, Substitute your actual project root
path for other systems.

```sh
$ docker build . -t opencred-platform
$ docker run -d -p 22443:22443 -v $PWD/configs:/etc/app-config opencred-platform
$ curl https://localhost:22443/health/live
```

## Integrating with OpenCred

OpenCred makes it easy to request a credential from a user and return
information to a connected application or "relying party." This can either be
done with OpenID Connect or calling OpenCred's HTTP API for more precise
control.

* Choose OpenID Connect if you can redirect the user in a browser to OpenCred
  and want to use a standard protocol for authentication that may already be
  supported in your environment or easy to integrate using a well-known library.
  This method enables you to obtain an `id_token` that contains claims extracted
  from the credential that the user presents.
* Choose the HTTP API if redirecting the user in a browser is impractical, you
  want to present the credential request to the user via your own interface
  (displaying a QR code and enabling the user to launch a wallet app for
  same-device wallet use), or you want to receive the Verifiable Presentation
  and Verifiable Credential data in their original form.


### OpenID Connect (OIDC) Login

You can enable users to sign into a relying party application with a Verifiable
Credential using OpenCred as an identity provider connected over OAuth 2.0 /
OpenID Connect. OpenCred returns a signed `id_token` that contains specific claims

 There is an `openid-configuration` endpoint at
`/.well-known/openid-configuration` with detailed information about the
algorithm and protocol support that the server has. It references a JWKS
(keyset) endpoint at `/.well-known/jwks.json` that contains the signing key used
to sign an id_token. Dynamic registration is not supported, so you must
configure `clientId` and `clientSecret` in the workflow configuration manually,
along with the credential exchange workflow that you want to use for this
client.

The OIDC workflow follows this process:

* Relying party directs a user's browser to the `/login` endpoint with
  appropriate query parameters `client_id`, `redirect_uri`, `response_type`,
  `scope`, and `state`.
* The user is presented a login page with a QR code that can be scanned by a
  wallet app for wallets on a different device (using
  [OID4VP](https://openid.github.io/OpenID4VP/openid-4-verifiable-presentations-wg-draft.html))
  or a wallet initiation button for a wallet on the same device (using
  [CHAPI](https://chapi.io/)).
* The user scans their wallet app and selects a credential to present to the
  relying party. The wallet posts a signed presentation to OpenCred, and
  OpenCred verifies it, and updates the state of the exchange with the
  information.
* The user is redirected back to the relying party with a code that can be
  exchanged for an id_token.
* The relying party exchanges the code for an id_token, which contains claims
  extracted from the credential based on the relying party's configuration.
* The relying party now can the information, such as a user identifier, to look
  up user data and authenticate the user or augment a user's profile.

Notes:
* You must configure a signing key with the `id_token` purpose in the config to
  use this method of integration. The public key will be published in the
  `/.well-known/jwks.json` endpoint.
* You must configure `claims` of your workflow to specify which claims you
  want to extract from the credential and include in the `id_token` result.
* `ES256` is the only supported signing algorithm for id_tokens to date.
* `PKCE` not yet supported.
* There is no `userinfo` endpoint, the app only supports an `id_token` result.

### HTTP API Integration

Each time a relying party application requests a credential from a user,
OpenCred manages a credential "exchange" that lets the user present a Verifiable
Presentation containing a Verifiable Credential, which is verified and made
available to the relying party. The HTTP API is documented in the
[OpenAPI](https://swagger.io/specification/) format. You can view the API
documentation in a Swagger UI at the `/api-docs` endpoint when the application
is running.

The HTTP API workflow follows this process:
* Establish configuration for a relying party with `clientId`, `clientSecret`,
  and a workflow.
* Initiate an exchange for your chosen workflow with `POST
  /workflows/{workflowId}/exchanges`. Authenticate this request using HTTP Basic
  Auth using your client ID and client secret.
* The response will contain an `OID4VP` URI and a `QR` code as a Data URI that
  you can present to your user to scan with a wallet app as well as a `vcapi`
  value that you can use to initiate a CHAPI wallet flow. It contains an
  `exchangeId` that will be used to check status and an `accessToken` that is a
  short lived access token that allows you to authenticate the status check
  request.
* The user activates their wallet, for example by scanning the QR code that you
  present to them in your application, and presents a credential.
* Check the status of the exchange with `GET
  /workflows/{workflowId}/exchanges/{exchangeId}`. Authenticate this request
  with a Bearer token using `Authorization: Bearer {accessToken}` with the
  `accessToken` from the exchange initiation. Or you may continue to use the
  Basic method from the first request. The accessToken is short lived and will
  expire after a 15 minutes and may be made available to a browser client,
  whereas the `clientId` should only be held server-side.
* The response will contain an `exchange` object with a `state` that is either
  `pending`, `active`, `complete`, or `invalid` with additional results.

#### Redirecting users to the verification UI

For native workflows, use the interaction URL (`protocols.interact`) to
redirect users to OpenCred's verification UI. When a user opens the
interaction URL in a browser, they are redirected to the verification UI with
continuation context.

To use this flow:

1. Create an exchange with `POST /workflows/{workflowId}/exchanges`.
2. Get protocols with `GET /interactions/{exchangeId}` (or use
   `GET /workflows/{workflowId}/exchanges/{exchangeId}/protocols`).
3. Use `protocols.interact` for the QR code or link. When the user opens it
   in a browser, they are redirected to the verification UI.
4. Poll the exchange status with `GET
   /workflows/{workflowId}/exchanges/{exchangeId}` until the `state` is
   `complete` or `invalid`.

### Web Application Firewall rules

OpenCred must be run behind a reverse proxy or Web Application Firewall
(WAF). The `trustProxy` flag MUST be enabled, so the client IP is taken from the
`X-Forwarded-For` header. Terminate TLS at the WAF and set that header there.
If the application is reachable without passing through the proxy, a client can
forge `X-Forwarded-For` and defeat any IP-based rule that you set.

The routes fall into two groups. The first must be reachable from the open
Internet, because they are called directly by a browser, a wallet app, or an external service. The second group is called only by your application backend
over an internal channel and must not be exposed to the public Internet
because the calls can expose PII that is temporarily processed by OpenCred.

#### Publicly routable

These routes are reached by browsers and digital wallets that OpenCred does not
control. Blocking them will break digital credential presentation flows.

| Publicly routable endpoints |
|---|
| Route: `GET /`, `GET /login`, `GET /verification`, `GET /audit-presentation`<br>Called by: Browser (SPA views) |
| Route: `GET /context/login`<br>Called by: Browser, redirected to by your web application |
| Route: `GET /context/verification`<br>Called by: Browser, redirected by your web application |
| Route: `GET /context/continue`<br>Called by: Browser, from an interaction link |
| Route: `GET /config/app.json`<br>Called by: Browser, used to boostrap the OpenCred UI |
| Route: `GET /interactions/{exchangeId}`<br>Called by: Browser and wallet (QR / link target) |
| Route: `POST /workflows/{workflowId}/exchanges/{exchangeId}`<br>Called by: Wallet (presentation submission) |
| Route: `GET /workflows/{workflowId}/exchanges/{exchangeId}/openid/client/authorization/request`, `POST /workflows/{workflowId}/exchanges/{exchangeId}/openid/client/authorization/request`<br>Called by: Wallet (OID4VP request) |
| Route: `POST /workflows/{workflowId}/exchanges/{exchangeId}/openid/client/authorization/response`<br>Called by: Wallet (OID4VP response) |
| Route: `POST /workflows/{workflowId}/exchanges/{exchangeId}/events`<br>Called by: Browser (telemetry; bearer token) |
| Route: `POST /verification/callback`<br>Called by: Microsoft Entra Verified ID service |
| Route: `GET /.well-known/did.json`<br>Called by: Any verifier resolving the service's `did:web` |
| Route: `GET /.well-known/did-configuration.json`<br>Called by: Any client checking domain linkage |
| Route: `GET /.well-known/jwks.json`<br>Called by: Relying party validating an `id_token` |
| Route: `GET /.well-known/openid-configuration`<br>Called by: OIDC client discovery |
| Route: `GET /version`<br>Called by: Operators and automated clients |
| Route: `GET /health/live`<br>Called by: Load balancer health checks |

Notes on specific routes:

* `POST /workflows/{workflowId}/exchanges/{exchangeId}` and the two OID4VP
  `authorization` routes do not use an `Authorization` header. The exchange ID
  is an unguessable 128-bit random number. Do not add a rule
  that requires an `Authorization` header on these routes.
* `/verification/callback` is called by Microsoft Entra, and
  only when an `microsoft-entra-verified-id` workflow is configured. It contains
  a per-exchange callback token in the `Authorization` header. If no Entra
  workflow is in use, block it. Otherwise restrict it to Microsoft's published
  Entra source ranges rather than exposing it to the whole Internet.
* `/audit-presentation` accepts a VP token from an unauthenticated caller and
  performs signature verification and network fetches. Enable the `reCaptcha`
  option and apply a strict rate limit; see
  [Configuring Audit](#configuring-audit). If you do not do this, you will
  enable AI/LLM/bot attacks.
* `/config/app.json` is served to every browser. It contains configuration
  related to branding, translations, and workflow display data.

#### Internal use only

These routes are called by your web application's backend. Restrict them at the
WAF to the backend's source addresses, a private network path, or an mTLS
client certificate. Do not expose these routes to the public Internet as
they can temporarily contain transient secrets, PII, and a variety of other
sensitive information.

| Internal use only endpoints |
|---|
| Route: `POST /workflows/{workflowId}/exchanges`<br>Purpose: Create an exchange |
| Route: `POST /token`<br>Purpose: Exchange an OIDC code for an `id_token` |
| Route: `GET /workflows/{workflowId}/exchanges/{exchangeId}`<br>Purpose: Read exchange state and credential claims |
| Route: `POST /workflows/{workflowId}/exchanges/{exchangeId}/reset`<br>Purpose: Reset an exchange |
| Route: `GET /workflows/{workflowId}/exchanges/{exchangeId}/protocols`<br>Purpose: Read protocol URLs |
| Route: `GET /api-docs`<br>Purpose: OpenAPI documentation |

Notes on specific routes:

* `POST /workflows/{workflowId}/exchanges` and `POST /token` authenticate with
  the workflow's `clientSecret` over HTTP Basic Auth (or a form body on
  `/token`). This secret must never be leaked to the public Internet.
* `GET /workflows/{workflowId}/exchanges/{exchangeId}` returns the verified
  credential claims, so it is the route where presented PII can be extracted
  from OpenCred. It accepts either Basic Auth or a Bearer exchange access token.
  The access token is short-lived and may be given to a browser, so a deployment
  that polls exchange status from the browser has to allow this route from the
  Internet. Prefer polling from the relying party's backend and keeping the
  route internal. This route is the only one whose level of protection depends
  on the integration pattern.
* `/api-docs` serves a Open API specification describing every endpoint. It is
  not required at runtime. Block it in production, or restrict it to internal addresses.

#### Suggested rules

* Deny by default on the internal API endpoints, and allow only the relying
  party's egress addresses.
* Rate limit exchange creation per source address, and rate limit
  `/audit-presentation` more strictly.
* Keep the request body limit near OpenCred's own 200 KB cap. The OID4VP
  `authorization/response` route receives the largest legitimate HTTP bodies.
* Allow only the methods listed above on each route.
* Do not apply generic SQL-injection or XSS signature rules to the wallet
  routes. Presentations are large base64url and JSON payloads that routinely
  trip those signatures and cause valid verifications to fail.

## Testing

### Load Testing

Load testing can be performed using [artillery](https://www.artillery.io/docs).
To install artillery globally via `npm`:

```
npm install -g artillery@latest
```

Ensure that there is a workflow configuration in `combined.example.yaml` for a
load test client with `clientId: load-test` matching the configuration
for that client. Load testing requires on this configuration remaining congruent
with hardcoded fixtures and credentials in the load tests.

Run the load testing script:

```
npm run test:load
```

To run the load testing script against the QA environment:

With:
- `QA_BASIC_AUTH` variable in a `.env` file which is the base64url encoding of `client_id:client_secret`.
- `QA_BASE_URL` variable in a `.env` file which is the target base url.

```
npm run test:load:qa
```

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for how to report issues and open
pull requests. Report security issues as described in
[SECURITY.md](./SECURITY.md).

## Commercial Support

General commercial support for OpenCred is available through
[Digital Bazaar](https://www.digitalbazaar.com/). Commercial support for the
`@spruceid/opencred-dc-api` package is available through
[Spruce ID](https://spruceid.com/).

## License

[BSD-3-Clause](./LICENSE)
