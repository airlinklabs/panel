/**
 * ╳━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╳
 *      AirLink - Open Source Project by AirlinkLabs
 *      Repository: https://github.com/airlinklabs/panel
 *
 *     © 2025 AirlinkLabs. Licensed under the MIT License
 * ╳━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╳
 */

import { Router, Request, Response } from 'express';
import { isAuthenticated } from '../../handlers/utils/auth/authUtil';
import { performFactoryReset, verifyFactoryResetCode } from '../../handlers/factoryReset';
import logger from '../../handlers/logger';
import type { Module } from '../../handlers/moduleInit';

const adminModule: Module = {
  info: {
    name: 'Admin Factory Reset Module',
    description: 'Factory reset of the panel. Admin only, needs the CLI code.',
    version: '1.0.0',
    moduleVersion: '1.0.0',
    author: 'AirlinkLab',
    license: 'MIT',
  },

  router: () => {
    const router = Router();

    // ── POST /api/admin/factory-reset ────────────────────────────────────────
    // Admin only. The reset code is printed in the panel terminal (CLI).
    router.post('/api/admin/factory-reset', isAuthenticated(true), async (req: Request, res: Response) => {
      const code = typeof req.body?.code === 'string' ? req.body.code : '';

      if (!code.trim()) {
        return res.status(400).json({ success: false, error: 'Enter the factory reset code from the panel terminal.' });
      }

      const check = verifyFactoryResetCode(code);
      if (!check.ok) {
        return res.status(check.status ?? 403).json({ success: false, error: check.error });
      }

      try {
        await performFactoryReset();
        res.clearCookie('connect.sid');
        return res.json({ success: true, message: 'Factory reset complete.' });
      } catch (error) {
        logger.error('Factory reset failed:', error);
        return res.status(500).json({ success: false, error: 'Factory reset failed. Check the panel terminal.' });
      }
    });

    return router;
  },
};

export default adminModule;
