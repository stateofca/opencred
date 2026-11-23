/*!
 * Copyright 2026 California Department of Motor Vehicles
 * Copyright 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {config} from '@bedrock/core';
import expect from 'expect.js';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const rootPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = file => fs.readFileSync(path.join(rootPath, file), 'utf8');

// Dev defaults live only in dev.js, which is never shipped. The config
// modules loaded in every environment must keep production-safe defaults.
describe('production defaults', () => {
  it('should verify TLS certificates after configs/https-agent.js',
    async () => {
      await import('../../../configs/https-agent.js');
      expect(config['https-agent'].rejectUnauthorized).to.be(true);
    });

  it('should not set a local database name in configs/database.js',
    async () => {
      await import('../../../configs/database.js');
      expect(config.mongodb.name).to.not.be('opencred_localhost');
    });
});

describe('release image', () => {
  it('should start from index.js, not dev.js', () => {
    const dockerfile = read('Dockerfile');
    expect(dockerfile).to.not.contain('dev.js');
    expect(dockerfile).to.match(/^CMD \[ "node", "index"/m);
  });

  it('should have an index.js entry point with no dev config', () => {
    const entry = read('index.js');
    expect(entry).to.contain('bedrock.start()');
    expect(entry).to.not.contain('combined.yaml');
    expect(entry).to.not.contain('rejectUnauthorized');
  });

  const ignored = read('.dockerignore').split('\n').map(line => line.trim());

  // dev.js and local config files hold developer settings and must not
  // reach an image.
  for(const entry of [
    'dev.js', 'configs/combined.yaml', 'configs/combined.generated.yaml',
    '.env', '.env.*'
  ]) {
    it(`should exclude ${entry} from the build context`, () => {
      expect(ignored).to.contain(entry);
    });
  }
});
