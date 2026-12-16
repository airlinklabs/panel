import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import logger from '../../logger';

const LANG_REGEX = /^[a-zA-Z0-9_-]{1,16}$/;

function loadTranslations(lang: string): Record<string, unknown> {
  const langRoot = path.resolve(__dirname, '../../../../storage/lang');
  const fallbackPath = path.join(langRoot, 'en', 'lang.json');

  const safeLang =
    typeof lang === 'string' && LANG_REGEX.test(lang) ? lang : 'en';
  const langPath = path.resolve(langRoot, safeLang, 'lang.json');

  try {
    if (langPath.startsWith(langRoot + path.sep) && fs.existsSync(langPath)) {
      return JSON.parse(fs.readFileSync(langPath, 'utf8'));
    }
    return JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
  } catch (error) {
    logger.error(`Error loading translations for ${safeLang}:`, error);
    try {
      return JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
    } catch (fallbackError) {
      logger.error(
        'Error loading default English translations:',
        fallbackError,
      );
      return {};
    }
  }
}

export function translationMiddleware(
  req: Request,
  res: Response,
  next: () => void,
) {
  const rawLang = req.cookies && req.cookies.lang;
  const lang =
    typeof rawLang === 'string' && LANG_REGEX.test(rawLang) ? rawLang : 'en';
  (req as any).lang = lang;
  (req as any).translations = loadTranslations(lang);
  next();
}
