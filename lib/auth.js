/*!
 * Copyright 2023 - 2026 California Department of Motor Vehicles
 * Copyright 2023 - 2026 Digital Bazaar, Inc.
 *
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {BaseWorkflowService} from './workflows/base.js';
import {config} from '@bedrock/core';
import {findWorkflowByCredentials} from './resolveClient.js';
import {verifyExchangeResultToken} from './workflows/common.js';

/**
 * Factory function that creates authentication middleware.
 *
 * @param {object} options - Authentication options.
 * @param {boolean} options.basic - Allow Basic authentication.
 * @param {boolean} options.bearer - Allow Bearer token authentication.
 * @param {boolean} options.body - Allow authentication via request body.
 * @returns {Function} Express middleware function.
 */
export const getAuthFunction = ({basic, bearer, body}) => {
  const ensureAuth = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    const parts = authHeader?.split(' ') ?? [];
    if(body && !req.workflow) {
      const body_id = req.body?.client_id;
      const body_secret = req.body?.client_secret;

      if(body_id && body_secret) {
        req.workflow = findWorkflowByCredentials(
          config.opencred.workflows, body_id, body_secret
        );
        if(req.workflow) {
          next();
          return;
        }
      }
    }

    if(basic && !req.workflow && parts.length > 0) {
      const val = Buffer.from(parts[1], 'base64').toString('utf-8');
      const authValueParts = val.split(':');
      if(
        authValueParts.length !== 2
      ) {
        res.status(401).send(
          {message: 'Malformed Authorization header'}
        );
        return;
      }
      const clientId = authValueParts[0];
      const clientSecret = authValueParts[1];
      req.workflow = findWorkflowByCredentials(
        config.opencred.workflows, clientId, clientSecret
      );
      if(req.workflow) {
        next();
        return;
      }
    }

    if(!req.workflow) {
      res.status(401).send(
        {message: 'Client ID could not be resolved from request.'}
      );
      return;
    }
    const clientId = req.workflow.clientId;
    const clientSecret = req.workflow.clientSecret;

    if(!body && !req.headers.authorization) {
      res.status(401).send({message: 'Authorization header is required'});
      return;
    }

    if(!body && parts.length !== 2) {
      res.status(401).send(
        {message: 'Invalid Authorization format. Basic or Bearer required'}
      );
      return;
    } else if(basic && parts[0] == 'Basic') {
      const val = Buffer.from(parts[1], 'base64').toString('utf-8');
      const authValueParts = val.split(':');
      const usernameMatchesClient = authValueParts[0] === clientId ||
        authValueParts[0] === req.workflow?.workflowId;
      if(
        authValueParts.length !== 2 ||
        !usernameMatchesClient ||
        authValueParts[1] !== clientSecret
      ) {
        res.status(401).send(
          {message: 'Malformed token or invalid clientId or clientSecret'}
        );
        return;
      }
    } else if(bearer && parts[0] == 'Bearer') {
      const baseWorkflowService = new BaseWorkflowService();
      let exchange = await baseWorkflowService.getExchange({
        workflow: req.workflow,
        ...(req.params.exchangeId ? {id: req.params?.exchangeId} : {}),
        accessToken: parts[1],
        allowExpired: true
      });
      if(!exchange) {
        const tokenParts = parts[1].split('.');
        const looksLikeJwt = tokenParts.length === 3;
        if(looksLikeJwt) {
          try {
            const payload = await verifyExchangeResultToken(parts[1]);
            if(payload.scope !== undefined &&
              payload.scope !== 'exchange:partial') {
              res.status(401).send({message: 'Invalid token scope'});
              return;
            }
            const workflowMismatch = req.params.workflowId &&
              payload.workflowId !== req.params.workflowId;
            if(workflowMismatch) {
              res.status(404).send({message: 'Exchange not found'});
              return;
            }
            exchange = await baseWorkflowService.getExchange({
              id: payload.exchangeId,
              allowExpired: true
            });
            if(!exchange) {
              res.status(404).send({message: 'Exchange not found'});
              return;
            }
            if(exchange.workflowId !== payload.workflowId) {
              res.status(404).send({message: 'Exchange not found'});
              return;
            }
            req.exchange = exchange;
            req.exchangeScope =
              payload.scope === 'exchange:partial' ? 'partial' : undefined;
          } catch {
            res.status(401).send({message: 'Invalid or expired token'});
            return;
          }
        } else {
          res.status(404).send({message: 'Exchange not found'});
          return;
        }
      } else {
        req.exchange = exchange;
        if(exchange.workflowId !== req.workflow.clientId) {
          res.status(401).send({message: 'Invalid token'});
          return;
        }
      }
    } else if(body) {
      if(
        req.body.client_id !== clientId ||
        req.body.client_secret !== clientSecret
      ) {
        res.status(401).send(
          {message: 'Malformed token or invalid clientId or clientSecret'}
        );
        return;
      }
    } else {
      res.status(401).send(
        {message: 'Invalid Authorization header format. Basic auth required'}
      );
      return;
    }

    next();
  };
  return ensureAuth;
};
