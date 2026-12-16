import { Request, Response, NextFunction } from 'express';
import { WebSocket } from 'ws';
import bcrypt from 'bcrypt';

import logger from '../../logger';
import prisma from '../../../db';
import { getParamAsString } from '../../../utils/typeHelpers';

export const isAuthenticatedForServer =
  (serverIdParam: string = 'id') =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const userId = req.session?.user?.id;

    if (!userId) {
      res.redirect('/login');
      return;
    }

    try {
      const user = await prisma.users.findUnique({ where: { id: userId } });

      if (!user) {
        res.redirect('/login');
        return;
      }

      if (user.isAdmin) {
        next();
        return;
      }

      const serverId = req.params[serverIdParam];
      const server = await prisma.server.findUnique({
        where: { UUID: getParamAsString(serverId) },
        select: { ownerId: true },
      });

      if (server?.ownerId === userId) {
        next();
        return;
      }

      res.redirect('/');
    } catch (error) {
      logger.error('Error in isAuthenticatedForServer middleware:', error);
      res.redirect('/');
    }
  };

export const isAuthenticatedForServerWS =
  (serverIdParam: string = 'id', passwordParam: string = 'password') =>
  async (ws: WebSocket, req: any, next: NextFunction): Promise<void> => {
    const userId = req.session?.user?.id;
    const password = req.params[passwordParam];

    if (!userId && !password) {
      ws.close();
      return;
    }

    try {
      let user = null;
      if (userId) {
        user = await prisma.users.findUnique({ where: { id: userId } });
        if (user?.isAdmin) {
          next();
          return;
        }
      }

      const serverId = req.params[serverIdParam];
      const server = await prisma.server.findUnique({
        where: { UUID: getParamAsString(serverId) },
        include: { owner: true },
      });

      if (user && server?.ownerId === user.id) {
        next();
        return;
      }

      if (password && server?.owner?.password) {
        const isPasswordValid = await bcrypt.compare(password, server.owner.password);
        if (isPasswordValid) {
          next();
          return;
        }
      }

      ws.close();
    } catch (error) {
      logger.error('Error in isAuthenticatedForServerWS:', error);
      ws.close();
    }
  };
