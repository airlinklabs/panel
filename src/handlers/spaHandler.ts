import { Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import * as ejs from 'ejs';

interface SPAPageData {
  content: string;
  title: string;
  scripts?: string[];
  styles?: string[];
  meta?: Record<string, string>;
}

const MAX_PAGE_CACHE_SIZE = 200;
const VOLATILE_CACHE_KEYS = new Set([
  'csrfToken',
  'csrf',
  '_csrf',
  'user',
  'req',
  'res',
  'session',
  'nonce',
  'timestamp',
  'isSPA',
  '_locals',
]);

export class SPAHandler {
  private static instance: SPAHandler;
  private static readonly MAX_CACHE_SIZE = MAX_PAGE_CACHE_SIZE;
  private pageCache = new Map<string, SPAPageData>();
  private cacheEnabled = process.env.NODE_ENV === 'production';

  static getInstance(): SPAHandler {
    if (!SPAHandler.instance) {
      SPAHandler.instance = new SPAHandler();
    }
    return SPAHandler.instance;
  }

  private buildCacheKey(viewPath: string, data: unknown): string | null {
    if (data === null || data === undefined) {
      return `${viewPath}_`;
    }

    if (typeof data !== 'object') {
      return `${viewPath}_${String(data)}`;
    }

    const seen = new WeakSet<object>();
    try {
      const serialized = JSON.stringify(data, (key, value) => {
        if (key && VOLATILE_CACHE_KEYS.has(key)) {
          return undefined;
        }
        if (typeof value === 'bigint') {
          return value.toString();
        }
        if (typeof value === 'function' || typeof value === 'symbol') {
          return undefined;
        }
        if (value !== null && typeof value === 'object') {
          if (seen.has(value)) {
            return '[Circular]';
          }
          seen.add(value);
        }
        return value;
      });

      if (serialized === undefined) {
        return null;
      }

      return `${viewPath}_${serialized}`;
    } catch {
      return null;
    }
  }

  private setCacheEntry(cacheKey: string, pageData: SPAPageData): void {
    if (this.pageCache.has(cacheKey)) {
      this.pageCache.delete(cacheKey);
    } else if (this.pageCache.size >= SPAHandler.MAX_CACHE_SIZE) {
      const oldestKey = this.pageCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.pageCache.delete(oldestKey);
      }
    }
    this.pageCache.set(cacheKey, pageData);
  }

  async renderPageContent(viewPath: string, data: any): Promise<SPAPageData> {
    const cacheKey = this.cacheEnabled ? this.buildCacheKey(viewPath, data) : null;

    if (this.cacheEnabled && cacheKey !== null && this.pageCache.has(cacheKey)) {
      const cached = this.pageCache.get(cacheKey)!;
      this.pageCache.delete(cacheKey);
      this.pageCache.set(cacheKey, cached);
      return cached;
    }

    try {
      const content = await this.renderView(viewPath, data);
      const pageData: SPAPageData = {
        content,
        title: this.extractTitle(data),
        scripts: this.extractScripts(content),
        styles: this.extractStyles(content),
        meta: this.extractMeta(data)
      };

      if (this.cacheEnabled && cacheKey !== null) {
        this.setCacheEntry(cacheKey, pageData);
      }

      return pageData;
    } catch (error) {
      throw new Error(`Failed to render page content: ${error}`);
    }
  }

  private async renderView(viewPath: string, data: any): Promise<string> {
    return new Promise((resolve, reject) => {
      ejs.renderFile(viewPath, data, (err: any, html: string) => {
        if (err) {
          reject(err);
        } else {
          resolve(this.extractContentOnly(html));
        }
      });
    });
  }

  private extractContentOnly(html: string): string {
    const contentMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
    if (contentMatch) {
      return contentMatch[1];
    }

    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) {
      let content = bodyMatch[1];
      content = content.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
      content = content.replace(/<link[^>]*>/gi, '');
      content = content.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
      return content;
    }

    return html;
  }

  private extractTitle(data: any): string {
    if (data.title) {
      return `${data.settings?.title || 'AirLink'} - ${data.title}`;
    }
    return data.settings?.title || 'AirLink';
  }

  private extractScripts(content: string): string[] {
    const scripts: string[] = [];
    const scriptRegex = /<script[^>]*src=["']([^"']+)["'][^>]*>/gi;
    let match;

    while ((match = scriptRegex.exec(content)) !== null) {
      scripts.push(match[1]);
    }

    return scripts;
  }

  private extractStyles(content: string): string[] {
    const styles: string[] = [];
    const linkRegex = /<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi;
    let match;

    while ((match = linkRegex.exec(content)) !== null) {
      styles.push(match[1]);
    }

    return styles;
  }

  private extractMeta(data: any): Record<string, string> {
    const meta: Record<string, string> = {};
    
    if (data.description) {
      meta.description = data.description;
    }
    
    if (data.keywords) {
      meta.keywords = data.keywords;
    }

    return meta;
  }

  clearCache(): void {
    this.pageCache.clear();
  }

  getCacheSize(): number {
    return this.pageCache.size;
  }
}

export function spaMiddleware(req: Request, res: Response, next: NextFunction) {
  const isAjaxRequest = req.headers['x-requested-with'] === 'XMLHttpRequest';
  const isApiRequest = req.path.startsWith('/api/page-content');
  
  if (isAjaxRequest || isApiRequest) {
    res.locals.isSPA = true;
  }
  
  next();
}

export function handleSPAPageRequest(originalRender: Function) {
  return function(this: Response, view: string, options?: any, callback?: Function) {
    if (this.locals.isSPA) {
      const spaHandler = SPAHandler.getInstance();

      // Use SPA-specific template if it exists
      let spaView = view;
      const spaViewPath = path.resolve(process.cwd(), 'views', view + '-spa.ejs');
      if (fs.existsSync(spaViewPath)) {
        spaView = view + '-spa';
      }

      const viewPath = path.resolve(process.cwd(), 'views', spaView + '.ejs');
      const renderOptions = options && typeof options === 'object' ? options : {};

      spaHandler.renderPageContent(viewPath, { ...(this.locals || {}), ...renderOptions })
        .then(pageData => {
          this.json(pageData);
        })
        .catch(error => {
          console.error('SPA render error:', error);
          this.status(500).json({ error: 'Failed to render page content' });
        });
    } else {
      return originalRender.call(this, view, options, callback);
    }
  };
}

export function setupSPARoutes(app: any) {
  app.get('/api/page-content/*', (req: Request, res: Response) => {
    const originalPath = req.path.replace('/api/page-content', '');
    res.locals.isSPA = true;

    // Create a new request object with modified properties
    const modifiedReq = {
      ...req,
      url: originalPath,
      path: originalPath
    };

    app._router.handle(modifiedReq, res, (err: any) => {
      if (err) {
        console.error('SPA route error:', err);
        res.status(500).json({ error: 'Failed to load page content' });
      }
    });
  });
}
