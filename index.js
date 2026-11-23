/*!
 * Copyright 2026 California Department of Motor Vehicles
 * Copyright 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

// Production entry point. The deployment supplies all configuration, in
// BEDROCK_CONFIG or BEDROCK_CONFIG_GZIP. Dev defaults live in dev.js, which
// is not part of the release image.
import * as bedrock from '@bedrock/core';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const {config} = bedrock;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
config.paths.config = path.join(__dirname, 'configs');
import './lib/index.js';

bedrock.start();
