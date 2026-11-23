/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

// Keep the @bedrock/https-agent default, which verifies TLS certificates on
// outgoing connections. dev.js accepts self-signed certificates for local
// development.
import '@bedrock/https-agent';
